//! `ProxyJump` al importar: qué servidor (guardado o importado a la vez) es cada salto.
//!
//! En SSHorus el intermedio es del servidor («Pasar por»), no de la conexión. Por eso una lista
//! (`ProxyJump a,b`) necesita un «b» que pase por «a»: si no lo hay, se propone uno («b (vía a)»).

use std::collections::HashSet;

use serde::Serialize;

use super::import::{same_key, HostOpts};
use super::SshEnv;
use crate::ssh::jump::{jump_of, resolve, route_key, MAX_JUMPS};
use crate::types::ServerProfile;

/// Servidor intermedio de un candidato a importar.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum ImportJump {
    /// Uno ya guardado en SSHorus.
    Saved { id: String, name: String },
    /// Otro candidato de la misma lista (su posición): hay que importarlo antes.
    Candidate { index: usize, name: String },
    /// No se pudo saber cuál es: importado así conectaría directo.
    Unresolved { spec: String, reason: String },
}

/// Un `Host` leído. `read_entries` lo deja con `decided: false`; el resto lo rellena `Resolver`.
pub(super) struct Entry {
    pub server: ServerProfile,
    /// Los `Host` del archivo que llevan a este mismo servidor.
    pub aliases: Vec<String>,
    /// Valor de `ProxyJump` (None = directo).
    pub spec: Option<String>,
    pub decided: bool,
    pub jump: Option<ImportJump>,
    /// El guardado que es este mismo servidor: igual host, puerto, usuario Y camino.
    pub existing: Option<usize>,
    /// Nombre de uno guardado con la misma dirección y usuario que entra directo, cuando este no.
    pub saved_direct: Option<String>,
}

impl Entry {
    pub fn new(server: ServerProfile, alias: &str, spec: Option<String>) -> Self {
        let aliases = vec![alias.to_string()];
        Self { server, aliases, spec, decided: false, jump: None, existing: None, saved_direct: None }
    }
}

pub(super) struct Resolver<'a, F: Fn(&str) -> HostOpts> {
    pub env: &'a SshEnv,
    pub saved: &'a [ServerProfile],
    /// Alias con los que SSHorus exporta `saved` (mismo orden).
    pub saved_aliases: &'a [String],
    /// Opciones de ssh para un nombre (como si se hiciera `ssh <nombre>`).
    pub options: F,
    pub entries: Vec<Entry>,
}

type Found = Result<ImportJump, String>;
type Key = (String, u16, String);

const LOOP: &str = "los saltos forman un círculo";

/// Lo que se está resolviendo (para no dar vueltas).
#[derive(Default)]
struct Walk {
    entries: HashSet<usize>,
    tokens: HashSet<String>,
}

fn key_of(s: &ServerProfile) -> Key {
    same_key(&s.host, s.port, &s.username)
}

impl<F: Fn(&str) -> HostOpts> Resolver<'_, F> {
    /// Decide el intermedio de cada candidato y si ya está guardado (puede añadir alguno propuesto por una
    /// lista). Un servidor solo se usa como salto cuando ya se sabe por dónde se llega a él: el mismo
    /// host:puerto por otro camino puede ser otra máquina, y le llegaría una contraseña que no es suya.
    pub fn resolve_all(&mut self) {
        for i in 0..self.entries.len() {
            self.resolve_entry(i, &mut Walk::default());
        }
        for i in 0..self.entries.len() {
            if let Some(reason) = self.bad_chain(i) {
                let e = &mut self.entries[i];
                e.jump = Some(ImportJump::Unresolved { spec: e.spec.clone().unwrap_or_default(), reason });
                e.existing = None;
            }
        }
        for e in &mut self.entries {
            if let Some(ImportJump::Saved { id, .. }) = &e.jump {
                e.server.jump_id = Some(id.clone());
            }
        }
    }

    fn resolve_entry(&mut self, i: usize, walk: &mut Walk) {
        if self.entries[i].decided || !walk.entries.insert(i) {
            return;
        }
        if let Some(spec) = self.entries[i].spec.clone() {
            let found = spec_list(&spec).and_then(|list| self.resolve_list(&list, walk));
            self.entries[i].jump = Some(found.unwrap_or_else(|reason| ImportJump::Unresolved { spec, reason }));
        }
        walk.entries.remove(&i);
        self.entries[i].decided = true;
        self.find_existing(i);
    }

    /// Busca el guardado igual a la entrada, camino incluido (ya decidido).
    fn find_existing(&mut self, i: usize) {
        let e = &self.entries[i];
        let key = key_of(&e.server);
        let same: Vec<usize> = (0..self.saved.len()).filter(|s| key_of(&self.saved[*s]) == key).collect();
        let existing = match self.entry_route(i) {
            Some(route) => same.iter().copied().find(|s| self.saved_route(&self.saved[*s]).as_ref() == Some(&route)),
            None => None,
        };
        let direct = same.iter().find(|s| jump_of(&self.saved[**s]).is_none());
        let saved_direct = direct
            .filter(|_| e.jump.is_some() && existing.is_none())
            .map(|s| self.saved[*s].name.clone());
        let e = &mut self.entries[i];
        e.existing = existing;
        e.saved_direct = saved_direct;
    }

    fn saved_route(&self, s: &ServerProfile) -> Option<String> {
        let hops = resolve(s, self.saved).ok()?;
        Some(route_key(s, &hops.iter().collect::<Vec<_>>()))
    }

    fn jump_route(&self, jump: &ImportJump, depth: usize) -> Option<String> {
        match jump {
            ImportJump::Saved { id, .. } => self.saved_route(self.saved.iter().find(|s| s.id == *id)?),
            ImportJump::Candidate { index, .. } => self.route_of(*index, depth + 1),
            ImportJump::Unresolved { .. } => None,
        }
    }

    /// Máquina y camino de una entrada (None = no se sabe por dónde).
    fn entry_route(&self, i: usize) -> Option<String> {
        self.route_of(i, 0)
    }

    fn route_of(&self, i: usize, depth: usize) -> Option<String> {
        let e = self.entries.get(i).filter(|_| depth <= MAX_JUMPS)?;
        let own = route_key(&e.server, &[]);
        match &e.jump {
            None => e.decided.then_some(own),
            Some(j) => Some(format!("{own}<{}", self.jump_route(j, depth)?)),
        }
    }

    fn resolve_list(&mut self, list: &[String], walk: &mut Walk) -> Found {
        let Some((last, before)) = list.split_last() else {
            return Err("está vacío".into());
        };
        if before.is_empty() {
            return self.own_path(last, walk);
        }
        if before.len() >= MAX_JUMPS {
            return Err(format!("tiene más de {MAX_JUMPS} saltos"));
        }
        // En una lista, a cada uno se llega por los anteriores (no cuenta su propio ProxyJump).
        let prev = self.resolve_list(before, walk)?;
        let (_, key) = self.endpoint(last)?;
        self.at(last, &key, Some(&prev), walk)
    }

    /// El salto al que llega `ssh <token>`, por su propio camino.
    fn own_path(&mut self, token: &str, walk: &mut Walk) -> Found {
        let (named, key) = self.endpoint(token)?;
        match named {
            Named::Entry(i) if walk.entries.contains(&i) => Err(LOOP.into()),
            Named::Entry(i) => {
                self.resolve_entry(i, walk);
                Ok(self.entry_ref(i))
            }
            Named::Saved(i) => Ok(self.saved_ref(i)),
            Named::Address { spec: None } => self.at(token, &key, None, walk),
            Named::Address { spec: Some(spec) } => {
                if !walk.tokens.insert(token.to_string()) {
                    return Err(LOOP.into());
                }
                let prev = spec_list(&spec).and_then(|list| self.resolve_list(&list, walk));
                walk.tokens.remove(token);
                // Si ni siquiera se conoce la dirección, eso es lo que hay que decir.
                match prev {
                    Ok(prev) => self.at(token, &key, Some(&prev), walk),
                    Err(reason) if self.known(&key) => Err(reason),
                    Err(_) => Err(unknown(token)),
                }
            }
        }
    }

    fn known(&self, key: &Key) -> bool {
        self.saved.iter().any(|s| key_of(s) == *key) || self.entries.iter().any(|e| key_of(&e.server) == *key)
    }

    /// El servidor con esa dirección y usuario al que se llega por `prev` (None = directo): uno guardado,
    /// otro candidato o, si solo lo hay por otro camino, uno propuesto.
    fn at(&mut self, token: &str, key: &Key, prev: Option<&ImportJump>, walk: &mut Walk) -> Found {
        let own = format!("{}:{}", key.0, key.1);
        let route = match prev {
            None => own,
            Some(p) => format!("{own}<{}", self.jump_route(p, 0).ok_or_else(|| LOOP.to_string())?),
        };
        let saved = (0..self.saved.len())
            .filter(|i| key_of(&self.saved[*i]) == *key)
            .find(|i| self.saved_route(&self.saved[*i]).as_ref() == Some(&route));
        if let Some(i) = saved {
            return Ok(self.saved_ref(i));
        }
        let twins: Vec<usize> = (0..self.entries.len()).filter(|i| key_of(&self.entries[*i].server) == *key).collect();
        for i in &twins {
            self.resolve_entry(*i, walk);
        }
        if let Some(i) = twins.iter().find(|i| self.entry_route(**i).as_ref() == Some(&route)) {
            return Ok(self.entry_ref(*i));
        }
        let by_saved = self.saved.iter().find(|s| key_of(s) == *key);
        let base = by_saved.or_else(|| twins.first().map(|i| &self.entries[*i].server)).cloned();
        let Some(base) = base else { return Err(unknown(token)) };
        let Some(prev) = prev else {
            return Err(format!("«{token}» está guardado o en el archivo, pero por otro camino"));
        };
        let prev_name = match prev {
            ImportJump::Saved { name, .. } | ImportJump::Candidate { name, .. } => name.clone(),
            ImportJump::Unresolved { spec, .. } => spec.clone(),
        };
        let name = format!("{} (vía {prev_name})", base.name);
        let server = ServerProfile { id: String::new(), name, jump_id: None, ..base };
        let mut e = Entry::new(server, "", Some(prev_name));
        e.aliases.clear();
        e.jump = Some(prev.clone());
        e.decided = true;
        self.entries.push(e);
        Ok(self.entry_ref(self.entries.len() - 1))
    }

    /// Qué nombra `[usuario@]host[:puerto]`: un `Host` del archivo, un alias de SSHorus o una dirección.
    fn endpoint(&self, token: &str) -> Result<(Named, Key), String> {
        let (user, host, port) = split_token(token).ok_or_else(|| format!("no se entiende «{token}»"))?;
        let fits = |s: &ServerProfile| {
            user.as_ref().is_none_or(|u| *u == s.username) && port.is_none_or(|p| p == s.port)
        };
        if let Some(i) = self.entries.iter().position(|e| e.aliases.contains(&host) && fits(&e.server)) {
            return Ok((Named::Entry(i), key_of(&self.entries[i].server)));
        }
        let by_alias = self.saved_aliases.iter().position(|a| a.eq_ignore_ascii_case(&host));
        if let Some((i, s)) = by_alias.and_then(|i| Some((i, self.saved.get(i)?))).filter(|(_, s)| fits(s)) {
            return Ok((Named::Saved(i), key_of(s)));
        }
        let opts = (self.options)(&host);
        let real_port = port.or(opts.port_number()).unwrap_or(22);
        let spec = opts.jump_spec();
        let real_host = opts.host(self.env, &host);
        let real_user = user.or(opts.user).unwrap_or_else(|| self.env.local_user.clone());
        Ok((Named::Address { spec }, same_key(&real_host, real_port, &real_user)))
    }

    fn saved_ref(&self, i: usize) -> ImportJump {
        let s = &self.saved[i];
        ImportJump::Saved { id: s.id.clone(), name: s.name.clone() }
    }

    fn entry_ref(&self, i: usize) -> ImportJump {
        match self.entries[i].existing {
            Some(x) => self.saved_ref(x),
            None => ImportJump::Candidate { index: i, name: self.entries[i].server.name.clone() },
        }
    }

    /// Por qué no vale la cadena del candidato (círculo, demasiados saltos o un salto sin resolver).
    fn bad_chain(&self, i: usize) -> Option<String> {
        let mut seen = HashSet::from([i]);
        let mut cur = i;
        let mut hops = 0;
        loop {
            match &self.entries[cur].jump {
                Some(ImportJump::Candidate { index, name }) => {
                    hops += 1;
                    if !seen.insert(*index) {
                        return Some(LOOP.into());
                    }
                    if let Some(ImportJump::Unresolved { .. }) = &self.entries[*index].jump {
                        return Some(format!("no se pudo resolver por dónde pasa «{name}»"));
                    }
                    cur = *index;
                }
                Some(ImportJump::Saved { id, .. }) => {
                    hops += 1;
                    let more = self.saved.iter().find(|s| s.id == *id).map(|s| resolve(s, self.saved));
                    match more {
                        Some(Ok(list)) => hops += list.len(),
                        Some(Err(e)) => return Some(e.to_string()),
                        None => {}
                    }
                    break;
                }
                _ => break,
            }
        }
        (hops > MAX_JUMPS).then(|| format!("tiene más de {MAX_JUMPS} saltos"))
    }
}

/// Lo que nombra un salto del archivo.
enum Named {
    Entry(usize),
    Saved(usize),
    /// Una dirección, con el `ProxyJump` que le tocaría a ella misma.
    Address { spec: Option<String> },
}

fn unknown(token: &str) -> String {
    format!("«{token}» no está guardado en SSHorus ni es un Host del archivo")
}

/// Los saltos de un `ProxyJump` (los `%` de ssh no se interpretan).
fn spec_list(spec: &str) -> Result<Vec<String>, String> {
    if spec.contains('%') {
        return Err("usa comodines de ssh (%) que SSHorus no interpreta".into());
    }
    Ok(spec.split(',').map(|t| t.trim().to_string()).filter(|t| !t.is_empty()).collect())
}

/// `[ssh://][usuario@]host[:puerto]` (IPv6 entre corchetes).
fn split_token(token: &str) -> Option<(Option<String>, String, Option<u16>)> {
    let t = token.strip_prefix("ssh://").unwrap_or(token).trim_end_matches('/');
    let (user, rest) = match t.rsplit_once('@') {
        Some((u, r)) if !u.is_empty() => (Some(u.to_string()), r),
        Some(_) => return None,
        None => (None, t),
    };
    let (host, port) = if let Some(r) = rest.strip_prefix('[') {
        let (h, tail) = r.split_once(']')?;
        (h, tail.strip_prefix(':'))
    } else {
        match rest.split_once(':') {
            Some((h, p)) if !p.contains(':') => (h, Some(p)),
            Some(_) => (rest, None), // IPv6 sin corchetes
            None => (rest, None),
        }
    };
    let port = match port {
        Some(p) => Some(p.parse::<u16>().ok().filter(|p| *p > 0)?),
        None => None,
    };
    (!host.is_empty()).then(|| (user, host.to_string(), port))
}
