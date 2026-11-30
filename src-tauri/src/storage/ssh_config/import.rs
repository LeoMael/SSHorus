//! Importar: servidores candidatos a partir de los `Host` concretos de `~/.ssh/config`.

use std::fs;

use serde::Serialize;

use super::alias::{assign_aliases_with, load_overrides};
use super::parse::{cond_matches, expand_tokens, tildeify, Cond, Parser};
use super::proxy_jump::{Entry, ImportJump, Resolver};
use super::SshEnv;
use crate::error::{AppError, AppResult};
use crate::types::{AuthMethod, ServerProfile};

/// Llaves que ssh prueba por defecto si no hay `IdentityFile`.
const DEFAULT_KEYS: [&str; 3] = ["id_ed25519", "id_ecdsa", "id_rsa"];

pub(super) fn same_key(host: &str, port: u16, user: &str) -> (String, u16, String) {
    (host.to_lowercase(), port, user.to_string())
}

/// Lee la configuración de ssh y devuelve servidores candidatos (id ""), omitiendo los que ya
/// existen en `existing` (mismo host + puerto + usuario y camino) y el propio bloque de SSHorus.
pub fn import(env: &SshEnv, existing: &[ServerProfile]) -> AppResult<Vec<ServerProfile>> {
    Ok(import_preview(env, existing)?
        .into_iter()
        // Los que pasan por otro candidato se importan con la vista previa (que guarda antes el salto).
        .filter(|c| c.existing_id.is_none() && matches!(c.jump, None | Some(ImportJump::Saved { .. })))
        .map(|c| c.server)
        .collect())
}

/// Candidato a importar, marcado si ya está en SSHorus.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SshImportCandidate {
    pub server: ServerProfile,
    /// Servidor de SSHorus con el mismo host + puerto + usuario, y por el mismo camino.
    pub existing_id: Option<String>,
    pub existing_name: Option<String>,
    /// Nombre del servidor de SSHorus que se exporta con este mismo alias (choque de `Host`).
    pub alias_used_by: Option<String>,
    /// Su `ProxyJump` (None = directo).
    pub jump: Option<ImportJump>,
    /// Pasa por otro, pero en SSHorus hay uno igual guardado que entra directo (su nombre).
    pub saved_direct: Option<String>,
}

/// Opciones de un nombre según el archivo (gana el primer valor, como en OpenSSH).
#[derive(Default)]
pub(super) struct HostOpts {
    hostname: Option<String>,
    port: Option<String>,
    pub user: Option<String>,
    identity: Option<String>,
    proxy_jump: Option<String>,
    proxy_command: Option<String>,
}

impl HostOpts {
    fn read(parser: &Parser, alias: &str) -> Self {
        let mut o = Self::default();
        for s in parser.sections.iter().filter(|s| cond_matches(&s.cond, alias)) {
            for (k, args) in &s.opts {
                let Some(first) = args.first() else { continue };
                let slot = match k.as_str() {
                    "hostname" => &mut o.hostname,
                    "port" => &mut o.port,
                    "user" => &mut o.user,
                    "identityfile" => &mut o.identity,
                    // Entre ProxyJump y ProxyCommand manda el que sale primero.
                    "proxyjump" if o.proxy_command.is_none() => &mut o.proxy_jump,
                    "proxycommand" if o.proxy_jump.is_none() => &mut o.proxy_command,
                    _ => continue,
                };
                if slot.is_none() {
                    *slot = Some(first.clone());
                }
            }
        }
        o
    }

    pub fn host(&self, env: &SshEnv, alias: &str) -> String {
        self.hostname.as_deref().map_or_else(|| alias.to_string(), |h| expand_tokens(env, h, alias))
    }

    pub fn port_number(&self) -> Option<u16> {
        self.port.as_deref().and_then(|p| p.parse().ok()).filter(|p| *p > 0)
    }

    pub fn jump_spec(&self) -> Option<String> {
        self.proxy_jump.clone().filter(|j| !j.eq_ignore_ascii_case("none"))
    }
}

/// Como [`import`], pero devuelve también los que ya existen (marcados) en lugar de omitirlos.
pub fn import_preview(env: &SshEnv, existing: &[ServerProfile]) -> AppResult<Vec<SshImportCandidate>> {
    let bytes = match fs::read(&env.config) {
        Ok(b) => b,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(AppError::Io(format!("no se pudo leer {}: {e}", env.config.display()))),
    };
    let mut parser = Parser { env, sections: Vec::new(), aliases: Vec::new() };
    parser.parse_text(&String::from_utf8_lossy(&bytes), 0, Cond::All);

    let sshorus_aliases = assign_aliases_with(existing, &load_overrides(env));
    let mut resolver = Resolver {
        env,
        saved: existing,
        saved_aliases: &sshorus_aliases,
        options: |alias: &str| HostOpts::read(&parser, alias),
        entries: read_entries(env, &parser),
    };
    resolver.resolve_all();
    Ok(resolver
        .entries
        .into_iter()
        .map(|e| {
            let same = e.existing.and_then(|i| existing.get(i));
            let alias_used_by = e.aliases.first().and_then(|alias| {
                let i = sshorus_aliases.iter().position(|a| a.eq_ignore_ascii_case(alias))?;
                existing.get(i).map(|s| s.name.clone())
            });
            SshImportCandidate {
                existing_id: same.map(|s| s.id.clone()),
                existing_name: same.map(|s| s.name.clone()),
                alias_used_by,
                server: e.server,
                jump: e.jump,
                saved_direct: e.saved_direct,
            }
        })
        .collect())
}

/// Los `Host` concretos del archivo, sin repetir los que llevan al mismo sitio por el mismo camino.
fn read_entries(env: &SshEnv, parser: &Parser) -> Vec<Entry> {
    let mut out: Vec<Entry> = Vec::new();
    for alias in &parser.aliases {
        let o = HostOpts::read(parser, alias);
        if let (Some(p), None) = (&o.port, o.port_number()) {
            log::warn!("~/.ssh/config: puerto inválido «{p}» en Host {alias}; se omite");
            continue;
        }
        let key_path = o
            .identity
            .as_deref()
            .filter(|i| !i.eq_ignore_ascii_case("none"))
            .map(|i| expand_tokens(env, i, alias))
            .or_else(|| {
                DEFAULT_KEYS
                    .iter()
                    .map(|k| env.ssh_dir.join(k))
                    .find(|p| p.is_file())
                    .map(|p| tildeify(env, &p))
            });
        let candidate = ServerProfile {
            id: String::new(),
            name: alias.clone(),
            host: o.host(env, alias),
            port: o.port_number().unwrap_or(22),
            username: o.user.clone().unwrap_or_else(|| env.local_user.clone()),
            auth: if key_path.is_some() { AuthMethod::Key } else { AuthMethod::Password },
            key_path,
            default_path: None,
            color: None,
            tmux: None,
            sudo_mode: Default::default(),
            jump_id: None,
        };
        let Ok(server) = crate::storage::validate_server(candidate) else { continue };
        let key = same_key(&server.host, server.port, &server.username);
        let spec = o.jump_spec();
        let twin = out
            .iter_mut()
            .find(|e| e.spec == spec && same_key(&e.server.host, e.server.port, &e.server.username) == key);
        if let Some(e) = twin {
            e.aliases.push(alias.clone()); // otro Host del archivo ya apunta al mismo sitio
            continue;
        }
        out.push(Entry::new(server, alias, spec));
    }
    out
}
