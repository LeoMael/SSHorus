//! Los permisos que pide un asistente al emparejarse, resueltos contra los servidores guardados. Solo son los
//! valores de partida del diálogo: se guarda lo que mande el usuario al aceptar, y pedir nunca toca «Aceptar
//! automáticamente». Nada de esto se contesta al asistente: así no averigua qué servidores existen.

use std::collections::{BTreeMap, BTreeSet};

use serde::Serialize;

use super::super::bridge::access::{AccessAsk, AskLevel};
use super::super::policy::Access;

/// Lo que se ve de un nombre que no se pudo aplicar.
const MAX_SHOWN: usize = 60;
/// Lo que se anota de cada nombre en el registro.
const MAX_LOGGED: usize = 40;

/// Por qué no se aplicó lo pedido.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Why {
    /// No hay ningún servidor con ese nombre o id.
    Missing,
    /// Hay varios: no se sabe cuál.
    Ambiguous,
    /// El mismo servidor con dos niveles distintos (por su nombre y por su id).
    Conflict,
}

impl Why {
    fn text(self) -> &'static str {
        match self {
            Why::Missing => "no está en SSHorus",
            Why::Ambiguous => "hay varios con ese nombre",
            Why::Conflict => "pedido con dos niveles",
        }
    }
}

/// Algo pedido que no se aplicó a ningún servidor.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Unmatched {
    pub name: String,
    pub access: Access,
    pub why: Why,
}

/// Lo pedido, listo para el diálogo.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Requested {
    /// Servidor (id) → nivel pedido. Lo que no está queda «Sin acceso».
    pub access: BTreeMap<String, Access>,
    pub unmatched: Vec<Unmatched>,
}

impl From<AskLevel> for Access {
    fn from(l: AskLevel) -> Self {
        match l {
            AskLevel::None => Access::None,
            AskLevel::Read => Access::Read,
            AskLevel::Full => Access::Full,
        }
    }
}

fn clip(s: &str, max: usize) -> String {
    let s = s.trim();
    if s.chars().count() <= max {
        return s.to_string();
    }
    s.chars().take(max).chain(['…']).collect()
}

/// Ids de los servidores con ese nombre o id (sin distinguir mayúsculas).
fn matching<'a>(key: &str, servers: &'a BTreeMap<String, String>) -> Vec<&'a str> {
    servers
        .iter()
        .filter(|(id, name)| id.to_lowercase() == key || name.trim().to_lowercase() == key)
        .map(|(id, _)| id.as_str())
        .collect()
}

/// None si no pidió nada. `*` vale para los servidores no nombrados; los que casan con un nombre ambiguo o en
/// conflicto cuentan como nombrados: se quedan sin acceso aunque haya `*`.
pub fn resolve(asks: &[AccessAsk], servers: &BTreeMap<String, String>) -> Option<Requested> {
    if asks.is_empty() {
        return None;
    }
    let named: Vec<(&AccessAsk, Vec<&str>)> =
        asks.iter().filter(|a| !a.is_any()).map(|a| (a, matching(&a.key(), servers))).collect();
    // Niveles distintos pedidos para un mismo servidor: no se elige por el usuario.
    let in_conflict = |id: &str| {
        let mut levels = named.iter().filter(|(_, ids)| ids.as_slice() == [id]).map(|(a, _)| a.level);
        let first = levels.next();
        levels.any(|l| Some(l) != first)
    };
    let mut out = Requested::default();
    for (a, ids) in &named {
        let why = match ids.as_slice() {
            [] => Why::Missing,
            [id] if in_conflict(id) => Why::Conflict,
            [id] => {
                out.access.insert(id.to_string(), a.level.into());
                continue;
            }
            _ => Why::Ambiguous,
        };
        out.unmatched.push(Unmatched { name: clip(&a.server, MAX_SHOWN), access: a.level.into(), why });
    }
    if let Some(any) = asks.iter().find(|a| a.is_any()) {
        let taken: BTreeSet<&str> = named.iter().flat_map(|(_, ids)| ids.iter().copied()).collect();
        for id in servers.keys().filter(|id| !taken.contains(id.as_str())) {
            out.access.insert(id.clone(), any.level.into());
        }
    }
    Some(out)
}

/// Un nombre pedido, para el registro: si lleva algo más que letras, cifras y `-_. `, entre comillas (y las
/// suyas, escapadas) para que no pase por texto de la app.
fn logged(name: &str) -> String {
    let name = clip(name, MAX_LOGGED);
    let plain = name.chars().all(|c| c.is_alphanumeric() || "-_. …".contains(c));
    if plain { name } else { format!("{name:?}") }
}

/// Lo pedido, para el registro: «web-prod: Completo, los demás: Solo lectura, x: Completo (no está en SSHorus)».
pub fn journal_text(asks: &[AccessAsk], requested: &Requested) -> String {
    let one = |a: &AccessAsk| {
        let level = Access::from(a.level).label();
        if a.is_any() {
            return format!("los demás: {level}");
        }
        let shown = clip(&a.server, MAX_SHOWN);
        let why = requested.unmatched.iter().find(|u| u.name == shown).map(|u| format!(" ({})", u.why.text()));
        format!("{}: {level}{}", logged(&a.server), why.unwrap_or_default())
    };
    asks.iter().map(one).collect::<Vec<_>>().join(", ")
}
