//! «Probar conexión» del editor de servidor: conectar con los datos del formulario, autenticar y
//! desconectar enseguida. Las pruebas en curso se pueden cancelar.

use std::collections::HashMap;

use tokio_util::sync::CancellationToken;

use super::connect::{self, ConnectionTest};
use super::handler::HostKeyPolicy;
use super::legs::{self, HopSecret, HopSecrets};
use super::known_hosts;
use crate::error::AppResult;
use crate::types::{AuthMethod, ServerProfile};

/// Pruebas de conexión en curso (id de la prueba → token para cancelarla).
static TESTS: std::sync::LazyLock<std::sync::Mutex<HashMap<String, CancellationToken>>> =
    std::sync::LazyLock::new(Default::default);

/// Quita la prueba del registro al terminar (también si la tarea se interrumpe).
struct TestGuard(String);
impl Drop for TestGuard {
    fn drop(&mut self) {
        if let Ok(mut t) = TESTS.lock() {
            t.remove(&self.0);
        }
    }
}

/// Prueba la conexión `test_id` con `profile` (ver el comando `ssh_test_connection`).
pub async fn test(
    test_id: String,
    profile: ServerProfile,
    password: Option<String>,
    passphrase: Option<String>,
    use_saved_secret: Option<bool>,
    servers: Vec<ServerProfile>,
    hops: HopSecrets,
) -> AppResult<ConnectionTest> {
    let token = CancellationToken::new();
    if let Ok(mut t) = TESTS.lock()
        && let Some(old) = t.insert(test_id.clone(), token.clone())
    {
        old.cancel();
    }
    let _guard = TestGuard(test_id);

    let hops = legs::choose_hops(&profile, &servers, hops).await?;
    // La contraseña solo se usa con el método «Contraseña» (sin segundo factor en la prueba).
    let password = password.filter(|_| profile.auth == AuthMethod::Password);
    let given = HopSecret { password, passphrase, ..Default::default() };
    let saved_wanted = use_saved_secret == Some(true) && !profile.id.is_empty();
    let dest = legs::choose(profile, given, saved_wanted).await?;
    let profile = &dest.leg.profile;

    let policy = HostKeyPolicy::KnownHosts(known_hosts::default_path()?);
    let r = connect::test_connection(
        &legs::legs_of(&hops),
        profile,
        dest.leg.creds.clone(),
        policy,
        connect::TEST_TIMEOUT,
        &token,
    )
    .await;
    legs::remember_entered(&hops, &r).await;
    let r = r.map_err(|e| legs::ask_again_hop(&hops, e));
    match &r {
        Ok(t) => log::info!(
            "prueba de conexión a {}@{}:{}: correcta ({} ms)",
            profile.username.trim(),
            profile.host.trim(),
            profile.port,
            t.elapsed_ms
        ),
        Err(e) => log::info!(
            "prueba de conexión a {}@{}:{}: {}",
            profile.username.trim(),
            profile.host.trim(),
            profile.port,
            e.kind()
        ),
    }
    r
}

/// Cancela la prueba `test_id` en curso (si ya terminó, no hace nada).
pub fn cancel(test_id: &str) {
    if let Some(t) = TESTS.lock().ok().and_then(|mut t| t.remove(test_id)) {
        t.cancel();
    }
}
