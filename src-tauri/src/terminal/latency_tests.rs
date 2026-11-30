//! Medida (no se ejecuta sola) del tiempo tecla → eco de una terminal, contra el servidor de pruebas:
//! por el motor (`spawn_terminal`, hasta que la salida llegaría a la interfaz) y, como referencia con el mismo
//! comando remoto, por un canal russh directo (sin nuestra tarea ni el agrupado) y por el `ssh` del sistema.
//!
//! `cargo test --lib terminal::latency -- --ignored --nocapture --test-threads=1`
//!
//! Cada caso se mide varias veces alternando los tres caminos, para que la carga de la máquina los afecte por igual.

use std::os::unix::fs::PermissionsExt;
use std::process::Stdio;
use std::sync::Arc;
use std::time::{Duration, Instant};

use russh::ChannelMsg;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::mpsc;

use super::tmux::{self, ProbeResult};
use super::{spawn_terminal, ShellStart};
use crate::ssh::connect::testutil::{test_creds, test_profile, TEST_HOST, TEST_PASSWORD, TEST_PORT, TEST_USER};
use crate::ssh::handler::HostKeyPolicy;
use crate::ssh::SshSession;

/// La tecla: no aparece ni en la salida de relleno ni en las secuencias de tmux.
const KEY: u8 = b'#';
const KEYS: usize = 200;
const ROUNDS: usize = 2;
const TMUX_NAME: &str = "sshorus-latencia";
const READY: &str = "listo-5";
/// Ida y vuelta simulada en el caso «red lejana» (la del VPS del usuario).
const FAR_RTT: Duration = Duration::from_millis(115);

#[derive(Clone, Copy, Debug, PartialEq)]
enum Path {
    Engine,
    Russh,
    OpenSsh,
}

#[derive(Clone, Copy)]
enum Typing {
    /// Una tecla, se espera su eco, pausa, la siguiente.
    OneByOne { pause: Duration },
    /// Teclas cada `every` sin esperar los ecos.
    Fast { every: Duration },
}

struct Case {
    name: &'static str,
    /// Lo que corre en el servidor (el eco de la tecla lo hace el propio PTY).
    remote: String,
    typing: Typing,
    port: u16,
    /// Se abre una shell dentro de tmux (hay que escribirle lo que debe correr): por dónde cerrar su sesión.
    tmux: Option<Arc<SshSession>>,
}

impl Case {
    fn new(name: &'static str, remote: &str, typing: Typing, port: u16) -> Self {
        Self { name, remote: remote.into(), typing, port, tmux: None }
    }
}

/// Una terminal abierta por cualquiera de los caminos.
struct Term {
    input: mpsc::UnboundedSender<Vec<u8>>,
    output: mpsc::UnboundedReceiver<(Instant, Vec<u8>)>,
}

async fn session(port: u16) -> Arc<SshSession> {
    let mut profile = test_profile();
    profile.port = port;
    let (s, _) = crate::ssh::connect::connect_policy(&profile, test_creds(), HostKeyPolicy::AcceptAny)
        .await
        .expect("conectar al servidor de pruebas");
    Arc::new(s)
}

async fn open(path: Path, port: u16, cmd: String) -> Term {
    match path {
        Path::Engine => engine(session(port).await, cmd).await,
        Path::Russh => direct(session(port).await, cmd).await,
        Path::OpenSsh => openssh(port, cmd),
    }
}

async fn engine(session: Arc<SshSession>, cmd: String) -> Term {
    let (out_tx, output) = mpsc::unbounded_channel();
    let on_data = move |d| drop(out_tx.send((Instant::now(), d)));
    let handle = spawn_terminal(session, ShellStart::Exec(cmd), 100, 30, on_data, |_| {}).await.expect("abrir");
    let (input, mut in_rx) = mpsc::unbounded_channel::<Vec<u8>>();
    tokio::spawn(async move {
        while let Some(d) = in_rx.recv().await {
            if handle.write(d).is_err() {
                break;
            }
        }
        handle.close();
    });
    Term { input, output }
}

async fn direct(session: Arc<SshSession>, cmd: String) -> Term {
    let mut ch = session.open_channel().await.expect("canal");
    ch.request_pty(false, "xterm-256color", 100, 30, 0, 0, &[]).await.expect("pty");
    ch.exec(false, cmd.as_bytes()).await.expect("exec");
    let (out_tx, output) = mpsc::unbounded_channel();
    let (input, mut in_rx) = mpsc::unbounded_channel::<Vec<u8>>();
    tokio::spawn(async move {
        let _session = session;
        loop {
            tokio::select! {
                msg = ch.wait() => match msg {
                    Some(ChannelMsg::Data { data }) => drop(out_tx.send((Instant::now(), data.to_vec()))),
                    Some(ChannelMsg::Close) | None => break,
                    Some(_) => {}
                },
                d = in_rx.recv() => match d {
                    Some(d) => ch.data_bytes(d).await.expect("escribir"),
                    None => break,
                },
            }
        }
        let _ = ch.close().await;
    });
    Term { input, output }
}

/// El cliente de referencia. Sin su espera para ocultar el ritmo de tecleo (redondea a 20 ms).
fn openssh(port: u16, cmd: String) -> Term {
    let askpass = std::env::temp_dir().join(format!("sshorus-latencia-{}.sh", uuid::Uuid::new_v4()));
    std::fs::write(&askpass, format!("#!/bin/sh\necho {TEST_PASSWORD}\n")).expect("askpass");
    std::fs::set_permissions(&askpass, std::fs::Permissions::from_mode(0o700)).expect("permisos");
    let mut child = tokio::process::Command::new("ssh")
        .args(["-tt", "-q", "-F", "none", "-p", &port.to_string()])
        .args(["-o", "StrictHostKeyChecking=no", "-o", "UserKnownHostsFile=/dev/null"])
        .args(["-o", "GlobalKnownHostsFile=/dev/null", "-o", "IdentityAgent=none", "-o", "PubkeyAuthentication=no"])
        .args(["-o", "ObscureKeystrokeTiming=no", "-l", TEST_USER, TEST_HOST, &cmd])
        .env("SSH_ASKPASS", &askpass)
        .env("SSH_ASKPASS_REQUIRE", "force")
        .env("TERM", "xterm-256color")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .expect("ejecutar ssh");
    let (mut stdin, mut stdout) = (child.stdin.take().expect("stdin"), child.stdout.take().expect("stdout"));
    let (out_tx, output) = mpsc::unbounded_channel();
    let (input, mut in_rx) = mpsc::unbounded_channel::<Vec<u8>>();
    tokio::spawn(async move {
        let mut buf = vec![0u8; 64 * 1024];
        while let Ok(n @ 1..) = stdout.read(&mut buf).await {
            if out_tx.send((Instant::now(), buf[..n].to_vec())).is_err() {
                break;
            }
        }
    });
    tokio::spawn(async move {
        let _child = child;
        while let Some(d) = in_rx.recv().await {
            if stdin.write_all(&d).await.is_err() || stdin.flush().await.is_err() {
                break;
            }
        }
        let _ = std::fs::remove_file(askpass);
    });
    Term { input, output }
}

impl Term {
    fn send(&self, data: &[u8]) {
        self.input.send(data.to_vec()).expect("la terminal terminó antes de tiempo");
    }

    async fn recv(&mut self) -> (Instant, Vec<u8>) {
        tokio::time::timeout(Duration::from_secs(20), self.output.recv())
            .await
            .expect("salida a tiempo")
            .expect("la terminal terminó antes de tiempo")
    }

    async fn wait_for(&mut self, text: &str) {
        let mut acc = String::new();
        while !acc.contains(text) {
            acc.push_str(&String::from_utf8_lossy(&self.recv().await.1));
        }
    }

    /// Espera un trozo con ecos: cuándo llegó y cuántos trae. Va sumando a `bytes`.
    async fn echoes(&mut self, bytes: &mut usize) -> (Instant, usize) {
        loop {
            let (at, d) = self.recv().await;
            *bytes += d.len();
            let n = d.iter().filter(|b| **b == KEY).count();
            if n > 0 {
                return (at, n);
            }
        }
    }
}

/// Tiempos tecla → eco y bytes recibidos.
async fn type_keys(term: &mut Term, typing: Typing) -> (Vec<Duration>, usize) {
    let (mut times, mut bytes) = (Vec::with_capacity(KEYS), 0);
    match typing {
        Typing::OneByOne { pause } => {
            for _ in 0..KEYS {
                let t0 = Instant::now();
                term.send(&[KEY]);
                let (at, _) = term.echoes(&mut bytes).await;
                times.push(at.checked_duration_since(t0).expect("el eco llegó antes que la tecla"));
                tokio::time::sleep(pause).await;
            }
        }
        Typing::Fast { every } => {
            let input = term.input.clone();
            let typist = tokio::spawn(async move {
                let mut sent = Vec::with_capacity(KEYS);
                let mut tick = tokio::time::interval(every);
                for _ in 0..KEYS {
                    tick.tick().await;
                    sent.push(Instant::now());
                    input.send(vec![KEY]).expect("enviar");
                }
                sent
            });
            let mut seen = Vec::with_capacity(KEYS);
            while seen.len() < KEYS {
                let (at, n) = term.echoes(&mut bytes).await;
                seen.extend(std::iter::repeat_n(at, n));
            }
            let sent = typist.await.expect("teclear");
            times.extend(
                seen.iter().zip(&sent).map(|(a, s)| a.checked_duration_since(*s).expect("el eco llegó antes que la tecla")),
            );
        }
    }
    (times, bytes)
}

fn percentile(sorted: &[Duration], p: usize) -> f64 {
    sorted[(sorted.len() * p / 100).min(sorted.len() - 1)].as_secs_f64() * 1000.0
}

fn report(name: &str, path: Path, mut times: Vec<Duration>, bytes: usize) {
    times.sort();
    let ms = |p| percentile(&times, p);
    println!(
        "{name:<34} {:<8} n={:<4} mediana {:>8.3} ms   p95 {:>8.3} ms   máx {:>8.3} ms   {:>9} KB recibidos",
        format!("{path:?}"),
        times.len(),
        ms(50),
        ms(95),
        ms(100),
        bytes / 1024
    );
}

async fn run(case: &Case) {
    let paths = [Path::Engine, Path::Russh, Path::OpenSsh];
    let mut totals = paths.map(|p| (p, Vec::new(), 0));
    for _ in 0..ROUNDS {
        for (path, times, bytes) in &mut totals {
            if let Some(s) = &case.tmux {
                tmux::kill(s.clone(), &[TMUX_NAME.to_string()]).await.expect("cerrar tmux");
            }
            let mut term = open(*path, case.port, case.remote.clone()).await;
            if case.tmux.is_some() {
                tokio::time::sleep(Duration::from_millis(500)).await;
                term.send(b"clear; echo listo-$((2+3)); cat >/dev/null\r");
            }
            term.wait_for(READY).await;
            tokio::time::sleep(Duration::from_millis(300)).await;
            let (t, b) = type_keys(&mut term, case.typing).await;
            times.extend(t);
            *bytes += b;
        }
    }
    for (path, times, bytes) in totals {
        report(case.name, path, times, bytes);
    }
}

const ONE_BY_ONE: Typing = Typing::OneByOne { pause: Duration::from_millis(15) };
const FAST: Typing = Typing::Fast { every: Duration::from_millis(5) };
/// Solo el eco del PTY.
const QUIET: &str = "echo listo-$((2+3)); exec cat >/dev/null";

/// Con salida moderada de otro programa (unos 20 KB/s).
const DOTS: &str = "echo listo-$((2+3)); while :; do echo ......................................................; sleep 0.002; done & exec cat >/dev/null";
/// Con salida a toda velocidad.
const FLOOD: &str =
    "echo listo-$((2+3)); yes ...................................................... & exec cat >/dev/null";

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore]
async fn key_to_echo() {
    for case in [
        Case::new("teclas sueltas", QUIET, ONE_BY_ONE, TEST_PORT),
        Case::new("teclas cada 5 ms", QUIET, FAST, TEST_PORT),
        Case::new("con salida continua (bucle)", DOTS, ONE_BY_ONE, TEST_PORT),
        Case::new("con salida a tope (yes)", FLOOD, ONE_BY_ONE, TEST_PORT),
    ] {
        run(&case).await;
    }
}

/// Con la ida y vuelta de un servidor lejano: nada en el motor debe esperar un viaje más.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore]
async fn key_to_echo_far() {
    let port = delayed_proxy(FAR_RTT / 2).await;
    for case in [
        Case::new("lejos: teclas sueltas", QUIET, ONE_BY_ONE, port),
        Case::new("lejos: teclas cada 5 ms", QUIET, FAST, port),
        Case::new("lejos: con salida continua (bucle)", DOTS, ONE_BY_ONE, port),
    ] {
        run(&case).await;
    }
}

/// Una terminal persistente (dentro de tmux), con el mismo comando que usa la app.
#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
#[ignore]
async fn key_to_echo_tmux() {
    let s = session(TEST_PORT).await;
    let ProbeResult::Found(probe) = tmux::probe(&s).await.expect("buscar tmux") else {
        println!("sin tmux en el servidor de pruebas: se omite");
        return;
    };
    let cmd = tmux::attach_command(&probe, TMUX_NAME, 30, false).expect("comando tmux");
    for (name, typing) in [("tmux: teclas sueltas", ONE_BY_ONE), ("tmux: teclas cada 5 ms", FAST)] {
        run(&Case { tmux: Some(s.clone()), ..Case::new(name, &cmd, typing, TEST_PORT) }).await;
    }
    tmux::kill(s, &[TMUX_NAME.to_string()]).await.expect("cerrar tmux");
}

/// Reenvía al servidor de pruebas retrasando cada sentido `delay` (sin perder caudal).
async fn delayed_proxy(delay: Duration) -> u16 {
    let listener = TcpListener::bind((TEST_HOST, 0)).await.expect("escuchar");
    let port = listener.local_addr().expect("puerto").port();
    tokio::spawn(async move {
        while let Ok((client, _)) = listener.accept().await {
            let server = TcpStream::connect((TEST_HOST, TEST_PORT)).await.expect("servidor de pruebas");
            for s in [&client, &server] {
                s.set_nodelay(true).expect("nodelay");
            }
            let ((cr, cw), (sr, sw)) = (client.into_split(), server.into_split());
            for (mut from, mut to) in [(cr, sw), (sr, cw)] {
                let (tx, mut rx) = mpsc::unbounded_channel::<(tokio::time::Instant, Vec<u8>)>();
                tokio::spawn(async move {
                    let mut buf = vec![0u8; 64 * 1024];
                    while let Ok(n @ 1..) = from.read(&mut buf).await {
                        if tx.send((tokio::time::Instant::now() + delay, buf[..n].to_vec())).is_err() {
                            break;
                        }
                    }
                });
                tokio::spawn(async move {
                    while let Some((at, d)) = rx.recv().await {
                        tokio::time::sleep_until(at).await;
                        if to.write_all(&d).await.is_err() {
                            break;
                        }
                    }
                });
            }
        }
    });
    port
}
