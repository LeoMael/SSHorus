//! Servidor intermedio contra el servidor de pruebas, saltando por él mismo: se entra en 127.0.0.1:2222
//! (o en un reenviador local que se puede cortar) y desde dentro se llega a `localhost:2222`.
//! Ejecutar: `cargo test --lib ssh::jump_live -- --ignored --test-threads=1`

use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use russh::ChannelMsg;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio_util::sync::CancellationToken;

use super::connect::testutil::*;
use super::connect::{connect_chain, test_connection, Credentials, Leg, DEFAULT_KEEPALIVE_SECS};
use super::handler::{HostKeyPolicy, SharedState};
use super::{disconnect_session, jump, known_hosts, SshSession};
use crate::error::{AppError, AppResult};
use crate::types::ServerProfile;

pub(super) fn hop(port: u16) -> ServerProfile {
    ServerProfile { id: "bastion".into(), name: "Bastión".into(), port, ..test_profile() }
}

/// El destino visto desde dentro: `localhost` es un nombre que resuelve el intermedio.
pub(super) fn dest() -> ServerProfile {
    ServerProfile {
        id: "destino".into(),
        name: "Interno".into(),
        host: "localhost".into(),
        jump_id: Some("bastion".into()),
        ..test_profile()
    }
}

fn pw(p: &str) -> Credentials {
    Credentials { password: Some(p.into()), ..Default::default() }
}

pub(super) fn leg(profile: ServerProfile, password: &str) -> Leg {
    Leg { profile, creds: pw(password) }
}

type Connected = (SshSession, Arc<Mutex<SharedState>>);

async fn via(hops: &[Leg], d: &ServerProfile, password: &str, policy: HostKeyPolicy) -> AppResult<Connected> {
    connect_chain(hops, d, pw(password), policy, Duration::from_secs(u64::from(DEFAULT_KEEPALIVE_SECS))).await
}

async fn via_bastion() -> Connected {
    via(&[leg(hop(TEST_PORT), TEST_PASSWORD)], &dest(), TEST_PASSWORD, HostKeyPolicy::AcceptAny)
        .await
        .expect("conexión por el intermedio")
}

fn fail(r: AppResult<Connected>) -> AppError {
    match r {
        Err(e) => e,
        Ok(_) => panic!("se esperaba un error y conectó"),
    }
}

async fn exec(s: &SshSession, cmd: &str) -> String {
    super::connect::tests::exec(s, cmd).await.0
}

async fn wait_closed(s: &SshSession) -> bool {
    for _ in 0..100 {
        if s.is_closed() {
            return true;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    false
}

/// Reenviador local al servidor de pruebas que se puede cortar; cuenta las conexiones vivas.
pub(super) struct Relay {
    pub port: u16,
    pub alive: Arc<AtomicUsize>,
    cut: Arc<Mutex<CancellationToken>>,
}

impl Relay {
    pub async fn start() -> Self {
        let listener = TcpListener::bind((TEST_HOST, 0)).await.expect("escuchar");
        let port = listener.local_addr().expect("puerto").port();
        let (alive, cut) = (Arc::new(AtomicUsize::new(0)), Arc::new(Mutex::new(CancellationToken::new())));
        let (a, c) = (alive.clone(), cut.clone());
        tokio::spawn(async move {
            while let Ok((mut client, _)) = listener.accept().await {
                let (a, token) = (a.clone(), c.lock().unwrap().clone());
                tokio::spawn(async move {
                    let mut server = TcpStream::connect((TEST_HOST, TEST_PORT)).await.expect("servidor de pruebas");
                    a.fetch_add(1, Ordering::SeqCst);
                    tokio::select! {
                        _ = token.cancelled() => {}
                        _ = tokio::io::copy_bidirectional(&mut client, &mut server) => {}
                    }
                    a.fetch_sub(1, Ordering::SeqCst);
                });
            }
        });
        Self { port, alive, cut }
    }

    /// Corta lo que haya abierto; las conexiones nuevas vuelven a pasar.
    pub fn cut(&self) {
        std::mem::take(&mut *self.cut.lock().unwrap()).cancel();
    }
}

struct TmpKnownHosts(PathBuf);
impl TmpKnownHosts {
    fn new() -> Self {
        Self(std::env::temp_dir().join(format!("sshorus-jump-{}", uuid::Uuid::new_v4())))
    }
    fn policy(&self) -> HostKeyPolicy {
        HostKeyPolicy::KnownHosts(self.0.clone())
    }
}
impl Drop for TmpKnownHosts {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

#[tokio::test]
#[ignore]
async fn conecta_por_dentro_con_terminal_y_sftp() {
    let (s, _) = via_bastion().await;
    assert_eq!(s.info.via.as_deref(), Some("Bastión"));
    assert_eq!(s.info.route, "localhost:2222<127.0.0.1:2222");
    let from = exec(&s, "echo $SSH_CONNECTION").await;
    assert!(from.starts_with("127.0.0.1 ") || from.starts_with("::1 "), "entra desde el propio servidor: {from}");

    // Terminal con PTY.
    let mut ch = s.open_channel().await.expect("canal");
    ch.request_pty(true, "xterm-256color", 80, 24, 0, 0, &[]).await.expect("pty");
    ch.request_shell(true).await.expect("shell");
    ch.data(&b"echo hola-$((40+2))\n"[..]).await.expect("escribir");
    let mut seen = String::new();
    while !seen.contains("hola-42") {
        match tokio::time::timeout(Duration::from_secs(10), ch.wait()).await.expect("sin respuesta") {
            Some(ChannelMsg::Data { data }) => seen.push_str(&String::from_utf8_lossy(&data)),
            Some(_) => {}
            None => panic!("la terminal se cerró: {seen}"),
        }
    }

    // SFTP: varios archivos a la vez en los dos sentidos (mucho tráfico por el mismo cable).
    let dir = format!("/config/tmp-jump-{}", uuid::Uuid::new_v4());
    exec(&s, &format!("mkdir -p {dir}")).await;
    let data: Arc<Vec<u8>> = Arc::new((0..12 * 1024 * 1024u32).map(|i| (i.wrapping_mul(2_654_435_761) >> 24) as u8).collect());
    let s = Arc::new(s);
    let work = (0..4).map(|i| {
        let (s, data, path) = (s.clone(), data.clone(), format!("{dir}/f{i}"));
        async move {
            let sftp = s.open_sftp().await.expect("sftp");
            let mut f = sftp.create(&path).await.expect("crear");
            f.write_all(&data).await.expect("subir");
            f.shutdown().await.expect("cerrar");
            let mut back = Vec::new();
            sftp.open(&path).await.expect("abrir").read_to_end(&mut back).await.expect("bajar");
            assert!(back == *data, "el archivo {path} vuelve igual");
        }
    });
    tokio::time::timeout(Duration::from_secs(90), futures::future::join_all(work))
        .await
        .expect("las transferencias por el intermedio no pueden quedarse paradas");
    exec(&s, &format!("rm -rf {dir}")).await;
    disconnect_session(&s).await;
}

#[tokio::test]
#[ignore]
async fn dos_saltos_seguidos() {
    let first = ServerProfile { id: "primero".into(), name: "Primero".into(), ..test_profile() };
    let mut second = hop(TEST_PORT);
    second.jump_id = Some("primero".into());
    let hops = [leg(first, TEST_PASSWORD), leg(second, TEST_PASSWORD)];
    let (s, _) = via(&hops, &dest(), TEST_PASSWORD, HostKeyPolicy::AcceptAny).await.expect("dos saltos");
    assert_eq!(exec(&s, "echo bien").await.trim(), "bien");
    assert_eq!(s.info.via.as_deref(), Some("Primero → Bastión"));
    disconnect_session(&s).await;
    // Contraseña errónea en el segundo: se dice cuál.
    let hops = [hops[0].clone(), leg(hops[1].profile.clone(), "mala")];
    let e = fail(via(&hops, &dest(), TEST_PASSWORD, HostKeyPolicy::AcceptAny).await);
    assert_eq!(e.hop().map(|h| (h.index, h.name.as_str(), h.dest)), Some((1, "Bastión", false)));
}

/// Cada huella se comprueba con su host y puerto: la del intermedio no vale para el destino.
#[tokio::test]
#[ignore]
async fn la_huella_de_cada_salto_se_comprueba() {
    let kh = TmpKnownHosts::new();
    let hops = [leg(hop(TEST_PORT), TEST_PASSWORD)];
    let d = dest();
    let try_it = || via(&hops, &d, TEST_PASSWORD, kh.policy());

    let e = fail(try_it().await);
    assert!(!e.hop().expect("salto").dest, "primero, la del intermedio: {e}");
    let AppError::HostKeyUnknown(k) = e.root() else { panic!("{e:?}") };
    assert_eq!((k.host.as_str(), k.port), (TEST_HOST, TEST_PORT));
    known_hosts::trust(&kh.0, &k.host, k.port, &k.key_openssh).expect("guardar");

    let e = fail(try_it().await);
    assert!(e.hop().expect("salto").dest && e.kind() == "HostKeyUnknown", "la del destino sigue sin conocerse: {e}");
    let AppError::HostKeyUnknown(k) = e.root() else { panic!("{e:?}") };
    assert_eq!((k.host.as_str(), k.port), ("localhost", TEST_PORT));

    // Guardada otra distinta: cambiada, y tampoco entra.
    let other = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl";
    known_hosts::trust(&kh.0, "localhost", TEST_PORT, other).expect("guardar otra");
    let e = fail(try_it().await);
    assert_eq!(k.algorithm, "ssh-ed25519", "la otra llave es del mismo tipo");
    assert_eq!((e.kind(), e.hop().is_some_and(|h| h.dest)), ("HostKeyChanged", true), "{e}");

    known_hosts::trust(&kh.0, "localhost", TEST_PORT, &k.key_openssh).expect("confiar");
    let (s, _) = try_it().await.expect("con las dos huellas entra");
    disconnect_session(&s).await;
}

#[tokio::test]
#[ignore]
async fn la_contrasena_erronea_dice_de_que_salto_es() {
    let bad_hop = [leg(hop(TEST_PORT), "mala")];
    let e = fail(via(&bad_hop, &dest(), TEST_PASSWORD, HostKeyPolicy::AcceptAny).await);
    assert_eq!(e.kind(), "AuthFailed");
    assert!(e.to_string().contains("servidor intermedio «Bastión»"), "{e}");
    assert!(e.hop().is_some_and(|h| h.opened), "ya se había abierto la conexión");

    let hops = [leg(hop(TEST_PORT), TEST_PASSWORD)];
    let e = fail(via(&hops, &dest(), "mala", HostKeyPolicy::AcceptAny).await);
    assert_eq!(e.kind(), "AuthFailed");
    assert!(e.to_string().contains("destino «Interno»"), "{e}");

    // Sin contraseña del intermedio: se pide la suya, antes de abrir nada.
    let none = [Leg { profile: hop(1), creds: Credentials::default() }];
    let e = fail(via(&none, &dest(), TEST_PASSWORD, HostKeyPolicy::AcceptAny).await);
    assert_eq!((e.kind(), e.hop().map(|h| h.profile_id.as_str())), ("NeedsPassword", Some("bastion")));
    assert!(e.hop().is_some_and(|h| !h.opened), "no se abrió nada");
}

#[tokio::test]
#[ignore]
async fn si_cae_el_intermedio_cae_el_destino() {
    let relay = Relay::start().await;
    let (s, shared) = via(&[leg(hop(relay.port), TEST_PASSWORD)], &dest(), TEST_PASSWORD, HostKeyPolicy::AcceptAny)
        .await
        .expect("conexión");
    assert_eq!(exec(&s, "echo vivo").await.trim(), "vivo");
    relay.cut();
    assert!(wait_closed(&s).await, "el destino se da por caído");
    tokio::time::sleep(Duration::from_millis(300)).await;
    let reason = shared.lock().unwrap().disconnect_reason.clone().unwrap_or_default();
    assert!(reason.contains("Se cayó el servidor intermedio «Bastión»"), "{reason}");
}

/// Con el destino escribiendo sin parar (cola llena) la caída también se nota.
#[tokio::test]
#[ignore]
async fn si_cae_el_intermedio_a_mitad_de_una_subida_tambien_se_nota() {
    let relay = Relay::start().await;
    let (s, _) = via(&[leg(hop(relay.port), TEST_PASSWORD)], &dest(), TEST_PASSWORD, HostKeyPolicy::AcceptAny)
        .await
        .expect("conexión");
    let ch = s.open_channel().await.expect("canal");
    ch.exec(false, "sleep 60").await.expect("exec"); // nadie lee: la ventana se llena
    let writer = tokio::spawn(async move {
        let chunk = vec![0u8; 64 * 1024];
        while ch.data(&chunk[..]).await.is_ok() {}
    });
    tokio::time::sleep(Duration::from_secs(1)).await;
    relay.cut();
    assert!(wait_closed(&s).await, "el destino se da por caído");
    // russh deja esperando a quien escribía en la ventana llena (igual que en una conexión directa).
    writer.abort();
}

#[tokio::test]
#[ignore]
async fn al_cerrar_el_destino_se_cierra_su_intermedio() {
    let relay = Relay::start().await;
    let hops = [leg(hop(relay.port), TEST_PASSWORD)];
    let gone = || async {
        for _ in 0..50 {
            if relay.alive.load(Ordering::SeqCst) == 0 {
                return true;
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
        false
    };
    let (s, _) = via(&hops, &dest(), TEST_PASSWORD, HostKeyPolicy::AcceptAny).await.expect("conexión");
    assert_eq!(relay.alive.load(Ordering::SeqCst), 1);
    disconnect_session(&s).await;
    assert!(gone().await, "no queda abierta la conexión del intermedio");

    // Tampoco si el destino no deja entrar, no existe o se suelta sin despedirse.
    fail(via(&hops, &dest(), "mala", HostKeyPolicy::AcceptAny).await);
    assert!(gone().await, "contraseña errónea del destino");
    let nowhere = ServerProfile { port: 9, ..dest() };
    let e = fail(via(&hops, &nowhere, TEST_PASSWORD, HostKeyPolicy::AcceptAny).await);
    assert!(matches!(e.root(), AppError::Network(m) if m.contains("«Bastión» no pudo conectar con localhost:9")), "{e}");
    assert!(gone().await, "puerto cerrado");
    let nameless = ServerProfile { host: "no-existe.invalid".into(), ..dest() };
    let e = fail(via(&hops, &nameless, TEST_PASSWORD, HostKeyPolicy::AcceptAny).await);
    assert_eq!(e.kind(), "Network", "el nombre lo resuelve el intermedio: {e}");
    let (s, _) = via(&hops, &dest(), TEST_PASSWORD, HostKeyPolicy::AcceptAny).await.expect("conexión");
    drop(s);
    assert!(gone().await, "sesión soltada");
}

#[tokio::test]
#[ignore]
async fn probar_conexion_pasa_por_el_intermedio() {
    let cancel = CancellationToken::new();
    let limit = Duration::from_secs(10);
    let ok = [leg(hop(TEST_PORT), TEST_PASSWORD)];
    let r = test_connection(&ok, &dest(), pw(TEST_PASSWORD), HostKeyPolicy::AcceptAny, limit, &cancel).await;
    assert_eq!(r.expect("prueba").skipped, None);
    // Sin la contraseña del destino: red y huella, pasando igual por el intermedio.
    let r = test_connection(&ok, &dest(), Credentials::default(), HostKeyPolicy::AcceptAny, limit, &cancel).await;
    assert!(r.expect("prueba").skipped.is_some());
    let bad = [leg(hop(TEST_PORT), "mala")];
    let e = test_connection(&bad, &dest(), Credentials::default(), HostKeyPolicy::AcceptAny, limit, &cancel).await;
    assert!(e.is_err_and(|e| e.hop().is_some_and(|h| !h.dest)));
    // Sin preparar el intermedio no se conecta directo.
    let e = test_connection(&[], &dest(), pw(TEST_PASSWORD), HostKeyPolicy::AcceptAny, limit, &cancel).await;
    assert!(matches!(e, Err(AppError::Invalid(m)) if m.contains("no se conecta directo")));
}

#[tokio::test]
#[ignore]
async fn un_circulo_no_abre_nada() {
    let relay = Relay::start().await;
    let mut a = hop(relay.port);
    a.jump_id = Some("destino".into());
    let servers = [a.clone(), dest()];
    assert!(matches!(jump::resolve(&dest(), &servers), Err(AppError::Invalid(m)) if m.contains("círculo")));
    // Y aunque alguien montara la cadena a mano, no cuadra con el perfil.
    let e = fail(via(&[leg(a, TEST_PASSWORD)], &dest(), TEST_PASSWORD, HostKeyPolicy::AcceptAny).await);
    assert_eq!(e.kind(), "Invalid");
    assert_eq!(relay.alive.load(Ordering::SeqCst), 0);
}

/// El destino acepta TCP, manda su banner y se calla a mitad de la negociación: soltar el intento (o que
/// venza) no puede dejar viva la conexión con el intermedio.
#[tokio::test]
#[ignore]
async fn un_destino_mudo_no_deja_vivo_el_intermedio() {
    let (helper, _) = via_bastion().await;
    let mute = helper.open_channel().await.expect("canal");
    let script = "(printf 'SSH-2.0-mudo\\r\\n'; sleep 60) | nc -l -p 2299 >/dev/null & echo $!; wait";
    mute.exec(false, script).await.expect("exec");
    tokio::time::sleep(Duration::from_millis(800)).await;

    let relay = Relay::start().await;
    let hops = [leg(hop(relay.port), TEST_PASSWORD)];
    let silent = ServerProfile { port: 2299, ..dest() };
    let attempt = via(&hops, &silent, TEST_PASSWORD, HostKeyPolicy::AcceptAny);
    let r = tokio::time::timeout(Duration::from_secs(3), attempt).await;
    assert!(r.is_err(), "se queda esperando la negociación");
    assert_eq!(relay.alive.load(Ordering::SeqCst), 1, "con el intermedio abierto");
    let mut gone = false;
    for _ in 0..60 {
        gone = relay.alive.load(Ordering::SeqCst) == 0;
        if gone {
            break;
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    exec(&helper, "pkill -f 'nc -l -p 2299'; pkill -f 'sleep 60'; true").await;
    disconnect_session(&helper).await;
    assert!(gone, "al soltar el intento se cierra el intermedio");
}

/// Un túnel local por el destino: sale por su red, no por la del PC.
#[tokio::test]
#[ignore]
async fn los_tuneles_van_por_la_conexion_del_destino() {
    let (s, _) = via_bastion().await;
    let ch = s.handle.channel_open_direct_tcpip("localhost", u32::from(TEST_PORT), "127.0.0.1", 0).await.expect("túnel");
    let mut stream = ch.into_stream();
    let mut banner = [0u8; 4];
    stream.read_exact(&mut banner).await.expect("leer");
    assert_eq!(&banner, b"SSH-");
    disconnect_session(&s).await;
}
