//! Con qué secreto se entra en cada servidor de una conexión (los intermedios y el destino): el que
//! escribió el usuario PARA ESE servidor o, si no, el suyo guardado. Nunca se comparten entre saltos.

use std::collections::HashMap;

use serde::Deserialize;

use super::connect::{Credentials, Leg, WRONG_PASSPHRASE_MSG, WRONG_PASSWORD_MSG};
use super::jump;
use super::keyring::{keyring_get, keyring_set, non_empty};
use crate::error::{AppError, AppResult, HopError};
use crate::types::{AuthMethod, ServerProfile};

/// Lo que escribió el usuario para un intermedio.
#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct HopSecret {
    pub password: Option<String>,
    pub passphrase: Option<String>,
    pub otp: Option<String>,
    /// Guardarlo si la conexión sale bien.
    pub save: bool,
}

/// Por id del servidor intermedio.
pub type HopSecrets = HashMap<String, HopSecret>;

/// Un servidor de la cadena con su secreto ya elegido.
pub(super) struct ChosenLeg {
    pub leg: Leg,
    /// Secreto que escribió el usuario (para guardarlo si se pide).
    user_secret: Option<String>,
    from_keyring: bool,
    save: bool,
}

/// Elige el secreto relevante según el método: el escrito o, si no, el guardado (con `use_saved`).
pub(super) async fn choose(profile: ServerProfile, given: HopSecret, use_saved: bool) -> AppResult<ChosenLeg> {
    let (password, passphrase) = (non_empty(given.password), non_empty(given.passphrase));
    let mut creds = Credentials { otp: non_empty(given.otp), ..Default::default() };
    let mut from_keyring = false;
    let mut stored = None;
    let typed = match profile.auth {
        AuthMethod::Password => password.clone(),
        AuthMethod::Key => passphrase.clone(),
        AuthMethod::Agent => None,
    };
    if typed.is_none() && use_saved && profile.auth != AuthMethod::Agent {
        stored = keyring_get(&profile.id).await?;
        from_keyring = stored.is_some();
    }
    let main = typed.clone().or(stored);
    match profile.auth {
        AuthMethod::Password => creds.password = main,
        AuthMethod::Key => {
            creds.passphrase = main;
            // Contraseña opcional como segundo factor (llave + contraseña).
            creds.password = password;
        }
        AuthMethod::Agent => creds.password = password,
    }
    Ok(ChosenLeg {
        leg: Leg { profile, creds },
        user_secret: typed,
        from_keyring,
        save: given.save,
    })
}

/// Los intermedios de `profile` con sus secretos (error si la cadena no se puede resolver).
pub(super) async fn choose_hops(
    profile: &ServerProfile,
    servers: &[ServerProfile],
    mut given: HopSecrets,
) -> AppResult<Vec<ChosenLeg>> {
    let mut out = Vec::new();
    for hop in jump::resolve(profile, servers)? {
        let secret = given.remove(&hop.id).unwrap_or_default();
        out.push(choose(hop, secret, true).await?);
    }
    Ok(out)
}

impl ChosenLeg {
    /// Si el secreto guardado ya no vale, se pide de nuevo en vez de dar la entrada por rechazada.
    fn ask_again(&self, e: AppError) -> AppError {
        match e {
            AppError::AuthFailed(msg) if self.from_keyring && msg == WRONG_PASSWORD_MSG => {
                log::info!("la contraseña guardada de {} ya no es válida", self.leg.profile.id);
                AppError::NeedsPassword
            }
            AppError::AuthFailed(msg) if self.from_keyring && msg == WRONG_PASSPHRASE_MSG => {
                log::info!("la frase guardada de {} ya no es válida", self.leg.profile.id);
                AppError::NeedsPassphrase
            }
            e => e,
        }
    }

    /// Guarda el secreto que escribió el usuario, si lo pidió.
    async fn remember(&self) -> bool {
        match &self.user_secret {
            Some(secret) if self.save => keyring_set(&self.leg.profile.id, secret.clone()).await,
            _ => false,
        }
    }

    /// Conectado: guarda el secreto si se pidió y devuelve lo que necesita la reconexión. Lo que está en
    /// la bóveda no se queda en memoria (ver `Held::stored_secret`); el código OTP nunca.
    pub(super) async fn settle(self, keep_stored_out: bool) -> Held {
        let saved = self.remember().await;
        let Leg { profile, mut creds } = self.leg;
        let stored_secret = (self.from_keyring || saved) && keep_stored_out;
        if stored_secret {
            match profile.auth {
                AuthMethod::Password => creds.password = None,
                AuthMethod::Key => creds.passphrase = None,
                AuthMethod::Agent => {}
            }
        }
        creds.otp = None;
        Held { profile, creds, stored_secret }
    }
}

/// Traduce el error de una conexión: si lo rechazado era un secreto guardado, se pide ese.
pub(super) fn ask_again(hops: &[ChosenLeg], dest: &ChosenLeg, e: AppError) -> AppError {
    match e {
        AppError::AtHop(h) if h.hop.dest => {
            let HopError { hop, error } = *h;
            AppError::AtHop(Box::new(HopError { hop, error: dest.ask_again(error) }))
        }
        e @ AppError::AtHop(_) => ask_again_hop(hops, e),
        e => dest.ask_again(e),
    }
}

/// Lo mismo solo para los intermedios (la prueba de conexión no pide el secreto del destino).
pub(super) fn ask_again_hop(hops: &[ChosenLeg], e: AppError) -> AppError {
    match e {
        AppError::AtHop(h) if !h.hop.dest => {
            let HopError { hop, error } = *h;
            let error = match hops.get(hop.index) {
                Some(leg) => leg.ask_again(error),
                None => error,
            };
            AppError::AtHop(Box::new(HopError { hop, error }))
        }
        e => e,
    }
}

/// En cuántos intermedios (los primeros) se entró bien, según cómo acabó el intento.
fn entered<T>(result: &AppResult<T>, hops: usize) -> usize {
    match result {
        Ok(_) => hops,
        Err(e) => e.hop().filter(|h| h.opened).map_or(0, |h| h.index.min(hops)),
    }
}

/// Tras una prueba: guarda lo escrito para los intermedios en los que se entró (y se pidió guardar).
pub(super) async fn remember_entered<T>(hops: &[ChosenLeg], result: &AppResult<T>) {
    for hop in hops.iter().take(entered(result, hops.len())) {
        hop.remember().await;
    }
}

pub(super) fn legs_of(hops: &[ChosenLeg]) -> Vec<Leg> {
    hops.iter().map(|h| h.leg.clone()).collect()
}

/// Un servidor de una sesión abierta y lo necesario para volver a entrar en él.
#[derive(Clone)]
pub struct Held {
    pub profile: ServerProfile,
    /// Credenciales que funcionaron (solo en memoria, mientras viva la sesión). Sin OTP.
    /// Si `stored_secret`, sin la contraseña/frase guardada (se lee en cada intento).
    pub creds: Credentials,
    /// La contraseña (método contraseña) o la frase (método llave) está en la bóveda: no se
    /// guarda aquí, se pide a `ReconnectEnv::stored_secret` al reintentar.
    pub stored_secret: bool,
}

impl Held {
    /// Con el secreto de la bóveda puesto.
    pub(super) fn with_secret(&self, secret: Option<String>) -> Credentials {
        let mut creds = self.creds.clone();
        match self.profile.auth {
            AuthMethod::Password => creds.password = secret,
            AuthMethod::Key => creds.passphrase = secret,
            AuthMethod::Agent => {}
        }
        creds
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::HopRef;

    fn failed(index: usize, dest: bool, opened: bool) -> AppResult<()> {
        let hop = HopRef { profile_id: "x".into(), name: "x".into(), host: "x".into(), port: 22, index, dest, opened };
        Err(AppError::AtHop(Box::new(HopError { hop, error: AppError::NeedsPassword })))
    }

    /// «Recordar» solo con los intermedios en los que se entró de verdad.
    #[test]
    fn se_guarda_lo_de_los_saltos_en_los_que_se_entro() {
        assert_eq!(entered(&Ok(()), 2), 2);
        assert_eq!(entered(&failed(2, true, true), 2), 2, "falló el destino: en los dos se entró");
        assert_eq!(entered(&failed(1, false, true), 2), 1, "falló el segundo");
        assert_eq!(entered(&failed(0, false, true), 2), 0);
        assert_eq!(entered(&failed(1, false, false), 2), 0, "faltaba la del segundo: no se abrió nada");
        assert_eq!(entered(&failed(2, true, false), 2), 0, "faltaba la del destino: no se abrió nada");
        assert_eq!(entered(&Err::<(), _>(AppError::Network("plazo".into())), 2), 0);
    }
}
