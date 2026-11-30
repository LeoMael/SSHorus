//! Que «Sincronizar carpeta» nunca escriba ni borre fuera de la carpeta elegida del servidor,
//! aunque dentro haya enlaces simbólicos que lleven a otro sitio.
//!
//! Cada ruta se comprueba con la ruta real del servidor (`realpath` de SFTP) de su carpeta, que
//! debe quedar dentro de la ruta real de la carpeta sincronizada. Lo que ya se leyó al comparar
//! (`Listing`) se aprovecha para no preguntar al servidor por cada archivo. Queda un hueco
//! inevitable: si alguien cambia una carpeta por un enlace entre la comprobación y la subida.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use super::plan::{remote_path, safe_rel};
use crate::error::{AppError, AppResult};
use crate::sftp::SftpStore;
use crate::ssh::SshSession;
use crate::types::FileKind;

/// Lo que se vio de la carpeta del servidor al compararla.
#[derive(Debug, Default)]
pub struct Listing {
    /// La carpeta aún no existe: dentro no hay nada.
    pub missing: bool,
    /// Carpetas (rutas relativas; `""` es la raíz) que se leyeron enteras, sin pasar por enlaces.
    pub dirs: HashSet<String>,
    /// Tipo (sin seguir enlaces) de cada cosa vista dentro de esas carpetas.
    pub kinds: HashMap<String, FileKind>,
}

impl Listing {
    /// `None`: no se sabe; `Some(None)`: no existe; `Some(Some(k))`: existe y es `k`.
    fn known(&self, rel: &str) -> Option<Option<FileKind>> {
        if self.missing {
            return Some(None);
        }
        self.dirs.contains(parent_rel(rel)).then(|| self.kinds.get(rel).copied())
    }
}

/// Carpeta de `rel` (`""` si está en la raíz).
pub fn parent_rel(rel: &str) -> &str {
    rel.rsplit_once('/').map_or("", |(p, _)| p)
}

/// ¿`path` (ruta real) está dentro de `root` (ruta real) o es ella misma?
pub fn within(path: &str, root: &str) -> bool {
    let r = root.trim_end_matches('/');
    r.is_empty() || path == r || path.strip_prefix(r).is_some_and(|rest| rest.starts_with('/'))
}

/// Paso al comprobar una carpeta: ya hay respuesta, o no existe y manda la de arriba.
enum Step {
    Done(bool),
    Up,
}

pub struct Confine<'a> {
    sftp: &'a SftpStore,
    ssh: &'a Arc<SshSession>,
    root: &'a str,
    listing: Option<&'a Listing>,
    real_root: Option<String>,
    /// Carpeta relativa → ¿escribir ahí queda dentro? Solo vale para una tanda.
    dirs: HashMap<String, bool>,
}

impl<'a> Confine<'a> {
    pub fn new(sftp: &'a SftpStore, ssh: &'a Arc<SshSession>, root: &'a str, listing: Option<&'a Listing>) -> Self {
        Confine { sftp, ssh, root, listing, real_root: None, dirs: HashMap::new() }
    }

    fn known(&self, rel: &str) -> Option<Option<FileKind>> {
        self.listing.and_then(|l| l.known(rel))
    }

    async fn real_root(&mut self) -> AppResult<String> {
        if let Some(r) = &self.real_root {
            return Ok(r.clone());
        }
        let r = self.sftp.realpath(self.ssh, self.root).await?;
        self.real_root = Some(r.clone());
        Ok(r)
    }

    /// ¿La ruta real de `rel` (que existe) queda dentro? Un enlace roto, no.
    async fn resolves_inside(&mut self, rel: &str) -> AppResult<bool> {
        match self.sftp.realpath(self.ssh, &remote_path(self.root, rel)).await {
            Ok(real) => Ok(within(&real, &self.real_root().await?)),
            Err(AppError::NotFound(_)) => Ok(false),
            Err(e) => Err(e),
        }
    }

    async fn exists_unfollowed(&self, rel: &str) -> AppResult<bool> {
        match self.sftp.stat(self.ssh, &remote_path(self.root, rel)).await {
            Ok(_) => Ok(true),
            Err(AppError::NotFound(_)) => Ok(false),
            Err(e) => Err(e),
        }
    }

    async fn dir_step(&mut self, dir: &str) -> AppResult<Step> {
        if self.listing.is_some_and(|l| l.dirs.contains(dir)) {
            return Ok(Step::Done(true));
        }
        match self.known(dir) {
            Some(None) => return Ok(Step::Up),
            Some(Some(FileKind::Dir)) => return Ok(Step::Done(true)),
            Some(Some(_)) => return Ok(Step::Done(self.resolves_inside(dir).await?)),
            None => {}
        }
        match self.sftp.realpath(self.ssh, &remote_path(self.root, dir)).await {
            Ok(real) => Ok(Step::Done(within(&real, &self.real_root().await?))),
            // No existe (se creará como carpeta normal) o es un enlace roto (no se escribe por él).
            Err(AppError::NotFound(_)) => Ok(if self.exists_unfollowed(dir).await? { Step::Done(false) } else { Step::Up }),
            Err(e) => Err(e),
        }
    }

    /// ¿Escribir dentro de la carpeta `dir` (relativa) queda dentro de la carpeta elegida?
    async fn dir_ok(&mut self, dir: &str) -> AppResult<bool> {
        let mut seen = Vec::new();
        let mut cur = dir.to_string();
        let verdict = loop {
            if cur.is_empty() {
                break true;
            }
            if let Some(&v) = self.dirs.get(&cur) {
                break v;
            }
            let step = self.dir_step(&cur).await?;
            let up = parent_rel(&cur).to_string();
            seen.push(std::mem::replace(&mut cur, up));
            if let Step::Done(v) = step {
                break v;
            }
        };
        for d in seen {
            self.dirs.insert(d, verdict);
        }
        Ok(verdict)
    }

    /// ¿Subir `rel` escribe dentro de la carpeta? Mira también el propio archivo: abrirlo para
    /// escribir sigue el enlace si lo es.
    pub async fn can_write(&mut self, rel: &str) -> AppResult<bool> {
        if !safe_rel(rel) {
            return Ok(false);
        }
        match self.known(rel) {
            Some(None | Some(FileKind::File | FileKind::Dir)) => return self.dir_ok(parent_rel(rel)).await,
            Some(Some(_)) => return self.resolves_inside(rel).await,
            None => {}
        }
        match self.sftp.realpath(self.ssh, &remote_path(self.root, rel)).await {
            Ok(real) => Ok(within(&real, &self.real_root().await?)),
            Err(AppError::NotFound(_)) if self.exists_unfollowed(rel).await? => Ok(false),
            Err(AppError::NotFound(_)) => self.dir_ok(parent_rel(rel)).await,
            Err(e) => Err(e),
        }
    }

    /// ¿Borrar `rel` borra algo de dentro? Basta con su carpeta: se borra el enlace, no su destino.
    pub async fn can_delete(&mut self, rel: &str) -> AppResult<bool> {
        Ok(safe_rel(rel) && self.dir_ok(parent_rel(rel)).await?)
    }
}

/// Tras tantos fallos seguidos se deja el resto para la próxima vuelta (cada uno puede tardar lo que
/// tarda el servidor en no responder).
const MAX_FAILS: usize = 3;

/// Resultado de comprobar una tanda.
#[derive(Debug, Default)]
pub struct Checked {
    /// Se pueden subir.
    pub ok: Vec<String>,
    /// Acabarían fuera de la carpeta (enlace simbólico).
    pub refused: Vec<String>,
    /// No se pudo comprobar (red, servidor…): no se suben, pero tampoco se descartan.
    pub failed: Vec<String>,
    /// No se llegaron a mirar.
    pub skipped: Vec<String>,
    /// El último fallo.
    pub error: Option<AppError>,
    fails: usize,
}

impl Checked {
    /// Demasiados fallos seguidos: no se pregunta más en esta vuelta.
    fn give_up(&self) -> bool {
        self.fails >= MAX_FAILS
    }

    fn add(&mut self, rel: String, inside: AppResult<bool>) {
        match inside {
            Ok(inside) => {
                self.fails = 0;
                if inside { &mut self.ok } else { &mut self.refused }.push(rel);
            }
            Err(e) => {
                log::warn!("sincronizar: no se pudo comprobar {rel}: {e}");
                self.fails += 1;
                self.failed.push(rel);
                self.error = Some(e);
            }
        }
    }
}

/// Separa los archivos que se pueden subir, los que acabarían fuera y los que no se pudieron comprobar.
pub async fn writable(confine: &mut Confine<'_>, rels: Vec<String>) -> Checked {
    let mut out = Checked::default();
    for rel in rels {
        if out.give_up() {
            out.skipped.push(rel);
        } else {
            let inside = confine.can_write(&rel).await;
            out.add(rel, inside);
        }
    }
    out
}

/// Aviso para lo que no se subió o borró por quedar fuera de la carpeta.
pub fn outside_warning(n: usize, action: &str) -> String {
    format!(
        "No se {action} {n} archivo(s): en el servidor pasan por un enlace simbólico que sale de la carpeta."
    )
}

/// Error de lo que no se pudo comprobar o borrar y se repetirá.
pub fn retry_error(e: &AppError) -> String {
    format!("El servidor no respondió bien: {e}. Lo pendiente se vuelve a intentar solo.")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn within_checks_whole_components() {
        assert!(within("/srv/www", "/srv/www"));
        assert!(within("/srv/www/a/b", "/srv/www/"));
        assert!(!within("/srv/www2/a", "/srv/www"));
        assert!(!within("/etc/passwd", "/srv/www"));
        assert!(within("/etc", "/"));
    }

    #[test]
    fn listing_knows_only_read_folders() {
        let l = Listing {
            missing: false,
            dirs: ["".to_string(), "a".to_string()].into(),
            kinds: [("a".to_string(), FileKind::Dir), ("a/x".to_string(), FileKind::File), ("l".to_string(), FileKind::Symlink)].into(),
        };
        assert_eq!(l.known("a/x"), Some(Some(FileKind::File)));
        assert_eq!(l.known("a/nuevo"), Some(None));
        assert_eq!(l.known("l"), Some(Some(FileKind::Symlink)));
        assert_eq!(l.known("l/dentro"), None, "no se leyó: es un enlace");
        assert_eq!(Listing { missing: true, ..Listing::default() }.known("x/y"), Some(None));
        assert_eq!(parent_rel("a/b/c"), "a/b");
        assert_eq!(parent_rel("c"), "");
    }

    #[test]
    fn a_failed_check_is_not_a_refusal() {
        let lost = || Err(AppError::Sftp("se perdió el canal SFTP".into()));
        let mut c = Checked::default();
        for (rel, r) in [("bien", Ok(true)), ("enlace", Ok(false)), ("caida", lost()), ("otro", Ok(true))] {
            c.add(rel.to_string(), r);
        }
        assert_eq!((c.ok.join(" "), c.refused.join(" "), c.failed.join(" ")), ("bien otro".into(), "enlace".into(), "caida".into()));
        assert!(c.error.is_some() && !c.give_up());
        assert!(!outside_warning(1, "subieron").contains("no se pudo comprobar"));
        assert!(!retry_error(&AppError::Sftp("x".into())).contains("enlace"));

        // Con la conexión caída no se espera por cada archivo.
        for rel in ["a", "b", "c"] {
            assert!(!c.give_up());
            c.add(rel.to_string(), lost());
        }
        assert!(c.give_up());
    }
}
