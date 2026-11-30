//! Los permisos que un asistente pide al emparejarse (`pair --access <servidor>=<none|read|full>`).
//!
//! Solo son los valores de partida del diálogo: quien decide es el usuario al aceptar. Las mismas
//! comprobaciones valen en los dos lados: el puente las hace antes de molestar a la app y la app no se fía de
//! lo que llega. El puente no conoce los servidores: los nombres los resuelve la app (`pairing::asked`).

use std::collections::BTreeSet;

use serde::{Deserialize, Serialize};
use serde_json::Value;

use super::register::shell_quote;

/// Los servidores que no se nombran.
pub const ANY: &str = "*";
/// Tope de entradas (para muchos servidores está `*`).
pub const MAX_ENTRIES: usize = 32;
/// Largo máximo del nombre o id de un servidor.
pub const MAX_SERVER: usize = 100;

/// Nivel que se puede pedir («Solo lo marcado» no: sus casillas las elige el usuario en Ajustes).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AskLevel {
    None,
    Read,
    Full,
}

impl AskLevel {
    fn parse(s: &str) -> Option<Self> {
        match s {
            "none" => Some(AskLevel::None),
            "read" => Some(AskLevel::Read),
            "full" => Some(AskLevel::Full),
            _ => None,
        }
    }

    fn code(self) -> &'static str {
        match self {
            AskLevel::None => "none",
            AskLevel::Read => "read",
            AskLevel::Full => "full",
        }
    }
}

/// Un servidor (nombre, id o `*`) y el nivel que se pide en él.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AccessAsk {
    pub server: String,
    pub level: AskLevel,
}

impl AccessAsk {
    /// `<servidor>=<nivel>`. El nombre puede llevar «=»: se parte por el último.
    fn parse(raw: &str) -> Result<Self, String> {
        let (server, level) = raw
            .rsplit_once('=')
            .ok_or_else(|| format!("«{raw}» no es <servidor>=<none|read|full>"))?;
        let level = AskLevel::parse(level.trim())
            .ok_or_else(|| format!("nivel no válido en «{raw}» (usa none, read o full)"))?;
        Ok(AccessAsk { server: server.trim().to_string(), level })
    }

    /// Con qué se compara: sin distinguir mayúsculas.
    pub fn key(&self) -> String {
        self.server.trim().to_lowercase()
    }

    pub fn is_any(&self) -> bool {
        self.server.trim() == ANY
    }
}

/// Caracteres que podrían disfrazar un nombre en el diálogo (de control, invisibles o que cambian el sentido
/// del texto).
fn hides_text(c: char) -> bool {
    c.is_control()
        || matches!(
            c,
            '\u{061C}' | '\u{200B}'..='\u{200F}' | '\u{2028}'..='\u{202E}' | '\u{2060}' | '\u{2066}'..='\u{2069}' | '\u{FEFF}'
        )
}

/// Entradas, largo, nombres vacíos y claves repetidas. No mira qué servidores existen.
pub fn check(list: &[AccessAsk]) -> Result<(), String> {
    if list.len() > MAX_ENTRIES {
        return Err(format!("demasiados accesos: como mucho {MAX_ENTRIES} (usa «*» para los demás servidores)"));
    }
    let mut seen = BTreeSet::new();
    for a in list {
        if a.server.trim().is_empty() {
            return Err("falta el servidor en un acceso (<servidor>=<none|read|full>)".into());
        }
        if a.server.chars().count() > MAX_SERVER {
            return Err(format!("nombre de servidor demasiado largo (máximo {MAX_SERVER} caracteres; puedes usar su id)"));
        }
        if a.server.chars().any(hides_text) {
            return Err("el nombre de un servidor tiene caracteres no permitidos".into());
        }
        if !seen.insert(a.key()) {
            return Err(format!("«{}» está repetido: pide un solo nivel por servidor", a.server));
        }
    }
    Ok(())
}

/// Lee y comprueba los `<servidor>=<nivel>`.
pub fn parse_all<S: AsRef<str>>(raw: &[S]) -> Result<Vec<AccessAsk>, String> {
    let list = raw.iter().map(|r| AccessAsk::parse(r.as_ref())).collect::<Result<Vec<_>, _>>()?;
    check(&list)?;
    Ok(list)
}

/// El parámetro `access` de la herramienta «sshorus_emparejar» (lista de textos iguales a los de `--access`).
pub fn from_tool_args(args: Option<&Value>) -> Result<Vec<AccessAsk>, String> {
    let items = match args.and_then(|a| a.get("access")) {
        None | Some(Value::Null) => return Ok(Vec::new()),
        Some(Value::Array(items)) => items,
        Some(_) => return Err("«access» tiene que ser una lista de «<servidor>=<none|read|full>»".into()),
    };
    let raw = items
        .iter()
        .map(|v| v.as_str().ok_or("«access» solo admite textos «<servidor>=<none|read|full>»"))
        .collect::<Result<Vec<_>, _>>()?;
    parse_all(&raw)
}

/// La orden de emparejar con estos `--access`, lista para la shell de esta plataforma.
pub fn add_to_command(pair_cmd: &str, list: &[AccessAsk]) -> Result<String, String> {
    let mut cmd = pair_cmd.to_string();
    for a in list {
        // Entre comillas dobles, cmd y PowerShell aún interpretan estos caracteres.
        if cfg!(windows) && a.server.contains(['"', '%', '$', '`']) {
            return Err(format!("«{}» no se puede escribir en la orden: usa el id del servidor", a.server));
        }
        cmd.push_str(" --access ");
        cmd.push_str(&shell_quote(&format!("{}={}", a.server, a.level.code())));
    }
    Ok(cmd)
}
