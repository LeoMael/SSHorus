//! Conectar pasando por los servidores intermedios del perfil: cada salto entra con SUS credenciales y
//! verifica SU huella (host y puerto propios), y por dentro va el siguiente (ver `transit`).

use std::sync::{Arc, Mutex};
use std::time::Duration;

use russh::client::Handle;
use russh::keys::PrivateKey;

use super::auth::{authenticate, AuthCtx};
use super::key::load_key;
use super::transit::Transit;
use super::{now_ms, open_transport, target, Credentials, AUTH_TIMEOUT};
use crate::error::{AppError, AppResult, HopError};
use crate::ssh::handler::{ClientHandler, HostKeyPolicy, SharedState};
use crate::ssh::{jump, SshSession};
use crate::types::{AuthMethod, HopRef, ServerProfile, SessionInfo};

type Opened = (Handle<ClientHandler>, Arc<Mutex<SharedState>>);

/// Un intermedio y las credenciales para entrar en él (solo en él).
#[derive(Clone)]
pub struct Leg {
    pub profile: ServerProfile,
    pub creds: Credentials,
}

/// Hasta dónde llegó una prueba de conexión.
pub(super) enum Reached {
    /// Entró en el destino.
    In(Handle<ClientHandler>),
    /// Llegó y la huella es buena, pero falta un secreto del destino (o su código).
    Needs(AppError),
}

/// Conexión completa pasando por `hops` (del primero al más cercano; vacío = directa). Los `hops` tienen
/// que ser los que pide el perfil: si no, no se abre nada. Con intermedios, los errores dicen en cuál.
pub(crate) async fn connect_chain(
    hops: &[Leg],
    profile: &ServerProfile,
    creds: Credentials,
    policy: HostKeyPolicy,
    keepalive: Duration,
) -> AppResult<(SshSession, Arc<Mutex<SharedState>>)> {
    let before: Vec<&ServerProfile> = hops.iter().map(|h| &h.profile).collect();
    jump::check_chain(profile, &before)?;
    // Preparar las llaves antes de abrir la red: errores de archivo/frase llegan antes.
    let prepared = prepare(hops).await?;
    let dest = Leg { profile: profile.clone(), creds };
    let dest = PreparedLeg::new(&dest, &before)
        .await
        .map_err(|e| annotate(hops, profile, hops.len(), false, e))?;

    let transit = open_hops(&prepared, hops, profile, &policy, keepalive).await?;
    let (handle, shared) = dest
        .open(transit, policy, keepalive)
        .await
        .map_err(|e| annotate(hops, profile, hops.len(), true, e))?;
    let info = SessionInfo {
        id: uuid::Uuid::new_v4().to_string(),
        profile_id: profile.id.clone(),
        name: dest.name,
        host: dest.host,
        port: dest.port,
        username: dest.user,
        connected_at: now_ms(),
        route: dest.route,
        via: jump::via_label(&before),
    };
    Ok((SshSession { info, handle }, shared))
}

/// Prueba: recorre la cadena UNA vez (los códigos 2FA de los intermedios no valen dos veces) y entra en el
/// destino. Si falta un secreto suyo, al menos comprueba que se llega y su huella.
pub(super) async fn probe_chain(
    hops: &[Leg],
    profile: &ServerProfile,
    creds: Credentials,
    policy: HostKeyPolicy,
    keepalive: Duration,
) -> AppResult<Reached> {
    let before: Vec<&ServerProfile> = hops.iter().map(|h| &h.profile).collect();
    jump::check_chain(profile, &before)?;
    let at_dest = |sent| move |e| annotate(hops, profile, hops.len(), sent, e);
    let prepared = prepare(hops).await?;
    let leg = Leg { profile: profile.clone(), creds };
    let dest = match PreparedLeg::new(&leg, &before).await {
        Ok(d) => Ok(d),
        Err(e @ (AppError::NeedsPassword | AppError::NeedsPassphrase)) => Err(e),
        Err(e) => return Err(at_dest(false)(e)),
    };
    let transit = open_hops(&prepared, hops, profile, &policy, keepalive).await?;
    let needs = match dest {
        Ok(dest) => match dest.open(transit, policy, keepalive).await {
            Ok((handle, _)) => return Ok(Reached::In(handle)),
            // Lo pidió el servidor al autenticar: red y huella ya están comprobadas.
            Err(e @ (AppError::NeedsPassword | AppError::NeedsPassphrase | AppError::NeedsOtp(_))) => e,
            Err(e) => return Err(at_dest(true)(e)),
        },
        // Sin el secreto no se puede autenticar: solo red y huella.
        Err(missing) => {
            let (host, port) = target(profile)?;
            let handler = ClientHandler::new(&host, port, &jump::route_key(profile, &before), policy);
            let (handle, _, _breaker) = open_transport(handler, transit, keepalive).await.map_err(at_dest(true))?;
            close_quietly(&handle).await;
            missing
        }
    };
    Ok(Reached::Needs(needs))
}

/// Cierra una conexión de prueba sin esperar más de 2 s.
pub(super) async fn close_quietly(handle: &Handle<ClientHandler>) {
    let fut = handle.disconnect(russh::Disconnect::ByApplication, "Prueba de conexión", "es");
    let _ = tokio::time::timeout(Duration::from_secs(2), fut).await;
}

async fn prepare(hops: &[Leg]) -> AppResult<Vec<PreparedLeg>> {
    let mut out = Vec::with_capacity(hops.len());
    for (i, leg) in hops.iter().enumerate() {
        let before: Vec<&ServerProfile> = hops.iter().take(i).map(|h| &h.profile).collect();
        let ready = PreparedLeg::new(leg, &before).await;
        out.push(ready.map_err(|e| annotate(hops, &leg.profile, i, false, e))?);
    }
    Ok(out)
}

/// Entra en cada intermedio por el anterior. Devuelve el último (None si no hay ninguno).
async fn open_hops(
    prepared: &[PreparedLeg],
    hops: &[Leg],
    dest: &ServerProfile,
    policy: &HostKeyPolicy,
    keepalive: Duration,
) -> AppResult<Option<Transit>> {
    let mut transit: Option<Transit> = None;
    for (i, leg) in prepared.iter().enumerate() {
        let (handle, shared) = leg
            .open(transit.take(), policy.clone(), keepalive)
            .await
            .map_err(|e| annotate(hops, dest, i, true, e))?;
        transit = Some(Transit { name: leg.name.clone(), handle, shared });
    }
    Ok(transit)
}

/// Con intermedios, añade al error en qué servidor de la cadena ocurrió (`i` = posición; el último es el
/// destino) y si ya se había abierto la cadena hasta él (`opened`: en los de antes se entró bien). Sin
/// intermedios, o si SSHorus está bloqueado, el error se queda como está.
fn annotate(hops: &[Leg], dest: &ServerProfile, i: usize, opened: bool, e: AppError) -> AppError {
    if hops.is_empty() || matches!(e, AppError::Locked | AppError::AtHop(_)) {
        return e;
    }
    let p = hops.get(i).map_or(dest, |h| &h.profile);
    let hop = HopRef {
        profile_id: p.id.clone(),
        name: display_name(p),
        host: p.host.trim().to_string(),
        port: if p.port == 0 { 22 } else { p.port },
        index: i,
        dest: i >= hops.len(),
        opened,
    };
    AppError::AtHop(Box::new(HopError { hop, error: e }))
}

fn display_name(p: &ServerProfile) -> String {
    if p.name.trim().is_empty() {
        format!("{}@{}", p.username.trim(), p.host.trim())
    } else {
        p.name.clone()
    }
}

/// Un servidor de la cadena listo para abrir: datos comprobados y llave cargada.
struct PreparedLeg {
    name: String,
    host: String,
    port: u16,
    user: String,
    route: String,
    auth: AuthMethod,
    creds: Credentials,
    key: Option<Arc<PrivateKey>>,
}

impl PreparedLeg {
    async fn new(leg: &Leg, before: &[&ServerProfile]) -> AppResult<Self> {
        let (profile, creds) = (&leg.profile, leg.creds.clone());
        let (host, port) = target(profile)?;
        let key = match profile.auth {
            AuthMethod::Key => Some(Arc::new(load_key(profile, creds.passphrase.as_deref()).await?)),
            AuthMethod::Password if creds.password.is_none() => return Err(AppError::NeedsPassword),
            _ => None,
        };
        Ok(Self {
            name: display_name(profile),
            host,
            port,
            user: profile.username.trim().to_string(),
            route: jump::route_key(profile, before),
            auth: profile.auth,
            creds,
            key,
        })
    }

    /// Abre la conexión (por el intermedio anterior, si lo hay), verifica la huella y autentica.
    async fn open(&self, transit: Option<Transit>, policy: HostKeyPolicy, keepalive: Duration) -> AppResult<Opened> {
        let handler = ClientHandler::new(&self.host, self.port, &self.route, policy);
        let (mut handle, shared, breaker) = open_transport(handler, transit, keepalive).await?;
        let mut ctx = AuthCtx {
            user: &self.user,
            password: self.creds.password.as_deref().filter(|p| !p.is_empty()),
            otp: self.creds.otp.as_deref().map(str::trim).filter(|p| !p.is_empty()),
            key: self.key.clone(),
            used_password: false,
            used_key: false,
            ki_rounds: 0,
        };
        let auth = authenticate(&mut handle, self.auth, &mut ctx);
        let res = match tokio::time::timeout(AUTH_TIMEOUT, auth).await {
            Ok(r) => r,
            Err(_) => Err(AppError::Network(
                "El servidor tardó demasiado en responder a la autenticación".into(),
            )),
        };
        if let Err(e) = res {
            let _ = handle
                .disconnect(russh::Disconnect::ByApplication, "", "es")
                .await;
            return Err(e);
        }
        if let Some(b) = breaker {
            b.disarm();
        }
        Ok((handle, shared))
    }
}
