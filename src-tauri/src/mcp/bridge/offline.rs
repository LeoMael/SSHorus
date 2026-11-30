//! Respuestas del puente cuando no puede reenviar a la app: SSHorus cerrado o asistente sin emparejar.
//!
//! En vez de fallar el arranque (el cliente MCP marcaría el servidor como roto y la IA no vería nada), el
//! puente contesta `initialize` él mismo y ofrece una sola herramienta que explica qué hacer. Así la IA
//! lee el motivo y puede resolverlo (abrir SSHorus o ejecutar `sshorus-mcp pair`).

use serde_json::{json, Value};

use super::access;
use super::register::quote_for;

pub const CLOSED_MSG: &str = "Abre SSHorus para usar tus servidores.";
pub const CLOSED_TOOL: &str = "sshorus_abrir";
pub const PAIR_TOOL: &str = "sshorus_emparejar";
/// Versión de protocolo si el cliente no dice ninguna.
const FALLBACK_PROTOCOL: &str = "2025-06-18";

/// Cómo pedir permisos al emparejar (solo lo que haga falta: el usuario lo ve y decide).
const ASK_HELP: &str = "Para que el aviso llegue con los permisos ya puestos, añade a la orden `--access \
{entry}` (repetible; {any} vale para los servidores que no nombres). Pide solo lo necesario \
para la tarea: «read» si vas a mirar y «full» solo en el servidor que tengas que cambiar. El usuario ve lo que pides y \
puede cambiarlo.";
const ASK_PARAM: &str = "Opcional: permisos que pedir al emparejar, cada uno «<servidor>=<none|read|full>» (nombre o id; \
«*=read» vale para los que no nombres). Pide solo lo necesario para la tarea; lo que no pidas queda sin acceso.";

/// `ASK_HELP` con los ejemplos citados para la plataforma.
pub fn ask_help(windows: bool) -> String {
    ASK_HELP
        .replace("{entry}", &quote_for(windows, "<servidor>=<none|read|full>"))
        .replace("{any}", &quote_for(windows, "*=read"))
}

/// Por qué no se reenvía.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Offline {
    Closed,
    /// No hay token: `pair_cmd` es la orden exacta para emparejar.
    Unpaired { pair_cmd: String },
}

impl Offline {
    pub fn tool(&self) -> &'static str {
        match self {
            Offline::Closed => CLOSED_TOOL,
            Offline::Unpaired { .. } => PAIR_TOOL,
        }
    }

    /// Lo que hay que hacer, en una frase.
    pub fn message(&self) -> String {
        match self {
            Offline::Closed => CLOSED_MSG.to_string(),
            Offline::Unpaired { pair_cmd } => format!("{} {}", unpaired_msg(pair_cmd), ask_help(cfg!(windows))),
        }
    }

    /// Lo mismo tras llamar a la herramienta de aviso: con los permisos que pidió (`access`), la orden ya los lleva.
    pub fn message_for(&self, args: Option<&Value>) -> String {
        let Offline::Unpaired { pair_cmd } = self else { return self.message() };
        match access::from_tool_args(args) {
            Ok(list) if list.is_empty() => self.message(),
            Ok(list) => match access::add_to_command(pair_cmd, &list) {
                Ok(cmd) => unpaired_msg(&cmd),
                Err(e) => format!("No se puede preparar la orden: {e}."),
            },
            Err(e) => format!("Petición de permisos no válida: {e}."),
        }
    }

    /// Parámetros de la herramienta de aviso.
    fn input_schema(&self) -> Value {
        let properties = match self {
            Offline::Closed => json!({}),
            Offline::Unpaired { .. } => json!({ "access": {
                "type": "array",
                "items": { "type": "string" },
                "maxItems": access::MAX_ENTRIES,
                "description": ASK_PARAM,
            } }),
        };
        json!({ "type": "object", "properties": properties })
    }

    fn instructions(&self) -> String {
        match self {
            Offline::Closed => format!("SSHorus está cerrado. {CLOSED_MSG} Las herramientas aparecerán solas cuando se abra."),
            Offline::Unpaired { .. } => self.message(),
        }
    }

    fn tool_description(&self) -> String {
        match self {
            Offline::Closed => format!("SSHorus está cerrado. {CLOSED_MSG} Llama a esta herramienta para comprobarlo de nuevo."),
            Offline::Unpaired { .. } => format!(
                "{} Esta herramienta comprueba si ya se emparejó; con «access» te da la orden con esos permisos puestos.",
                self.message()
            ),
        }
    }
}

fn unpaired_msg(pair_cmd: &str) -> String {
    format!(
        "SSHorus aún no está emparejado con este asistente. Ejecuta en una terminal `{pair_cmd}` (sin \
         secretos: el usuario lo acepta en SSHorus y elige los permisos) y después llama a {PAIR_TOOL}."
    )
}

pub fn error_msg(id: &Value, code: i64, message: &str) -> String {
    json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } }).to_string()
}

pub fn result_msg(id: &Value, result: Value) -> String {
    json!({ "jsonrpc": "2.0", "id": id, "result": result }).to_string()
}

/// Resultado de herramienta con un texto.
pub fn tool_text(id: &Value, text: &str, is_error: bool) -> String {
    result_msg(id, json!({ "content": [{ "type": "text", "text": text }], "isError": is_error }))
}

/// Respuesta a una petición (`id`) mientras no se puede reenviar.
pub fn reply(off: &Offline, id: &Value, method: &str, msg: &Value, version: &str) -> String {
    match method {
        "initialize" => {
            let pv = msg.pointer("/params/protocolVersion").and_then(Value::as_str).unwrap_or(FALLBACK_PROTOCOL);
            result_msg(
                id,
                json!({
                    "protocolVersion": pv,
                    "capabilities": { "tools": { "listChanged": true } },
                    "serverInfo": { "name": "sshorus", "version": version },
                    "instructions": off.instructions(),
                }),
            )
        }
        "ping" => result_msg(id, json!({})),
        "tools/list" => result_msg(
            id,
            json!({ "tools": [{
                "name": off.tool(),
                "description": off.tool_description(),
                "inputSchema": off.input_schema(),
            }] }),
        ),
        _ => error_msg(id, -32000, &off.message()),
    }
}
