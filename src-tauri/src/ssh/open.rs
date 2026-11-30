//! Abrir una sesión SSH con un perfil guardado: elegir el secreto, conectar, registrar la sesión y
//! dejar vigilando la reconexión.

use std::sync::Arc;

use tauri::{AppHandle, Manager};

use super::connect;
use super::handler::HostKeyPolicy;
use super::legs::{self, HopSecret, HopSecrets};
use super::lifecycle::TauriEnv;
use super::reconnect::{self, Supervised, Timing};
use super::{known_hosts, SessionStore};
use crate::error::AppResult;
use crate::storage::vault::Vault;
use crate::storage::SettingsStore;
use crate::types::{AuthMethod, ServerProfile, SessionInfo};

/// Lo que escribió el usuario al conectar (None = usar lo guardado).
#[derive(Default)]
pub struct OpenSecrets {
    pub password: Option<String>,
    pub passphrase: Option<String>,
    pub otp: Option<String>,
    pub save: bool,
    /// Lo mismo para los servidores intermedios, por id.
    pub hops: HopSecrets,
}

/// Conecta con `profile`, pasando por sus servidores intermedios (cada uno con su propio secreto). Qué hace
/// con los secretos y qué errores devuelve: ver el comando `ssh_connect`.
pub async fn open_profile(
    app: AppHandle,
    sessions: &SessionStore,
    profile: ServerProfile,
    servers: &[ServerProfile],
    secrets: OpenSecrets,
) -> AppResult<SessionInfo> {
    let hops = legs::choose_hops(&profile, servers, secrets.hops).await?;
    let given = HopSecret {
        password: secrets.password,
        passphrase: secrets.passphrase,
        otp: secrets.otp,
        save: secrets.save,
    };
    let dest = legs::choose(profile, given, true).await?;

    let settings = app
        .try_state::<SettingsStore>()
        .map(|s| s.get())
        .unwrap_or_default();
    let keepalive = connect::keepalive_interval(settings.keepalive_secs);
    let policy = HostKeyPolicy::KnownHosts(known_hosts::default_path()?);
    let connected = connect::connect_chain(
        &legs::legs_of(&hops),
        &dest.leg.profile,
        dest.leg.creds.clone(),
        policy.clone(),
        keepalive,
    )
    .await;
    let (session, shared) = match connected {
        Ok(v) => v,
        Err(e) => return Err(legs::ask_again(&hops, &dest, e)),
    };

    // Con la bóveda activa, los secretos guardados no se quedan en memoria con la sesión: al
    // reconectar se vuelven a leer (y si SSHorus está bloqueado, se espera al desbloqueo).
    let vault = Vault::global().is_enabled();
    let used_password = dest.leg.creds.password.clone();
    let dest = dest.settle(vault).await;
    let mut held_hops = Vec::with_capacity(hops.len());
    for hop in hops {
        held_hops.push(hop.settle(vault).await);
    }
    // Para sudo «La de la conexión»: la contraseña escrita al conectar (sin guardarla en la bóveda) queda
    // en memoria mientras viva la sesión (ver `login_secret`).
    let login_password = match (&dest.profile.auth, used_password) {
        (AuthMethod::Password, Some(p)) if !dest.stored_secret => Some(zeroize::Zeroizing::new(p)),
        _ => None,
    };

    let session = Arc::new(session);
    let info = session.info.clone();
    sessions.insert(session.clone()).await;
    if let Some(p) = login_password {
        super::login_secret::remember(&info.id, &p);
    }
    let sup = Supervised {
        dest,
        hops: held_hops,
        policy,
        session,
        shared,
    };
    tauri::async_runtime::spawn(reconnect::supervise(
        Arc::new(TauriEnv { app }),
        sup,
        Timing::default(),
    ));
    log::info!(
        "conectado a {}@{}:{}{} (sesión {})",
        info.username,
        info.host,
        info.port,
        info.via.as_ref().map(|v| format!(" vía {v}")).unwrap_or_default(),
        info.id
    );
    Ok(info)
}
