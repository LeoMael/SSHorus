//! Lo que hay en la carpeta del servidor (para la comparación inicial) y borrados remotos.

use std::collections::HashMap;
use std::sync::Arc;

use futures::stream::{self, StreamExt};

use super::confine::{Confine, Listing};
use super::filter::IgnoreRules;
use super::plan::{remote_path, RemoteStamp};
use crate::error::{AppError, AppResult};
use crate::sftp::SftpStore;
use crate::ssh::SshSession;
use crate::types::FileKind;

/// Carpetas que se leen a la vez.
const PARALLEL_DIRS: usize = 8;

/// Archivos de `root` (recursivo, sin seguir enlaces ni entrar en lo ignorado), como mucho
/// `limit`, y lo que se vio por el camino. Si la carpeta aún no existe, está vacía.
pub async fn list_tree(
    sftp: &SftpStore,
    ssh: &Arc<SshSession>,
    root: &str,
    rules: &IgnoreRules,
    limit: usize,
) -> AppResult<(HashMap<String, RemoteStamp>, Listing)> {
    let mut out = HashMap::new();
    let mut seen = Listing::default();
    let mut level: Vec<String> = vec![String::new()];
    while !level.is_empty() && out.len() < limit {
        let lists: Vec<(String, AppResult<Vec<crate::types::FileEntry>>)> = stream::iter(level)
            .map(|rel| async move {
                let path = if rel.is_empty() { root.to_string() } else { remote_path(root, &rel) };
                let r = sftp.list_dir(ssh, &path).await;
                (rel, r)
            })
            .buffer_unordered(PARALLEL_DIRS)
            .collect()
            .await;
        let mut next = Vec::new();
        for (rel, r) in lists {
            let entries = match r {
                Ok(e) => e,
                Err(AppError::NotFound(_)) if rel.is_empty() => {
                    seen.missing = true;
                    return Ok((out, seen));
                }
                Err(e) if rel.is_empty() => return Err(e),
                // Una subcarpeta ilegible no impide comparar el resto.
                Err(e) => {
                    log::warn!("sincronizar: no se pudo leer {rel}: {e}");
                    continue;
                }
            };
            seen.dirs.insert(rel.clone());
            for e in entries {
                let child = if rel.is_empty() { e.name.clone() } else { format!("{rel}/{}", e.name) };
                seen.kinds.insert(child.clone(), e.kind);
                match e.kind {
                    FileKind::Dir if !rules.is_ignored(&child, true) => next.push(child),
                    FileKind::File if !rules.is_ignored(&child, false) => {
                        out.insert(child, RemoteStamp { size: e.size, mtime: e.modified });
                    }
                    _ => {}
                }
            }
        }
        level = next;
    }
    Ok((out, seen))
}

/// Resultado de borrar una tanda.
#[derive(Debug, Default)]
pub struct Deleted {
    /// No se borraron por quedar fuera de la carpeta (un enlace por el camino).
    pub outside: usize,
    /// Los que faltan por el fallo (el primero es el que falló).
    pub left: Vec<String>,
    pub error: Option<AppError>,
}

/// Borra en el servidor los archivos `rels` de `root` (lo que ya no está no es un error). Se para en el
/// primer fallo y dice lo que queda.
pub async fn delete_files(sftp: &SftpStore, ssh: &Arc<SshSession>, root: &str, rels: &[String]) -> Deleted {
    let mut confine = Confine::new(sftp, ssh, root, None);
    let mut out = Deleted::default();
    for (i, rel) in rels.iter().enumerate() {
        match delete_one(&mut confine, sftp, ssh, root, rel).await {
            Ok(true) => {}
            Ok(false) => out.outside += 1,
            Err(e) => {
                out.left = rels[i..].to_vec();
                out.error = Some(e);
                break;
            }
        }
    }
    out
}

/// De uno en uno: `delete` se para en el primero que ya no existe. Solo archivos y enlaces: una carpeta
/// del servidor nunca se borra entera por un archivo que faltaba en el PC. `false`: queda fuera.
async fn delete_one(confine: &mut Confine<'_>, sftp: &SftpStore, ssh: &Arc<SshSession>, root: &str, rel: &str) -> AppResult<bool> {
    if !confine.can_delete(rel).await? {
        return Ok(false);
    }
    let path = remote_path(root, rel);
    match sftp.stat(ssh, &path).await {
        Ok(e) if e.kind == FileKind::Dir => return Ok(true),
        Ok(_) => {}
        Err(AppError::NotFound(_)) => return Ok(true),
        Err(e) => return Err(e),
    }
    match sftp.delete(ssh, &[path]).await {
        Ok(()) | Err(AppError::NotFound(_)) => Ok(true),
        Err(e) => Err(e),
    }
}
