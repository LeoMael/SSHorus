//! Pasar por un servidor intermedio: un canal `direct-tcpip` suyo hace de «cable» para la conexión SSH
//! con el siguiente.
//!
//! Cada intermedio es una conexión propia de la que pasa por él (no se reutilizan sesiones abiertas): la
//! tarea que mueve los datos es su dueña y, cuando la conexión de dentro termina, la cierra. Si cae el
//! intermedio, la de dentro ve el fin de los datos y se da por caída, con el motivo anotado.
//!
//! Lo recibido va por una cola sin tope de mensajes a propósito: el bucle de russh del intermedio no puede
//! quedarse parado entregando datos mientras la conexión de dentro espera a que ese mismo bucle le deje
//! escribir (se bloquearían los dos). La cola la acotan las ventanas SSH de la conexión de dentro y, por
//! si el intermedio no se porta bien, `MAX_QUEUED`.

use std::io;
use std::pin::Pin;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::task::{ready, Context, Poll};
use std::time::Duration;

use bytes::Bytes;
use russh::client::{Handle, Msg};
use russh::{Channel, ChannelMsg, ChannelOpenFailure, ChannelReadHalf, ChannelWriteHalf};
use tokio::io::{AsyncRead, AsyncWrite, AsyncWriteExt, ReadBuf};
use tokio::sync::mpsc;
use tokio_util::sync::{CancellationToken, DropGuard, PollSender};

use super::TCP_TIMEOUT;
use crate::error::{AppError, AppResult};
use crate::ssh::handler::{ClientHandler, SharedState};

/// Lo más que se guarda sin leer antes de cortar (muy por encima de las ventanas SSH normales).
const MAX_QUEUED: usize = 64 * 1024 * 1024;
/// Tamaño de los trozos que se escriben y cuántos caben en cola.
const CHUNK: usize = 32 * 1024;
const OUT_QUEUE: usize = 16;
/// Al terminar la conexión de dentro: plazo para que salga lo pendiente (su despedida).
const DRAIN: Duration = Duration::from_secs(3);

/// Corta el paso al soltarse (intento fallido, plazo vencido o futuro cancelado). Hace falta porque, a mitad
/// de la negociación, la tarea de russh de la conexión de dentro no nota que nadie la espera: se quedaría con
/// el cable y el intermedio autenticado seguiría vivo. Con la conexión hecha, se desarma.
pub(super) type Breaker = DropGuard;

/// Una conexión ya autenticada con un intermedio.
pub(super) struct Transit {
    pub name: String,
    pub handle: Handle<ClientHandler>,
    pub shared: Arc<Mutex<SharedState>>,
}

impl Transit {
    /// Abre el camino hasta `host:port` (el nombre lo resuelve el intermedio). `inner` es el estado de la
    /// conexión que va a ir por dentro: si cae el intermedio, ahí queda el motivo.
    pub async fn open(self, host: &str, port: u16, inner: Arc<Mutex<SharedState>>) -> AppResult<(TransitStream, Breaker)> {
        let open = self
            .handle
            .channel_open_direct_tcpip(host, u32::from(port), "127.0.0.1", 0);
        let channel = match tokio::time::timeout(TCP_TIMEOUT, open).await {
            Ok(Ok(c)) => c,
            Ok(Err(e)) => {
                let err = self.open_error(host, port, &e);
                self.close().await;
                return Err(err);
            }
            Err(_) => {
                let err = AppError::Network(format!(
                    "«{}» no consiguió conectar con {host}:{port} a tiempo (puede estar apagado o un cortafuegos bloquea el puerto)",
                    self.name
                ));
                self.close().await;
                return Err(err);
            }
        };
        Ok(self.into_stream(channel, inner))
    }

    fn open_error(&self, host: &str, port: u16, e: &russh::Error) -> AppError {
        log::info!("«{}» no abrió el paso a {host}:{port}: {e}", self.name);
        let name = &self.name;
        AppError::Network(match e {
            russh::Error::ChannelOpenFailure(ChannelOpenFailure::AdministrativelyProhibited) => format!(
                "«{name}» no permite pasar por él hasta {host}:{port} (AllowTcpForwarding o PermitOpen en su configuración de SSH)"
            ),
            russh::Error::ChannelOpenFailure(_) => format!(
                "«{name}» no pudo conectar con {host}:{port} (¿existe ese nombre visto desde él, está encendido y el puerto es correcto?)"
            ),
            _ => format!("«{name}» cerró la conexión al pedirle paso hasta {host}:{port}"),
        })
    }

    fn into_stream(self, channel: Channel<Msg>, inner: Arc<Mutex<SharedState>>) -> (TransitStream, Breaker) {
        let cut = CancellationToken::new();
        let breaker = cut.clone().drop_guard();
        let (in_tx, in_rx) = mpsc::unbounded_channel();
        let (out_tx, out_rx) = mpsc::channel(OUT_QUEUE);
        let queued = Arc::new(AtomicUsize::new(0));
        let stream = TransitStream {
            rx: in_rx,
            current: Bytes::new(),
            queued: queued.clone(),
            tx: PollSender::new(out_tx),
        };
        tokio::spawn(async move {
            let (read, write) = channel.split();
            // `in_tx` sigue viva hasta anotar el motivo: la conexión de dentro no ve el corte antes.
            let hop_ended = tokio::select! {
                r = receive(read, &in_tx, &queued) => Some(r),
                () = send(write, out_rx) => None,
                () = cut.cancelled() => None,
                () = async { in_tx.closed().await; tokio::time::sleep(DRAIN).await } => None,
            };
            if let Some(end) = hop_ended {
                self.note_fall(&inner, end);
            }
            drop(in_tx);
            self.close().await;
        });
        (stream, breaker)
    }

    /// Se cortó por el lado del intermedio: si fue él quien cayó (y no solo el destino), se dice.
    fn note_fall(&self, inner: &Mutex<SharedState>, end: End) {
        let reason = match end {
            End::Overflow => "mandó más datos de los que se pueden guardar".to_string(),
            End::Closed if !self.handle.is_closed() => return,
            End::Closed => self
                .shared
                .lock()
                .ok()
                .and_then(|s| s.disconnect_reason.clone())
                .unwrap_or_else(|| "se perdió la conexión con él".to_string()),
        };
        if let Ok(mut s) = inner.lock() {
            s.disconnect_reason
                .get_or_insert(format!("Se cayó el servidor intermedio «{}»: {reason}", self.name));
        }
    }

    /// Cierra la conexión con el intermedio (sin esperar más de 2 s).
    async fn close(&self) {
        let bye = self.handle.disconnect(russh::Disconnect::ByApplication, "Desconectado", "es");
        let _ = tokio::time::timeout(Duration::from_secs(2), bye).await;
    }
}

enum End {
    Closed,
    Overflow,
}

async fn receive(mut read: ChannelReadHalf, queue: &mpsc::UnboundedSender<Bytes>, queued: &AtomicUsize) -> End {
    loop {
        match read.wait().await {
            Some(ChannelMsg::Data { data }) => {
                let n = data.len();
                if queued.fetch_add(n, Ordering::Relaxed) + n > MAX_QUEUED {
                    return End::Overflow;
                }
                // Si ya nadie lee, se descarta: termina cuando salga lo pendiente.
                let _ = queue.send(data);
            }
            None | Some(ChannelMsg::Eof | ChannelMsg::Close) => return End::Closed,
            Some(_) => {}
        }
    }
}

async fn send(write: ChannelWriteHalf<Msg>, mut queue: mpsc::Receiver<Vec<u8>>) {
    let mut out = write.make_writer();
    while let Some(chunk) = queue.recv().await {
        if let Err(e) = out.write_all(&chunk).await {
            log::debug!("canal del intermedio: {e}");
            return;
        }
    }
}

/// El «cable» que usa russh para la conexión de dentro.
pub(super) struct TransitStream {
    rx: mpsc::UnboundedReceiver<Bytes>,
    current: Bytes,
    queued: Arc<AtomicUsize>,
    tx: PollSender<Vec<u8>>,
}

impl AsyncRead for TransitStream {
    fn poll_read(mut self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &mut ReadBuf<'_>) -> Poll<io::Result<()>> {
        while self.current.is_empty() {
            match ready!(self.rx.poll_recv(cx)) {
                Some(b) => {
                    self.queued.fetch_sub(b.len(), Ordering::Relaxed);
                    self.current = b;
                }
                None => return Poll::Ready(Ok(())),
            }
        }
        let n = self.current.len().min(buf.remaining());
        buf.put_slice(&self.current.split_to(n));
        Poll::Ready(Ok(()))
    }
}

fn closed() -> io::Error {
    io::Error::new(io::ErrorKind::BrokenPipe, "se cerró el paso por el servidor intermedio")
}

impl AsyncWrite for TransitStream {
    fn poll_write(mut self: Pin<&mut Self>, cx: &mut Context<'_>, buf: &[u8]) -> Poll<io::Result<usize>> {
        if buf.is_empty() {
            return Poll::Ready(Ok(0));
        }
        ready!(self.tx.poll_reserve(cx)).map_err(|_| closed())?;
        let n = buf.len().min(CHUNK);
        self.tx.send_item(buf[..n].to_vec()).map_err(|_| closed())?;
        Poll::Ready(Ok(n))
    }

    fn poll_flush(self: Pin<&mut Self>, _cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Poll::Ready(Ok(()))
    }

    fn poll_shutdown(mut self: Pin<&mut Self>, _cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        self.tx.close();
        Poll::Ready(Ok(()))
    }
}
