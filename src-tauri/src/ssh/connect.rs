//! Conectar + autenticar. Independiente de la interfaz y del almacenamiento
//! para poder probarlo directamente contra un servidor de pruebas.
//! DUEÑO: agente SSH.

use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use russh::client::{self, Handle};

use crate::error::{AppError, AppResult};
use crate::ssh::handler::{ClientHandler, HostKeyPolicy, SharedState};
use crate::ssh::{known_hosts, SshSession};
use crate::types::ServerProfile;

mod agent;
mod auth;
mod chain;
mod key;
mod keyboard;
mod net;
mod probe;
mod transit;
#[cfg(test)]
pub mod testutil;

pub(crate) use chain::connect_chain;
pub use chain::Leg;
use net::{handshake_error, tcp_connect};
use transit::{Breaker, Transit};
pub use probe::{test_connection, ConnectionTest, TEST_TIMEOUT};
// Para `connect_tests` (usa `super::*`).
#[cfg(test)]
use {
    key::expand_tilde,
    keyboard::{classify_prompt, prompt_text, PromptKind},
    probe::AuthSkipped,
};

/// Secretos disponibles para autenticar (ya resueltos desde el llavero o la interfaz).
#[derive(Default, Clone)]
pub struct Credentials {
    pub password: Option<String>,
    pub passphrase: Option<String>,
    /// Código 2FA/OTP para keyboard-interactive (de un solo uso: no se reutiliza al reconectar).
    pub otp: Option<String>,
}

/// Tiempo máximo para resolver DNS + abrir TCP.
const TCP_TIMEOUT: Duration = Duration::from_secs(15);
/// Tiempo máximo para la negociación SSH (banner, kex, huella).
const HANDSHAKE_TIMEOUT: Duration = Duration::from_secs(20);
/// Tiempo máximo para toda la autenticación.
const AUTH_TIMEOUT: Duration = Duration::from_secs(60);

// Mensajes exactos de `AuthFailed`: `ssh_connect` los usa para distinguirlos de otros rechazos.

/// Mensaje (exacto) de `AuthFailed` cuando el servidor rechaza la contraseña.
pub const WRONG_PASSWORD_MSG: &str = "usuario o contraseña incorrectos";
/// Mensaje (exacto) de `AuthFailed` cuando la frase de la llave es incorrecta.
pub const WRONG_PASSPHRASE_MSG: &str = "la frase de la llave privada es incorrecta";
/// Mensaje (exacto) de `AuthFailed` cuando el servidor rechaza el código 2FA/OTP.
pub const WRONG_OTP_MSG: &str = "el código de verificación es incorrecto o caducó";

/// Intervalo de la señal de vida por defecto (s). Caída detectada tras `KEEPALIVE_MAX` sin respuesta.
pub const DEFAULT_KEEPALIVE_SECS: u16 = 10;
/// Señales de vida sin respuesta antes de dar la conexión por perdida.
const KEEPALIVE_MAX: usize = 3;

/// Intervalo de la señal de vida a partir del ajuste `keepaliveSecs` (acotado a 5..=120 s).
pub fn keepalive_interval(secs: u16) -> Duration {
    Duration::from_secs(u64::from(secs.clamp(5, 120)))
}

/// Abre la conexión TCP, verifica la huella contra `~/.ssh/known_hosts` y autentica.
/// (`ssh_connect` usa `connect_policy` para quedarse además con el motivo de cierre.)
#[allow(dead_code)]
pub async fn connect(profile: &ServerProfile, creds: Credentials) -> AppResult<SshSession> {
    let path = known_hosts::default_path()?;
    connect_with(profile, creds, &path).await
}

/// Igual que `connect` pero con un known_hosts concreto (tests).
#[allow(dead_code)]
pub async fn connect_with(
    profile: &ServerProfile,
    creds: Credentials,
    known_hosts_path: &Path,
) -> AppResult<SshSession> {
    connect_policy(
        profile,
        creds,
        HostKeyPolicy::KnownHosts(known_hosts_path.to_path_buf()),
    )
    .await
    .map(|(s, _)| s)
}

fn client_config(keepalive: Duration) -> client::Config {
    client::Config {
        keepalive_interval: Some(keepalive),
        keepalive_max: KEEPALIVE_MAX,
        inactivity_timeout: None,
        nodelay: true,
        ..Default::default()
    }
}

/// Conecta y devuelve también el estado compartido del manejador
/// (para conocer luego el motivo de desconexión). Señal de vida por defecto.
pub(crate) async fn connect_policy(
    profile: &ServerProfile,
    creds: Credentials,
    policy: HostKeyPolicy,
) -> AppResult<(SshSession, Arc<Mutex<SharedState>>)> {
    connect_full(
        profile,
        creds,
        policy,
        keepalive_interval(DEFAULT_KEEPALIVE_SECS),
    )
    .await
}

/// Conexión directa con un intervalo de señal de vida concreto (error si el perfil tiene intermedio).
#[allow(dead_code)]
pub(crate) async fn connect_full(
    profile: &ServerProfile,
    creds: Credentials,
    policy: HostKeyPolicy,
    keepalive: Duration,
) -> AppResult<(SshSession, Arc<Mutex<SharedState>>)> {
    connect_chain(&[], profile, creds, policy, keepalive).await
}

/// Host (sin espacios) y puerto (0 → 22) del perfil; error si falta el host o el usuario.
fn target(profile: &ServerProfile) -> AppResult<(String, u16)> {
    let host = profile.host.trim().to_string();
    if host.is_empty() {
        return Err(AppError::Invalid("El servidor no tiene host configurado".into()));
    }
    if profile.username.trim().is_empty() {
        return Err(AppError::Invalid("El servidor no tiene usuario configurado".into()));
    }
    let port = if profile.port == 0 { 22 } else { profile.port };
    Ok((host, port))
}

/// Abre el camino (TCP o, con `transit`, un canal del intermedio) y hace la negociación SSH (incluida la
/// verificación de la huella), sin autenticar. Con `transit`, quien llama desarma el `Breaker` cuando la
/// conexión está lista; si no, al soltarlo se cierra el intermedio.
async fn open_transport(
    handler: ClientHandler,
    transit: Option<Transit>,
    keepalive: Duration,
) -> AppResult<(Handle<ClientHandler>, Arc<Mutex<SharedState>>, Option<Breaker>)> {
    let (host, port, shared) = (handler.host.clone(), handler.port, handler.shared.clone());
    let config = Arc::new(client_config(keepalive));
    let mut breaker = None;
    let connected = match transit {
        None => {
            let stream = tcp_connect(&host, port).await?;
            tokio::time::timeout(HANDSHAKE_TIMEOUT, client::connect_stream(config, stream, handler)).await
        }
        Some(t) => {
            let (stream, b) = t.open(&host, port, shared.clone()).await?;
            breaker = Some(b);
            tokio::time::timeout(HANDSHAKE_TIMEOUT, client::connect_stream(config, stream, handler)).await
        }
    };
    match connected {
        Err(_) => Err(AppError::Network(format!(
            "{host}:{port} no completó la negociación SSH a tiempo"
        ))),
        Ok(Err(e)) => Err(handshake_error(&shared, &host, port, e)),
        Ok(Ok(h)) => Ok((h, shared, breaker)),
    }
}

pub fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[cfg(test)]
#[path = "connect_tests.rs"]
pub(crate) mod tests;
