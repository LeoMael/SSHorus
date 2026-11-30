//! «Probar conexión»: comprueba red, huella y autenticación sin dejar la sesión abierta.

use std::time::Duration;

use serde::Serialize;

use super::chain::{close_quietly, probe_chain, Reached};
use super::{keepalive_interval, target, Credentials, Leg, DEFAULT_KEEPALIVE_SECS};
use crate::error::{AppError, AppResult};
use crate::ssh::handler::HostKeyPolicy;
use crate::types::ServerProfile;

/// Tiempo máximo de «Probar conexión» (red + huella + autenticación) por cada servidor de la cadena.
pub const TEST_TIMEOUT: Duration = Duration::from_secs(10);

/// Parte de la autenticación que «Probar conexión» no pudo comprobar.
#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum AuthSkipped {
    /// No se escribió la contraseña (se pedirá al conectar).
    Password,
    /// La llave tiene frase y no se escribió.
    Passphrase,
    /// El servidor pide además un código de verificación (2FA).
    Otp,
}

/// Resultado correcto de «Probar conexión».
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ConnectionTest {
    /// None = se comprobó todo (red, huella y autenticación).
    pub skipped: Option<AuthSkipped>,
    /// Duración de la prueba (ms).
    pub elapsed_ms: u64,
}

/// Comprueba que se puede entrar con estos datos (aún sin guardar) y desconecta enseguida.
/// La huella se verifica igual que al conectar (`HostKeyUnknown` / `HostKeyChanged`).
/// Si falta la contraseña o la frase, solo comprueba la red y la huella (`skipped`).
/// Con intermedios (`hops`) pasa por ellos: en esos sí hay que poder entrar (si no, el error dice en cuál).
/// Termina con `Network` si pasa `limit` (por cada servidor de la cadena) y con `Canceled` si se cancela `cancel`.
pub async fn test_connection(
    hops: &[Leg],
    profile: &ServerProfile,
    creds: Credentials,
    policy: HostKeyPolicy,
    limit: Duration,
    cancel: &tokio_util::sync::CancellationToken,
) -> AppResult<ConnectionTest> {
    let (host, port) = target(profile)?;
    let start = std::time::Instant::now();
    let keepalive = keepalive_interval(DEFAULT_KEEPALIVE_SECS);
    let limit = limit * u32::try_from(hops.len() + 1).unwrap_or(1);
    let work = async {
        match probe_chain(hops, profile, creds, policy, keepalive).await? {
            Reached::In(handle) => {
                close_quietly(&handle).await;
                AppResult::Ok(None)
            }
            Reached::Needs(AppError::NeedsOtp(_)) => Ok(Some(AuthSkipped::Otp)),
            Reached::Needs(AppError::NeedsPassphrase) => Ok(Some(AuthSkipped::Passphrase)),
            Reached::Needs(_) => Ok(Some(AuthSkipped::Password)),
        }
    };
    let skipped = tokio::select! {
        _ = cancel.cancelled() => return Err(AppError::Canceled),
        r = tokio::time::timeout(limit, work) => match r {
            Ok(r) => r?,
            Err(_) => {
                let via = if hops.is_empty() { "" } else { ", pasando por sus servidores intermedios," };
                return Err(AppError::Network(format!(
                    "{host}:{port}{via} no respondió en {} s (puede estar apagado, el puerto cerrado o un cortafuegos en medio)",
                    limit.as_secs().max(1)
                )));
            }
        },
    };
    Ok(ConnectionTest {
        skipped,
        elapsed_ms: start.elapsed().as_millis() as u64,
    })
}

#[cfg(test)]
#[path = "probe_tests.rs"]
mod tests;
