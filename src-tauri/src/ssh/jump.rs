//! Servidores intermedios («Pasar por»): qué saltos hay que dar para llegar a un servidor. Lógica pura:
//! quién los abre es `connect` (cada salto es una conexión propia, ligada a la del destino).

use std::collections::HashSet;

use crate::error::{AppError, AppResult};
use crate::types::ServerProfile;

/// Intermedios como mucho en una conexión.
pub const MAX_JUMPS: usize = 5;

/// Intermedio configurado en el perfil (None = conexión directa).
pub fn jump_of(p: &ServerProfile) -> Option<&str> {
    p.jump_id.as_deref().map(str::trim).filter(|id| !id.is_empty())
}

fn shown(p: &ServerProfile) -> &str {
    let name = p.name.trim();
    if name.is_empty() { p.host.trim() } else { name }
}

/// Intermedios de `profile`, del primero al que se entra al más cercano al destino (vacío = directo).
/// Error claro si uno se borró, si forman un círculo o si son demasiados.
pub fn resolve(profile: &ServerProfile, servers: &[ServerProfile]) -> AppResult<Vec<ServerProfile>> {
    let mut hops: Vec<ServerProfile> = Vec::new();
    let mut seen: HashSet<&str> = HashSet::from([profile.id.as_str()]);
    let mut cur = profile;
    while let Some(id) = jump_of(cur) {
        let hop = servers.iter().find(|s| s.id == id);
        if !seen.insert(id) {
            let mut path: Vec<&str> = vec![shown(profile)];
            path.extend(hops.iter().map(shown));
            path.push(hop.map_or("…", shown));
            return Err(AppError::Invalid(format!(
                "Los servidores intermedios de «{}» forman un círculo ({}). Cambia «Pasar por» en uno de ellos",
                shown(profile),
                path.join(" → ")
            )));
        }
        let Some(hop) = hop else {
            return Err(AppError::Invalid(format!(
                "El servidor intermedio de «{0}» ya no existe (se borró). Edita «{0}» y elige otro en «Pasar por», o quítalo",
                shown(cur)
            )));
        };
        if hops.len() == MAX_JUMPS {
            return Err(AppError::Invalid(format!(
                "«{}» necesita más de {MAX_JUMPS} servidores intermedios: es demasiado",
                shown(profile)
            )));
        }
        hops.push(hop.clone());
        cur = hop;
    }
    hops.reverse();
    Ok(hops)
}

/// Comprueba, antes de guardar `profile` entre `servers` (que ya lo incluye), que ni él ni los que pasan
/// por él quedan en círculo o con demasiados saltos. Que falte un intermedio no impide guardar (una copia
/// importada puede traerlo después): se avisa al conectar.
pub fn check_save(profile: &ServerProfile, servers: &[ServerProfile]) -> AppResult<()> {
    for s in servers {
        let goes_through = s.id == profile.id || depends_on(s, &profile.id, servers);
        if goes_through
            && let Err(e) = resolve(s, servers)
            && !missing_hop(s, servers)
        {
            return Err(e);
        }
    }
    Ok(())
}

/// ¿`s` pasa (directa o indirectamente) por `id`?
pub fn depends_on(s: &ServerProfile, id: &str, servers: &[ServerProfile]) -> bool {
    chain_ids(s, servers).contains(&id)
}

fn missing_hop(s: &ServerProfile, servers: &[ServerProfile]) -> bool {
    let ids = chain_ids(s, servers);
    ids.len() <= MAX_JUMPS && ids.iter().any(|id| !servers.iter().any(|x| x.id == **id))
}

/// Ids de los intermedios tal como están guardados (sin repetir, aunque haya un círculo).
fn chain_ids<'a>(s: &'a ServerProfile, servers: &'a [ServerProfile]) -> Vec<&'a str> {
    let mut ids: Vec<&str> = Vec::new();
    let mut cur = Some(s);
    while let Some(id) = cur.and_then(jump_of) {
        if ids.contains(&id) {
            break;
        }
        ids.push(id);
        cur = servers.iter().find(|x| x.id == id);
    }
    ids
}

/// Red de seguridad antes de abrir nada: los `hops` son exactamente los que pide el perfil. Así ningún
/// camino puede conectar directo (o por otro sitio) a un servidor que tiene intermedio.
pub fn check_chain(profile: &ServerProfile, hops: &[&ServerProfile]) -> AppResult<()> {
    let mut expected = jump_of(profile);
    for hop in hops.iter().rev() {
        if expected != Some(hop.id.as_str()) {
            return Err(mismatch(profile));
        }
        expected = jump_of(hop);
    }
    if expected.is_some() { Err(mismatch(profile)) } else { Ok(()) }
}

fn mismatch(profile: &ServerProfile) -> AppError {
    AppError::Invalid(format!(
        "«{}» pasa por un servidor intermedio que no se preparó: no se conecta directo",
        shown(profile)
    ))
}

fn endpoint(p: &ServerProfile) -> String {
    let port = if p.port == 0 { 22 } else { p.port };
    format!("{}:{port}", p.host.trim().to_ascii_lowercase())
}

/// Identifica la máquina y el camino: «host:puerto» y, por cada intermedio desde el más cercano,
/// «<host:puerto». 10.0.0.5 por dos bastiones distintos son dos máquinas.
pub fn route_key(profile: &ServerProfile, hops: &[&ServerProfile]) -> String {
    let mut key = endpoint(profile);
    for h in hops.iter().rev() {
        key.push('<');
        key.push_str(&endpoint(h));
    }
    key
}

/// ¿La ruta es esa máquina o pasa por ella?
pub fn route_touches(route: &str, machine: &str) -> bool {
    route == machine || route.strip_suffix(machine).is_some_and(|r| r.ends_with('<'))
}

/// «Bastión» o «A → B» (None = directo).
pub fn via_label(hops: &[&ServerProfile]) -> Option<String> {
    (!hops.is_empty()).then(|| hops.iter().map(|h| shown(h)).collect::<Vec<_>>().join(" → "))
}

/// El mismo texto a partir de lo guardado, para avisos (None = directo). Si la cadena no se puede
/// resolver, lo dice.
pub fn via_saved(profile: &ServerProfile, servers: &[ServerProfile]) -> Option<String> {
    jump_of(profile)?;
    match resolve(profile, servers) {
        Ok(hops) => via_label(&hops.iter().collect::<Vec<_>>()),
        Err(_) => Some("un servidor intermedio que no se puede usar".into()),
    }
}

#[cfg(test)]
#[path = "jump_tests.rs"]
mod tests;
