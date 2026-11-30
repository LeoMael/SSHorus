# SSHorus — Arquitectura

Cliente SSH/SFTP de escritorio. Te conectas a tus servidores y desde una sola ventana tienes:
explorador de archivos, editor, terminales (persistentes con tmux), transferencias masivas,
biblioteca de comandos, contenedores (Podman/Docker), monitor en vivo, túneles, administración del
servidor (usuarios, grupos, puertos, sitios web), GitHub y, si quieres, un PIN que cifra tus
contraseñas guardadas y bloquea la app.

**Tecnología:** Tauri 2 + Rust (motor, `src-tauri/`) · React 19 + TypeScript + zustand (interfaz, `src/`).

**Estado que describe este documento:** el código de **1.0.0-beta.2** y los cambios en `main` al **24/11/2026** (antes TerView). Algunas
secciones históricas todavía mencionan la 0.5.0; el estado al día, los pendientes y las ideas futuras están en
[PENDIENTES.md](PENDIENTES.md), el [diagrama interactivo](diagrama-arquitectura.html) y el [CHANGELOG](../CHANGELOG.md).

---

## Diagramas

Las imágenes están en `docs/arquitectura/`: PNG para ver y SVG para editar. Todos usan el mismo
lenguaje visual: zonas con borde discontinuo (Tu PC, Internet, Tus servidores, GitHub) y un color por papel.

| Color | Significa |
|-------|-----------|
| Azul | Interfaz (React) |
| Naranja | Motor (Rust) |
| Verde | Tus servidores y la conexión SSH |
| Rosa | GitHub y HTTPS |
| Amarillo | Datos guardados en disco |
| Morado | Mensajes IPC entre interfaz y motor; con borde discontinuo, datos que solo viven en memoria |
| Rojo | Root, peligro o cancelar |

| # | Diagrama | Qué explica |
|---|----------|-------------|
| 0 | [Mapa general](arquitectura/00-mapa-general.png) | Dónde está cada pieza, cómo se comunican y dónde se guarda cada dato |
| 1 | [Vista general](arquitectura/01-vista-general.png) | Las funciones de la interfaz y la pieza del motor que hace el trabajo |
| 2 | [Conexión y canales](arquitectura/02-conexion-y-canales.png) | Una conexión SSH con todos sus canales en paralelo |
| 3 | [Subida masiva](arquitectura/03-subida-masiva.png) | Cómo se sube una carpeta con miles de archivos |
| 4 | [La ventana](arquitectura/04-ventana.png) | Cómo se ve la ventana y qué se puede ajustar |
| 5 | [Estructura del código](arquitectura/05-estructura-codigo.png) | Carpetas reales del código y cómo se conectan |
| 6 | [Flujo de conexión](arquitectura/06-flujo-conexion.png) | Qué pasa, paso a paso, al conectarte |
| 7 | [Biblioteca de comandos](arquitectura/07-biblioteca-comandos.png) | Panel de Comandos (Podman, análisis, mis comandos) |
| 8 | [Servidor MCP](arquitectura/08-servidor-mcp.png) | Asistentes de IA con permisos, aprobación y registro (v0.5.0, sección 16) |
| 9 | [Ejecutar y elevar](arquitectura/09-ejecutar-y-elevar.png) | Comandos aparte por canal exec, sudo y cancelación real |
| 10 | [Administración](arquitectura/10-administracion.png) | Usuarios, grupos, puertos, sitios web, Plan e historial |
| 11 | [Túneles](arquitectura/11-tuneles.png) | Local, remoto y SOCKS, y su relación con Puertos y Contenedores |
| 12 | [Arrastre al sistema](arquitectura/12-arrastre-al-sistema.png) | Arrastrar del servidor al escritorio en Linux, Windows y macOS |
| 13 | [Publicación y actualizaciones](arquitectura/13-publicacion-y-actualizaciones.png) | GitHub Actions, instaladores, firma y actualización automática |
| 14 | [GitHub](arquitectura/14-github.png) | Token, llaves, despliegues, Actions y Gist cifrado |
| 15 | [Bóveda y bloqueo](arquitectura/15-boveda-y-bloqueo.png) | PIN, cómo se saca la llave, estados y qué protege |
| 16 | [Terminales con tmux](arquitectura/16-terminales-tmux.png) | Terminales que siguen vivas aunque se corte la red |
| 17 | [Escáner de vulnerabilidades](arquitectura/17-vulnerabilidades.png) | **Hecho en v0.5.0** (ver sección 16b): OSV.dev, herramientas de la distro, Trivy e IA opcional |
| 18 | [Diagrama interactivo](diagrama-arquitectura.html) (ábrelo en el navegador; [captura](arquitectura/18-diagrama-interactivo.png)) | Todo de un vistazo y 8 recorridos animados paso a paso: conectar, tmux, subir una carpeta, la IA con sudo, escáner, auditoría, túnel y actualización |

Lo que falta y el plan detallado: **[PENDIENTES.md](PENDIENTES.md)**.
Todos los comandos de la biblioteca: **[comandos/CATALOGO.md](comandos/CATALOGO.md)**.

---

## 0. Mapa general: dónde está cada cosa (diagrama 0)

![Mapa general](arquitectura/00-mapa-general.png)

La app tiene dos mitades dentro del mismo programa:

- **Interfaz** (React, dibujada por el motor web del sistema: WebKitGTK en Linux, WebView2 en
  Windows, WKWebView en macOS). Pinta pantallas y le pide cosas al motor. **No abre conexiones ni
  archivos**: la CSP de la ventana no le deja salir a internet.
- **Motor** (Rust). Es el único que habla con la red y con el disco: SSH, SFTP, túneles, GitHub,
  llavero y archivos de configuración.

### Dónde se guarda cada dato

`<config>` es la carpeta de configuración del sistema: `~/.config` en Linux,
`%APPDATA%` (`C:\Users\<tú>\AppData\Roaming`) en Windows y `~/Library/Application Support` en macOS.

| Almacén | Qué guarda | Formato | Dónde | ¿Cifrado? | Quién lo lee y escribe |
|---------|------------|---------|-------|-----------|------------------------|
| **Llavero del sistema** | Servicio `sshorus`. **Con bóveda:** solo la llave del equipo (usuario `vault-device-key`, 32 bytes al azar). **Sin bóveda:** además la contraseña o frase de cada servidor (usuario = id del servidor), su contraseña de sudo guardada (usuario `<id>:sudo`), el token de GitHub (usuario `github-token`), el de los asistentes de IA (usuario `mcp-token`) y el de la IA que explica informes (usuario `ai-token`). | Entradas del llavero | Linux: Secret Service (GNOME Keyring / KWallet) · Windows: Administrador de credenciales · macOS: Llavero | Sí, lo cifra el sistema | Motor: `storage/secrets.rs` (crate `keyring`), `storage/vault.rs` |
| **Bóveda `vault.json`** (opcional) | Con PIN activo: contraseñas y frases de los servidores, sus contraseñas de sudo guardadas y los tokens de GitHub (`github-token`), del servidor MCP (`mcp-token`) y de la IA que explica informes (`ai-token`). | Sobre JSON `sshorus-vault`: parámetros de Argon2id, sal, tipo de PIN (`kind`), nonce y texto cifrado (base64) | `<config>/sshorus/vault.json` | Sí: AES-256-GCM; llave = Argon2id(PIN, llave del equipo) | Motor: `storage/vault.rs`, `storage/cipher.rs`, `storage/lock.rs` |
| **`vault-attempts.json`** | Fallos de PIN y hora del próximo intento permitido (5 libres; luego 30 s, el doble cada vez, hasta 15 min). | JSON | `<config>/sshorus/vault-attempts.json` | No (no lleva secretos) | Motor: `storage/vault.rs` |
| **`profiles.json`** | Servidores y proyectos (host, usuario, puerto, tipo de autenticación, ruta de la llave, marcadores). Nunca contraseñas. | JSON | `<config>/sshorus/profiles.json` | No (archivo 0600, carpeta 0700 en Unix) | Motor: `storage/` (`ProfileStore`) |
| **`settings.json`** | Ajustes: tema, fuentes, transferencias simultáneas, política de conflictos, señal de vida, reconexión, tamaños de paneles (`layout`), sincronizar `~/.ssh/config`. | JSON | `<config>/sshorus/settings.json` | No | Motor: `storage/` (`SettingsStore`) |
| **`mcp.json`** | Servidor MCP: encendido, puerto, tiempo para responder, acceso por servidor, reglas «Permitir siempre» y «Aceptar automáticamente» guardado («siempre»; lo temporal solo vive en memoria). Nunca el token. | JSON | `<config>/sshorus/mcp.json` | No | Motor: `mcp/config.rs` (el puente `sshorus-mcp` lee de aquí el puerto) |
| **`mcp-audit.jsonl`** | Registro de lo que hace el asistente: herramienta, servidor, comando o ruta, resultado y quién lo aprobó. Rota a `mcp-audit.1.jsonl` al pasar de 1 MiB. | JSON por línea | `<config>/sshorus/mcp-audit.jsonl` | No (sin contraseñas ni contenidos) | Motor: `mcp/audit.rs` |
| **`commands.json`** | "Mis comandos" (biblioteca propia). | JSON | `<config>/sshorus/commands.json` | No | Motor: `snippets/store.rs` |
| **`tunnels.json`** | Túneles guardados por servidor (tipo, puertos, destino, `autoStart`). | JSON | `<config>/sshorus/tunnels.json` | No | Motor: `tunnels/store.rs` |
| **`github.json`** | Recetas de despliegue y el id del Gist de sincronización. Nunca el token. | JSON | `<config>/sshorus/github.json` | No | Motor: `github/config.rs` |
| **`ssh-aliases.json`** | Alias elegidos a mano para los `Host` que SSHorus escribe en `~/.ssh/config`. | JSON | `<config>/sshorus/ssh-aliases.json` | No | Motor: `storage/ssh_config.rs` |
| **Estado de la ventana** | Tamaño, posición y si estaba maximizada (solo la ventana principal). | JSON | Linux `~/.config/com.sshorus.app/.window-state.json` · Windows `%APPDATA%\com.sshorus.app\` · macOS `~/Library/Application Support/com.sshorus.app/` | No | Plugin `tauri-plugin-window-state` |
| **`~/.ssh/known_hosts`** | Huellas de los servidores en los que confías (el mismo archivo que usa `ssh`). | Texto OpenSSH | `~/.ssh/known_hosts` (Windows: `C:\Users\<tú>\.ssh\known_hosts`) | No | Motor: `ssh/known_hosts.rs` (lee, añade o reemplaza; escritura atómica) |
| **`~/.ssh/config`** | Opcional: bloque marcado con tus servidores, para usar `ssh <alias>` en la terminal. La primera vez se guarda `config.bak-sshorus`. También se puede importar desde ahí. | Texto OpenSSH | `~/.ssh/config` | No | Motor: `storage/ssh_config.rs` |
| **Tus llaves SSH** | Llaves privadas para conectar (las de siempre) y públicas (`*.pub`) para GitHub. | OpenSSH | `~/.ssh/` | La frase, si la tiene | Motor: `ssh/connect.rs` (privadas, solo lectura) · `localkeys/pubkeys.rs` (solo `*.pub`) |
| **`localStorage`** | Historial de Administración (`sshorus.admin.history.v1.<perfil>`, 300 entradas), alertas del Monitor (`sshorus.monitor.alerts.<perfil>`), preferencias del Monitor, de Contenedores, de Ejecutar en varios servidores, servidores recientes, búsqueda de actualizaciones, editor en pestaña o ventana, GPU de la terminal, proyectos plegados. | Clave → texto (JSON) | Lo gestiona el motor web. Linux: `~/.local/share/com.sshorus.app/localstorage/` · Windows: `%LOCALAPPDATA%\com.sshorus.app\EBWebView\` | No | Interfaz (con try/catch: si falla, todo funciona igual y solo se pierde la preferencia) |
| **Caché de arrastre** | Copias descargadas para arrastrar al escritorio. Se borran al abrir la app si tienen más de un día. | Archivos | Linux `~/.cache/com.sshorus.app/arrastre/` · Windows `%LOCALAPPDATA%\com.sshorus.app\arrastre\` · macOS `~/Library/Caches/com.sshorus.app/arrastre/` | No | Motor: `dragout/` y `transfer/` |
| **Tus carpetas** | Lo que subes y bajas, y los archivos de exportar o importar comandos. Tú eliges dónde. | Archivos | Donde elijas | No | Motor: `transfer/`, `localfs/` |
| **Memoria del motor** | Sesiones SSH abiertas, terminales, canales SFTP, cola de transferencias, ejecuciones en curso, túneles en marcha y el token de GitHub ya leído. Con la bóveda abierta, también su llave y los secretos descifrados; al bloquear se pisan con ceros (`Zeroizing`) y se olvida el token. El stdin con contraseñas se sobrescribe con ceros al terminar. | Estructuras Rust | RAM | — | Motor (`SessionStore`, `TerminalStore`, `SftpStore`, `TransferManager`, `ExecRegistry`, `TunnelManager`, `Vault`) |
| **Memoria de la interfaz** | Contraseña de sudo por conexión (`useSudo`), privilegios detectados, pestañas abiertas. La contraseña de sudo se olvida al cerrar la pestaña, al perder la conexión o al bloquear SSHorus. | Stores de zustand sin persistencia | RAM | — | Interfaz: `features/privileges/`, `features/lock/` y `stores/` |
| **Sesiones tmux** (en el servidor) | Terminales persistentes `sshorus-<id>` con su historial (50.000 líneas). | Servidor tmux propio `-L sshorus` | Tu servidor | — | Motor: `terminal/tmux.rs` por SSH |
| **Gist secreto** (GitHub) | `sshorus-sync.json`: copia de servidores, proyectos y comandos, sin contraseñas. | JSON cifrado | Tu cuenta de GitHub | Sí: AES-256-GCM con clave derivada por Argon2id de una frase que nunca se guarda | Motor: `github/crypto.rs`, `github/mod.rs` |
| **`audit/<idServidor>.json`** | Historial de «Auditar servidor»: las 30 últimas auditorías (notas, comprobaciones, arreglos y la explicación de IA si la hubo). | JSON | `<config>/sshorus/audit/` | No (0600) | Motor: `audit/store.rs` |
| **`vulnscan/<idServidor>.json`** *(v0.5.0)* | Historial del escáner de vulnerabilidades: los últimos 20 análisis del servidor (inventario resumido, hallazgos, fuentes y la explicación de IA si la hubo). | JSON | `<config>/sshorus/vulnscan/` | No (0600) | Motor: `vulnscan/store.rs` |
| **Caché de OSV** *(v0.5.0)* | Detalle de cada aviso de OSV por id y fecha de modificación; se puede borrar sin perder nada. | Un JSON por aviso | Linux `~/.cache/com.sshorus.app/osv/` (caché del sistema en Windows y macOS) | No | Motor: `vulnscan/cache.rs` |
| **Token de IA** *(v0.5.0)* | Token del endpoint de IA compatible con OpenAI, id `ai-token`. URL base y modelo van en `settings.json`, nunca el token. | Secreto | Bóveda (`vault.json`) si hay PIN; si no, llavero del sistema | Sí | Motor: `ai/mod.rs` con `storage/secrets.rs` (`get_secret`/`set_secret`); `enable_vault` lo mueve a la bóveda |
| **Releases** (GitHub) | Instaladores, sus firmas `.sig` y `latest.json`. | Archivos | `github.com/LeoMael/SSHorus/releases` | Firmados (minisign), no cifrados | GitHub Actions los sube; el actualizador de la app los lee |

### Qué significa cada flecha del mapa

| Flecha | Protocolo | Canal o mecanismo | Módulo |
|--------|-----------|-------------------|--------|
| Interfaz ↔ Motor (**IPC**) | Mensajes internos de Tauri, dentro del mismo proceso | `invoke()` para comandos y respuestas; `Channel` para los bytes de la terminal; `emit()` para eventos globales (progreso de transferencias, `tunnel://status`, `vault://state` a todas las ventanas, reconexión, fin de terminal) | `src/api/*` ↔ comandos registrados en `src-tauri/src/lib.rs` |
| Motor ↔ Servidor (**SSH :22**) | SSH 2 (russh), cifrado, una conexión por pestaña | Canales: `session` + PTY (terminal), subsistema `sftp` (explorador y transferencias), `exec` (comandos aparte), `direct-tcpip` y `forwarded-tcpip` (túneles) | `ssh/`, `terminal/`, `sftp/`, `transfer/`, `snippets/exec.rs`, `tunnels/` |
| Motor → GitHub (**HTTPS, API**) | HTTPS con reqwest + rustls (sin OpenSSL) | API REST de GitHub; solo hosts de GitHub (`ALLOWED_HOSTS`); token en la cabecera `Authorization`, nunca en registros | `github/http.rs`, `github/api.rs` |
| Motor → GitHub (**¿versión nueva?**) | HTTPS | `releases/latest/download/latest.json`, descarga del instalador y verificación de la firma | `tauri-plugin-updater` (lo usa `src/features/updater/`) |
| Servidor → GitHub (**git clone**) | git por SSH | El servidor clona con su propia llave de despliegue de solo lectura (`GIT_SSH_COMMAND`); SSHorus solo le envía los comandos por `exec` | `src/features/github/shell.ts` |
| Motor → **OSV.dev** *(v0.5.0)* | HTTPS con reqwest + rustls | `POST api.osv.dev/v1/querybatch` (≤ 1000 paquetes por lote) y `GET /v1/vulns/{id}`. Solo ecosistema, nombre y versión de paquetes; nunca IP, nombre del servidor ni usuarios. Sin token ni redirecciones | `vulnscan/osv.rs` |
| Motor → **endpoint de IA** *(v0.5.0, opcional)* | HTTPS (HTTP solo a `localhost`) | `POST <URL base>/chat/completions`, compatible con OpenAI; token en `Authorization`. Solo tras mostrar el texto exacto y confirmar; solo a la URL guardada en Ajustes | `ai/mod.rs` |
| Servidor → repos de su distro *(v0.5.0)* | Lo que use cada herramienta | `dnf advisory`, `debsecan`, `pro`, `zypper` y Trivy bajan sus propios datos desde el servidor, como al actualizar | Scripts de `vulnscan/scripts.rs`, ejecutados por `features/vulnscan/run.ts` |
| Motor ↔ disco | Archivos y llavero del sistema | Escritura atómica (temporal + renombrar); archivo dañado → se aparta como `.bak-<fecha>` | `storage/fsutil.rs`, `storage/secrets/` |
| Interfaz ↔ `localStorage` | API Web Storage del motor web | Lectura y escritura síncronas, siempre con try/catch | `features/*`, `components/*` |

---

## 1. Vista general (diagrama 1)

![Vista general](arquitectura/01-vista-general.png)

Cada función que ves tiene una pieza del motor que hace el trabajo real:

| Interfaz (`src/`) | Motor (`src-tauri/src/`) |
|-------------------|--------------------------|
| Servidores y proyectos, pestañas | `ssh/` (conectar, huellas, reconexión), `storage/` |
| Explorador y editor | `sftp/` |
| Terminal (persistente con tmux) | `terminal/` |
| Transferencias | `transfer/` |
| Comandos, Ejecutar en varios servidores, Contenedores, Monitor, Administración | `snippets/` (canal exec) |
| Túneles | `tunnels/` |
| Arrastrar al escritorio | `dragout/` + `transfer/` |
| GitHub | `github/` (+ exec para lo que toca al servidor) |
| Actualizaciones | plugins `updater` y `process` |
| Ajustes → Seguridad (PIN y bloqueo) | `storage/vault.rs`, `storage/lock.rs` |
| Ajustes → Diagnóstico, exportar comandos | `diagnostics/`, `localfs/` |
| Administración → Vulnerabilidades, Ajustes → IA para explicar informes | `vulnscan/` (+ exec para las fases del servidor), `ai/` |

**Hay dos tipos de mensaje:**

- **Comandos (pregunta y respuesta).** Ejemplo: `invoke("sftp_list_dir", { sessionId, path })` →
  el motor lee la carpeta por SFTP → la interfaz recibe la lista y la pinta.
- **Flujos y eventos (datos continuos).** Los bytes de la terminal llegan por un `Channel`; el
  progreso de las transferencias (cada ~200 ms), el estado de los túneles y los avisos de
  reconexión llegan como eventos globales.

¿Por qué así? Rust es rápido y seguro para red y archivos, y React es cómodo para interfaces. La
ventana usa el motor web del sistema, así que la app es pequeña (no lleva un navegador entero como Electron).

---

## 2. Una conexión, muchos canales (diagrama 2)

![Conexión y canales](arquitectura/02-conexion-y-canales.png)

- Al conectar se abre **una sola conexión SSH** (`SshSession`, `ssh/mod.rs`). Todo lo demás son
  canales dentro de ella (`open_channel` / `open_sftp`).
- **Terminal:** un canal con PTY por terminal (`terminal/shell.rs`). Si el servidor tiene tmux, ese
  canal se engancha a una sesión tmux propia y la terminal sobrevive a los cortes (sección 15).
- **SFTP del explorador:** uno por sesión, se abre al primer uso (`sftp/mod.rs`). Si muere, se abre
  otro y la operación se reintenta una vez.
- **SFTP de transferencias:** reserva de hasta 10 canales por servidor (`transfer/pool.rs`), de 1 a 8
  archivos a la vez (ajuste `transferConcurrency`, 4 por defecto).
- **exec (sin terminal):** un canal por comando (`snippets/exec/`), con salida capturada (2 MB por
  flujo como máximo), tiempo límite y cancelación. Ver el diagrama 9.
- **Túneles:** un canal por cada conexión que pasa por el túnel: `direct-tcpip` (local y SOCKS) o
  `forwarded-tcpip` (remoto, llega por `ssh/handler.rs` → `tunnels/remote.rs`).

Ventaja: te autenticas una vez, y navegar, subir archivos, medir el servidor y usar la terminal no se bloquean entre sí.

---

## 3. Subir una carpeta completa (diagrama 3)

![Subida masiva](arquitectura/03-subida-masiva.png)

- `transfer/paths.rs` recorre la carpeta local; se crean las carpetas remotas (varias a la vez) y
  cada archivo entra en la cola de su servidor (`transfer/engine.rs`).
- Cada servidor tiene su cola y trabaja con hasta `transferConcurrency` archivos a la vez, así que dos
  servidores avanzan en paralelo. Los enlaces simbólicos se recrean (nunca se siguen).
- `transfer/copy.rs` copia con peticiones encadenadas: bloques de 255 KB y unos 4 MB en vuelo, sin
  esperar cada respuesta. Al final se copian fecha y permisos.
- Si el archivo ya existe se aplica la política `transferConflict` (`transfer/policy.rs`): sobrescribir,
  omitir, solo si es más nuevo o preguntar (con "mantener ambos" y "aplicar a todos").
- Un error se reintenta hasta 3 veces. Si se corta la conexión, los trabajos esperan la reconexión
  hasta 5 minutos sin gastar reintentos y siguen desde el último byte confirmado.
- Cada 200 ms el motor envía solo los trabajos que cambiaron. Bajar funciona igual, al revés.

---

## 4. Cómo se ve la ventana (diagrama 4)

![Ventana de SSHorus](arquitectura/04-ventana.png)

- **Barra lateral:** proyectos y servidores, conexión rápida `usuario@host:puerto`, buscar,
  "Ejecutar en varios servidores" y GitHub. Doble clic en un servidor va a su pestaña abierta.
- **Pestañas de conexión:** una por servidor, con su estado y una insignia de privilegios
  (`root`, `sudo`/`doas` o `sudo?`), detectada en segundo plano al conectar.
- **Vistas fijas** dentro de cada conexión: Archivos, Comandos, Contenedores, Monitor, Túneles y
  Administración. Cada una se monta la primera vez que se abre y luego se conserva.
- **Editores:** cada archivo abierto es una pestaña más en la misma fila. Ctrl+Shift+M divide el
  área en vista fija | editores.
- **Editor en otra ventana:** suelta la pestaña fuera de la ventana o usa "Abrir en ventana aparte".
  Las ventanas se hablan por eventos (`components/Editor/editorWindowBus.ts`); "Volver" o cerrar la ventana la
  devuelve como pestaña. Al cerrar la ventana principal se cierra toda la app.
- **Abajo:** terminales (varias por conexión; con ∞ si son persistentes con tmux) y el panel de
  transferencias. Con PIN activo, una pantalla de bloqueo tapa todas las ventanas.
- La ventana principal se abre en 1280×800 (mínimo 900×600), recuerda tamaño y posición, y los
  paneles guardan su tamaño en `settings.json` (`layout`).

---

## 5. Estructura del código (diagrama 5)

![Estructura del código](arquitectura/05-estructura-codigo.png)

**Interfaz (`src/`):**

| Carpeta | Qué tiene |
|---------|-----------|
| `components/` | La interfaz React de cada dominio (`Sidebar`, `Tabs`, `Session`, `FileExplorer`, `Editor`, `Compare` («Comparar archivos», una pestaña más de archivo), `Terminal`, `TransferPanel`, `FolderSync` («Sincronizar carpeta»: diálogo, franja de las activas encima de las transferencias y su entrada del menú del explorador), `Commands`, `MultiRun`, `Containers`, `Databases`, `Monitor`, `Admin`, `Sudo` (el diálogo de la contraseña de sudo, que usan muchos dominios), `Tunnels`, `GitHub`, `Fleet`, `InfraMap`, `PortClose` («Cerrar puerto», que abren Puertos y el mapa), `Jobs`, `McpActivity`, `McpPairing`, `ProjectAudit` («Auditar proyecto»), `ServerHistory` («Historial» de un servidor), `Settings`, `Diagnostics`, `Welcome`, `About`) y controles genéricos en `components/ui/` (`Modal`, `dialogs`, `AdmModal`, `PopupMenu`, `ContextMenu` —el único menú contextual de la app, con submenús, separadores y aspecto «icons» o «plain»—, `Segmented`, `ColorPicker`, `SettingsKit`, `ServerSelect`, `openLink`…) |
| `features/` | Organizado 100 % en subcarpetas por dominio (sin archivos sueltos en raíz): lógica pura, scripts remotos, parseadores, flujos interactivos y subdiálogos propios (`admin`, `audit`, `claudeVps`, `commands`, `compare`, `connect`, `containers`, `databases`, `fileExplorer`, `fleet`, `folderSync`, `github`, `infra`, `jobs`, `localterm`, `lock`, `mcp`, `monitor`, `multirun`, `portClose`, `privileges`, `procManager`, `packages`, `profiles`, `reboot`, `schedule`, `serverConfig`, `serverEditor`, `serverHistory`, `services`, `shortcuts`, `sidebar`, `sshkeys`, `sudoRun`, `tabbar`, `terminal`, `tmux`, `tunnels`, `updater`, `vulnscan`, `whatsNew`), cada una con su `index.ts` (ver abajo) |
| `stores/` | Estado global con zustand: `profiles`, `settings`, `tabs`, `transfers`, `terminalBus`, `toasts`, `ui`, `jobs` (tareas en segundo plano, con lo puro en `jobsState`), `sessionState` (archivos sin guardar y carpeta de cada sesión), `settingsNav` (abrir Ajustes en una sección), `appTheme` (apariencia efectiva) y `shortcutKeys` (acciones y combinaciones de los atajos, puras) |
| `api/` | La única puerta al motor (ningún componente ni feature llama a `invoke()` directamente): un archivo por módulo (`ssh.ts`, `sftp.ts`, `snippets.ts`, `audit.ts`, `vulnscan.ts`…), `core.ts` (llamada y errores) y `types.ts` (espejo exacto de `types.rs`) |
| `windows/` | La ventana de editor aparte (sus eventos con la principal, en `components/Editor/editorWindowBus.ts`) |
| `styles/` | El tema (BASE): `theme.css` (variables de color y tamaños), `palettes.css` (apariencias), `controls.css` (reinicio, botones, formularios), `overlays.css` (modal, avisos, menú contextual) y `utilities.css` (etiquetas, progreso, spinner, logo). `main.tsx` los importa **en ese orden** (los posteriores pisan a los anteriores). `themes.ts` tiene la lista de apariencias |
| `lib/` | Utilidades puras: rutas, formato, plataforma, portapapeles, carga diferida, contraseñas aleatorias (`password.ts`), orden de la barra de pestañas (`tabOrder.ts`), lo puro del Markdown (`markdown.ts`) y `lib/remote/` (lo común a los scripts remotos) |

### Dónde va cada archivo (criterio de carpetas)

Una sola regla para decidir dónde poner un archivo nuevo de la interfaz:

| Carpeta | Qué va ahí | Ejemplo |
|---------|-----------|---------|
| `components/<X>/` | La **interfaz React** de un dominio: pantallas, diálogos, hooks de pantalla y su CSS. | `components/Admin/users/UserDialog.tsx` |
| `features/<x>/` | La **lógica sin React** de una función (scripts remotos, parseadores, reglas, cálculos) y los **stores propios** de esa función. Lleva pruebas. | `features/commands/catalog.ts`, `features/fileExplorer/explorerLogic.ts`, `features/reboot/store.ts` |
| `components/ui/` | **Controles genéricos** que usa más de un dominio, sin lógica de ninguno. Solo importa de `stores/`, `lib/` y `api/` (si importara una feature, se cerraría un ciclo: casi todas usan `components/ui`). | `ui/AdmModal.tsx`, `ui/PopupMenu.tsx`, `ui/ContextMenu.tsx`, `ui/ServerSelect.tsx`, `ui/openLink.ts` |
| `stores/` | **Estado de toda la app** (lo que comparten varios dominios). Solo guarda estado: no conecta, no abre diálogos ni importa de `features/` ni de `components/`. Si una función necesita enterarse de un cambio, se suscribe (p. ej. `onServerSaved` de `stores/profiles`). | `stores/tabs.ts`, `stores/sessionState.ts` |
| `lib/` | **Utilidades puras sin dominio**. En `lib/remote/`: citas de shell (`shQuote`, `shJoin`, `shQuoteMinimal`), salida por secciones `@@` (`splitSections`), lectura de `/etc/os-release` (`parseOsRelease`), familia de la distro (`distroFamily`: una sola tabla para elegir comandos según la distro) e «ip:puerto» (`parseAddr`). | `lib/paths.ts`, `lib/remote/shell.ts`, `lib/password.ts` |

- **Ejecutar con elevación** (`runScript`, `readElevated`, `ElevationError`, `succeeded`, `failureText`) vive en
  `features/privileges/run.ts`: lo usan Administración, Contenedores, Auditoría, el escáner y el resto. La **contraseña
  de sudo fuera de un panel** (asistente de IA, «Ejecutar en varios servidores», comandos con sudo) se pide con
  `sudoPasswordForCommand` (`features/privileges/sudoAsk.ts`, una cola de diálogos); el diálogo (`SudoDialog`) y quien
  enseña la cola (`SudoAskHost`, montado en `App`) están en `components/Sudo/`.
- **`index.ts` en cada carpeta de `features/`**: exporta su API pública, la lógica (stores, funciones, tipos). Desde
  otra carpeta se importa del index (`../../features/fleet`), con tres excepciones que se importan de su archivo:
  (1) los componentes React con CSS propio (traerían su CSS a quien solo quiere una función; el index no los
  exporta), (2) lo que se carga con `import()` para que no entre en el arranque, y (3) cuando el index arrastraría
  código que esa pantalla no usa (p. ej. la barra lateral solo quiere `useInfraNav` de `features/infra/store`, no el
  mapa entero): así cada pantalla que se carga aparte sigue cargándose aparte. Dentro de la propia carpeta, siempre
  del archivo (`./store`), nunca del index.
- **Tareas en segundo plano** (lo que tarda y sigue aunque se cierre su diálogo): cada función describe su tarea con
  `startJob({ kind, sessionId, title, steps, run(ctx) })` (o `trackJob` si avanza por fuera, como un reinicio) en su
  propio `features/<x>/…Job.ts`; dentro de `run` usa `ctx.output`, `ctx.phase`, `ctx.step`, `ctx.onCancel` y
  `runKillable`/`runElevated` (`features/jobs/remote.ts`) para que «Cancelar» mate el proceso en el servidor con el
  mismo usuario. Lo puro (lista, historial, texto de estado, salida) está en `stores/jobsState.ts` y `features/jobs/output.ts`;
  el store, en `stores/jobs.ts` (no sabe de ninguna función concreta); la interfaz, en `components/Jobs/` (montada
  una vez en `App`). Un resultado propio se enseña con el `view` de la tarea (p. ej. `Admin/vulns/VulnFixJobView.tsx`).
- **Bases de datos** (solo lectura): la lógica está en `features/databases/` (`discover.ts` qué hay, reutilizando los
  puertos de Administración, el catálogo de Túneles y `containers/readAll.ts`; `auth.ts` en qué orden se entra;
  `scripts.ts` el script de `psql`/`mysql`/`sqlite3`/`pg_dump`, en el servidor o con `exec` dentro del contenedor y
  como su dueño; `queries.ts` el SQL; `records.ts` y `parse.ts` la salida «por registros»; `diagram.ts` el dibujo;
  `remote.ts` la ejecución y `mcp.ts` la herramienta `get_db_schema`), la interfaz en `components/Databases/` y las
  credenciales en `storage/db_secret.rs` (un secreto `<id>:db` por servidor, que se borra y se copia con él). La
  contraseña va por stdin y entra al cliente por `PGPASSWORD`/`MYSQL_PWD`.
- Si un archivo solo lo usa un dominio, va en la carpeta de ese dominio aunque parezca genérico. Cuando lo use un
  segundo dominio, se mueve a `components/ui/` o a `lib/`.
- **CSS**: un archivo por tema (< 300 líneas, máx. ~400) junto al componente que lo usa e importado desde él. Si un CSS
  se parte, sus partes se importan **juntas y en el mismo orden** desde cada sitio que importaba el original (p. ej.
  las 6 de `Admin/` desde `AdminPanel.tsx` y desde `InfraMap/MapScope.tsx`): así la cascada no cambia.
- Una parte grande de un dominio va en una subcarpeta suya. Ejemplo: el **cortafuegos del mapa** (leer firewalld,
  ufw, nftables e iptables; explicar cada regla en una frase; cruzarlo con los puertos en escucha; y cambiarlo sin
  quedarse fuera, con cambios «a prueba» que el servidor deshace solo) vive en `features/infra/firewall/` porque
  solo lo usa el mapa; su interfaz, en `components/InfraMap/Firewall*.tsx`. Si otro dominio lo necesita (p. ej.
  Administración), se sube a `features/firewall/`. **Pendiente:** «Cerrar puerto» ya usa su parte de bloquear un
  puerto (`block.ts`), así que la próxima vez que se toque conviene subirlo a `features/firewall/`.
- **«Cerrar puerto»** (`features/portClose/`): `opener.ts` decide quién abre el puerto (SSH, contenedor de Docker o
  Podman con o sin root, app de pm2 —`pm2.ts`, nunca `kill`—, servicio de systemd del sistema o de un usuario,
  programa suelto o «no se ve»);
  `options.ts` qué formas de cerrarlo funcionan de verdad y la explicación en una o dos frases (Docker y Podman con
  root se saltan el cortafuegos); `commands.ts` los comandos (como el dueño del servicio o del contenedor);
  `job.ts` lee el cortafuegos y los contenedores de todos los dueños y lo aplica: el cortafuegos con su tarea a
  prueba (`startFirewallChange`), lo demás con `startJob` + `runElevated` y `ownerWrap`. Nunca ofrece cerrar el
  puerto de SSH. La interfaz (`components/PortClose/`) la abren Administración → Puertos y el nodo de un puerto del
  mapa.
- **Gestores de procesos** (`features/procManager/`): quién lanzó cada programa que escucha (`launcher.ts`: pm2,
  screen, tmux o nohup; lo lee el script de Puertos por cada PID) y las apps de pm2 de cada usuario (`pm2Script.ts`,
  `pm2Parse.ts`, `pm2Read.ts`): se leen como su dueño, `pm2 jlist` solo si su daemon ya está en marcha y pasado por
  `node` en el servidor para que el entorno de las apps (contraseñas) no salga. Lo usan Puertos, el mapa, «Cerrar
  puerto» y Servicios → «Apps de pm2» (`features/services/pm2.ts`, `components/Admin/services/Pm2*.tsx`).
- **Historial por servidor** (`features/serverHistory/`): la línea de tiempo no copia datos, **lee cada registro en su
  sitio** y los junta (`timeline.ts`): Administración (`features/admin/history.ts`, `localStorage`), el registro del
  asistente (`mcp-audit.jsonl`, comando `mcp_activity_for_server`), auditorías y escáner (sus historiales del motor) y
  lo que no se guardaba en ningún sitio, que va al módulo del motor `server_history/` (un `<id>.jsonl` por servidor
  con rotación): la Biblioteca (`components/Commands/useRun.ts` y `actions.ts`), «Ejecutar en varios servidores»
  (`features/multirun/history.ts`), las tareas terminadas (`onJobFinished`, salvo las que ya escriben en
  Administración o dejan un informe) y, si el usuario lo activa (`prefs.ts`), lo escrito en la terminal
  (`components/Terminal/termRecorder.ts`: lee la línea de la pantalla desde donde acababa el aviso de la shell cuando
  se empezó a escribir, al pasar la shell de línea; `terminalLine.ts` descarta los avisos de contraseña). El motor
  tapa secretos antes de escribir (`server_history/redact.rs`). Interfaz en `components/ServerHistory/`.
- En el motor, un módulo de varios archivos es una carpeta con su `mod.rs` (p. ej. `localkeys/{mod.rs,pubkeys.rs}`).

**Estas reglas se comprueban solas.** `npm run check` las pasa en local (ESLint, ciclos, líneas y pruebas) y la CI
falla en cada push si se rompe alguna:

| Qué | Dónde | Regla |
|-----|-------|-------|
| Límites entre carpetas | `eslint.config.js` (ESLint) | `lib/` no importa de `features/`, `components/` ni `stores/`; `features/` no importa de `components/` salvo `components/ui`; `api/` no importa de `features/`, `components/` ni `stores/`; `@tauri-apps/api/core` (`invoke`) solo en `api/`. Cuenta también `import()` diferido |
| Ciclos entre carpetas | `npm run check:deps` | Cada `src/<área>/<dominio>` (o `src/<área>` para sus archivos sueltos) es una carpeta; ninguna puede depender de sí misma a través de otras |
| Tope de líneas | `npm run check:lines` | Ningún `.ts`, `.tsx`, `.rs` ni `.css` de producción pasa de 500 líneas (las pruebas no cuentan) |

Lo que ya incumplía una regla cuando se añadió se anotó, con su motivo (`TODO(deuda)`), en
`EXCEPCIONES_LIMITES` de `eslint.config.js`, en `scripts/deps-allowlist.json` y en `scripts/lines-allowlist.json`.
Desde el 26/11/2026 **las tres están vacías**, y solo pueden encoger: no se añade nada (se mueve el código a su sitio).

**Motor (`src-tauri/src/`):** cada módulo es una carpeta con archivos de un solo tema (menos de 400 líneas; un módulo
de varios archivos es una carpeta con su `mod.rs`).

**Criterio de los comandos Tauri (fijo):**

- Todos los `#[tauri::command]` de un módulo están en su **`commands.rs`**. Si son muchos, una carpeta `commands/` con
  un archivo por tema (`storage/commands/{mod.rs,lock.rs,db.rs}`). Un submódulo grande con comandos propios tiene el
  suyo (`storage/ssh_config/commands.rs`, `mcp/pairing/commands.rs`).
- Son **envoltorios finos**: validar la entrada, sacar el estado (`State`, `AppHandle`), llamar a la lógica y convertir
  el error. Lo que emite eventos a la interfaz (progreso, salida en vivo) se arma ahí y se pasa a la lógica como
  función.
- La **lógica** vive en los demás archivos del módulo, sin Tauri, para poder probarla y reutilizarla (el servidor MCP
  usa la misma).
- `lib.rs` registra cada comando con su ruta completa, `modulo::commands::nombre` (sin `pub use commands::*`). El
  nombre de la función es el nombre del comando que llama la interfaz: no se cambia.
- Un módulo de un solo archivo que tiene comandos pasa a carpeta: `localfs/{mod.rs,commands.rs}`,
  `diagnostics/{mod.rs,commands.rs}`.

Módulos:

| Módulo | Qué hace |
|--------|----------|
| `lib.rs`, `main.rs` | Arranque: registra plugins, estado global y todos los comandos |
| `error.rs`, `types/` | Errores traducidos a mensajes claros y tipos compartidos con la interfaz (por temas: `profiles`, `settings`, `session`, `files`, `snippets`; se usan como `crate::types::X`) |
| `platform.rs` | Ajustes de WebKitGTK antes de crear la ventana (problemas con NVIDIA) |
| `pinch.rs` | Plugin propio: el pellizco del touchpad no agranda la app; se reenvía a la interfaz como evento `pinch-zoom` (lo usa el mapa de infraestructura) |
| `ssh/` | Conectar y autenticar (`connect/`; servidores intermedios: `jump.rs`, `legs.rs`, `connect/{chain,transit}.rs`), huellas (`known_hosts.rs`, `known_hosts_match.rs`, `handler.rs`), reconexión (`reconnect.rs`, `reboot_wait.rs`), abrir y cerrar sesiones (`open.rs`, `lifecycle.rs`, `keyring.rs`), «Probar conexión» (`conn_test.rs`) y comandos (`commands.rs`) |
| `terminal/` | Shell con PTY sobre un canal SSH (`shell.rs`, `open.rs`) y sesiones persistentes (`tmux.rs`) |
| `localterm/` | Terminal local (PTY del PC, `pty.rs`, `open.rs`), lanzamiento de asistentes de IA (Claude Code, Codex, agy, OpenCode) con contexto y llevar la cuenta de Claude Code a un servidor (`claude_vps/`: leer y comprobar la sesión o la llave, `creds.rs`; scripts fijos que la reciben, `scripts.rs`) |
| `sftp/` | Explorador y editor: canales (`mod.rs`), listar, crear, renombrar y permisos (`ops.rs`), borrar (`remove.rs`) y guardar de forma atómica (`save.rs`) |
| `transfer/` | Cola y planificador (`engine/`; `engine/direct.rs`: una lista de archivos con destino fijo, para «Sincronizar carpeta»), reserva de canales (`pool.rs`), subida (`copy.rs`) y bajada (`download.rs`) encadenadas, conflictos (`policy.rs`) |
| `foldersync/` | «Sincronizar carpeta» (PC → servidor): qué no se sube (`filter.rs`: fijos, `.sshorusignore` y el diálogo), foto de la carpeta del PC con `walkdir` y diferencias (`snapshot.rs`), agrupar ráfagas de guardados (`debounce.rs`), comparación inicial y seguridad de los borrados (`plan.rs`), leer y borrar en el servidor por el canal del explorador (`remote.rs`), que nada se escriba ni se borre fuera de la carpeta por un enlace simbólico (`confine.rs`, con la ruta real de SFTP), el vigilante de cada una (`runner.rs`: sondeo de ~1 s en `spawn_blocking`, sube con `Engine::upload_files`), las activas sin Tauri (`hub.rs`), las guardadas por servidor en `folder_syncs.json` (`saved.rs`) y comandos (`commands.rs`). Evento `folder-sync://list` con la lista entera; terminan con `session://closed` |
| `snippets/` | «Mis comandos», ejecución aparte por canal exec con cancelación (`exec/`: arranque y marca de PID, registro, lectura del canal y bucle), lo que pide la interfaz (`run.rs`: con registro, stdin que se borra, en vivo y con sudo) y envoltorio sudo (`sudo.rs`) |
| `tunnels/` | Túneles local, remoto y SOCKS (`manager.rs`, `forward.rs`, `watcher.rs`, `socks.rs`, `remote.rs`, `store.rs`) |
| `dragout/` | Arrastre nativo al escritorio (Linux, Windows, macOS); `direct/`: arrastre directo con archivos virtuales (Windows, experimental) |
| `github/` | Token y cuenta (`token.rs`, `account.rs`, `device.rs`), API REST (`api.rs`, `api_gists.rs`, `http.rs`), recetas (`config.rs`), copia cifrada en un gist (`sync.rs`, `crypto.rs`), compartir comandos (`share.rs`, `collections.rs`) y comandos (`commands.rs`) |
| `storage/` | Perfiles y ajustes (`mod.rs`), comandos (`commands/`), llavero (`secrets/`: API, `system_keyring.rs`, `vault_move.rs`), credenciales de bases de datos (`db_secret.rs`), bóveda con PIN (`vault.rs`, `cipher.rs`, `lock.rs`), `~/.ssh/config` (`ssh_config/`; `ProxyJump` en `proxy_jump.rs`) |
| `mcp/` | Servidor MCP local (`mod.rs`, `commands.rs`, `http.rs`, `gate.rs`, `server.rs`, `core/`, `caller.rs`, `policy.rs`, `grants.rs`, `protect.rs`, `rules.rs`, `audit.rs`), desplegar con la IA (`deploy/`), emparejar asistentes con «Aceptar / Rechazar» y permisos por asistente (`pairing/`), lo mismo por HTTP directo con la autorización estándar de MCP (`oauth/`), puente `sshorus-mcp` y su `pair` (`bridge/`, compartido con el binario) y su copia en ruta fija (`install.rs`) |
| `vulnscan/`, `audit/`, `ai/` | Escáner de vulnerabilidades (scripts por fase `scripts/`, qué toca tras cada fase `plan.rs`, análisis y guardado `run.rs`, `analyze.rs`, `analyze_merge.rs`, `analyze_sources.rs`, `analyze_report.rs`, `osv.rs`, `osv_model.rs`, `parse/`, `cache.rs`, tipos `model/`), historial de auditorías (`audit/`) e IA opcional (`ai/`: `http.rs`, `token.rs`, `chat.rs`) |
| `server_history/` | Historial por servidor: lo que la app hace y no guarda otro registro (Biblioteca, varios servidores, tareas, terminal opcional), `<config>/sshorus/history/<id>.jsonl` con rotación (`store.rs`), tapado de contraseñas y llaves antes de guardar (`redact.rs`) y comandos (`commands.rs`). Sin herramienta MCP |
| `localfs/`, `diagnostics/` | Archivos locales (exportar/importar) y diagnóstico del sistema |
| `localkeys/`, `sshkeys/` | Llaves SSH de `~/.ssh` del PC: `localkeys/` **genera** llaves ed25519 nuevas (`mod.rs`) y tiene la única lectura de las públicas (`pubkeys.rs`: solo `*.pub` válidas, para el asistente «Nuevo usuario con clave» y para GitHub); `sshkeys/` detecta las privadas (tipo, parte pública y qué `Host` de `~/.ssh/config` las usan). La privada nunca sale del equipo |

Librerías clave del motor: `tauri`, `tokio`, `russh`, `russh-sftp`, `keyring`, `serde`, `reqwest`
(con rustls), `aes-gcm` + `argon2` (bóveda y Gist cifrado), `zeroize` (borrar secretos de la memoria), `gtk` (arrastre en Linux), `windows` (arrastre en
Windows), `drag` (arrastre en macOS). Plugins: `window-state`, `opener`, `dialog`, `clipboard-manager`,
`updater`, `process`.

Librerías clave de la interfaz: `react`, `@xterm/xterm` (con WebGL), `@monaco-editor/react`,
`zustand`, `react-resizable-panels`, `@tauri-apps/api` y los plugins de Tauri, `lucide-react` (iconos).

---

## 6. Qué pasa al conectarte (diagrama 6)

![Flujo de conexión](arquitectura/06-flujo-conexion.png)

- La interfaz (`features/connect/connect.ts`) llama a `ssh_connect`. Si no le diste la contraseña o la frase,
  el motor la busca en la bóveda (si hay PIN) o en el llavero; solo vive en memoria. Si SSHorus está
  bloqueado, responde `Locked`.
- `ssh/connect.rs` abre TCP, negocia el cifrado y compara la huella con `~/.ssh/known_hosts`.
  - Huella **nueva**: la interfaz te la muestra y pregunta si confías.
  - Huella **cambiada**: aviso rojo de posible ataque; solo sigue si lo confirmas.
  - Si confías, `ssh_trust_host` guarda la huella (reemplaza la anterior) y se repite la conexión.
- La autenticación puede encadenar llave, contraseña, agente y código 2FA. Si falta un dato, el
  motor lo dice (`NeedsPassword`, `NeedsPassphrase`, `NeedsOtp`), la interfaz lo pide y repite.
  Con "Recordar", el secreto se guarda en el llavero solo si la conexión funcionó. El código 2FA nunca se guarda.
- **Probar conexión** (editor de servidor, `features/connect/serverTest.ts`): `ssh_test_connection` recibe el
  perfil y el secreto aún sin guardar (solo en memoria, nunca en disco ni en el registro), usa el mismo
  `connect_full` (huella incluida), desconecta enseguida y no crea sesión. Tiempo límite 10 s;
  `ssh_cancel_test` la corta. Si falta la contraseña o la frase, solo prueba red y huella (`skipped`).
  Las sugerencias de host y el aviso de servidor repetido salen de `features/profiles/serverMatches.ts`.
- **Servidor intermedio** («Pasar por», `ServerProfile.jumpId`; en la interfaz `lib/jumps.ts`): `ssh/jump.rs` (lógica
  pura) resuelve la cadena, detecta círculos, intermedios borrados y más de 5 saltos, y `check_chain` impide conectar
  si los saltos preparados no son los del perfil (así ningún camino puede ir directo). `ssh/legs.rs` elige el secreto de
  cada salto (el escrito para él o el suyo guardado; nunca se comparten) y `ssh/connect/chain.rs` entra en cada uno:
  huella contra `known_hosts` con su host y puerto, autenticación, y `direct-tcpip` hacia el siguiente, cuyo nombre
  resuelve el intermedio. `ssh/connect/transit.rs` hace de cable (`client::connect_stream` sobre el canal).
  - Cada intermedio es una **conexión propia** de la sesión: la tarea del cable es su dueña y la cierra cuando termina la
    de dentro. Mientras se negocia hay un `Breaker` que la corta si el intento falla, vence o se suelta (a mitad del
    intercambio de llaves russh no lo nota solo). No se reutilizan sesiones abiertas: cerrar una pestaña o bloquear un límite (`MaxSessions`) no puede tirar
    otra, y cada una usa las credenciales y la huella comprobadas para ella. Cuesta una conexión más.
  - «Probar conexión» recorre la cadena una sola vez (`probe_chain`: un código 2FA de un intermedio no vale dos veces) y
    con «Recordar» guarda lo escrito para los intermedios en los que se entró (`legs::remember_entered`).
  - Al importar `~/.ssh/config`, un guardado solo hace de salto si coincide también el camino (`proxy_jump.rs`).
  - Los errores van en `AppError::AtHop` (`hop` en la interfaz: qué servidor y si es el destino); `kind` sigue siendo el
    del error de verdad. La interfaz repite con el dato del salto que falta (`features/connect/hops.ts`, `hopSecrets.ts`).
  - Máquina y camino (`route_key`: «host:puerto<host:puerto del intermedio…»): agrupa cuentas (barra lateral, Panel de
    VPS), reinicios y rutas de los túneles `-R`. `known_hosts` sigue yendo por host y puerto, como en OpenSSH: dos
    máquinas con la misma dirección por caminos distintos chocan y se avisa (huella cambiada), nunca se acepta sola.
  - Al borrar un intermedio, los que pasan por él conservan su `jumpId` y dan un error claro (vaciarlo los haría directos).
- El motor arranca el vigilante (`ssh/reconnect.rs`): señal de vida cada 10 s, caída tras 3 sin
  respuesta y reconexión automática en la misma pestaña (5 intentos por defecto).
- Después, en segundo plano: la terminal abre su canal PTY, el explorador su canal SFTP al primer
  uso, se detectan los privilegios (root, sudo o usuario normal) y se activan los túneles con
  arranque automático.

---

## 7. Biblioteca de comandos (diagrama 7)

![Panel de comandos](arquitectura/07-biblioteca-comandos.png)

Panel "Comandos" de cada conexión: catálogo por categorías, variables con sugerencias del propio
servidor, vista previa exacta, "Insertar en terminal", "Ejecutar" y "Ejecutar y ver resultado"
(este último por el canal exec, y se puede cancelar de verdad), análisis del servidor y "Mis
comandos" (exportar, importar y compartir por Gist). Los comandos con `sudo` se mandan a la terminal
para que escribas la contraseña ahí. Detalle en el [historial de pendientes](historial/PENDIENTES-historial.md#1-biblioteca-de-comandos).

---

## 8. Ejecutar un comando aparte y como root (diagrama 9)

![Ejecutar y elevar](arquitectura/09-ejecutar-y-elevar.png)

Lo usan Administración, Contenedores, Monitor, Ejecutar en varios servidores, Comandos ("Ejecutar
y ver resultado"), la detección de privilegios y GitHub (clonar y desplegar).

- **Canal exec sin terminal**, uno nuevo por comando (`exec_capture` / `exec_capture_stdin` en
  `snippets/`). Límites: 2 MB por flujo y de 1 a 600 segundos.
- **El comando real no va en la línea de comandos.** El servidor solo recibe un arranque corto:
  `sh -c 'echo __SSHORUS_PID__=$$ >&2; c=$(dd bs=1 count=N); exec "$SHELL" -c "$c"'`. `dd` lee
  exactamente N bytes de stdin y el shell de login del usuario los ejecuta con el mismo PID.
- **Qué viaja por stdin, en orden:** 1) el comando real; 2) el script envuelto (`buildExec` en
  `features/privileges/elevate.ts`, que lo lee con `sh -c 'eval "$(dd …)"'`); 3) la contraseña de
  sudo, si hace falta; 4) un secreto, por ejemplo `usuario:clave` para `chpasswd`.
- **Cómo se eleva:** sin elevar (el script tal cual), ya eres root (`sh -c`), sin contraseña
  (`sudo -n` o `doas -n`) o con contraseña (`sudo -k -S -v` la comprueba y después
  `sudo -k -S sh -c …` ejecuta). Los fallos se reconocen por el código de salida (95 a 98) y una
  marca en stderr: exige terminal, sin permiso, contraseña incorrecta o pide contraseña.
- **La contraseña de sudo vive en memoria**, una por conexión (`useSudo`). Se olvida al cerrar
  la pestaña, al perder la conexión, al bloquear o si es incorrecta. Si el servidor tiene «La de la
  conexión» o «Guardar», se lee del motor (`profiles_sudo_password`) cuando un panel la necesita, se
  comprueba con `sudo -v` y, si falla, se pide otra y se ofrece guardarla. El motor nunca registra el stdin y lo
  sobrescribe con ceros al terminar.
- **«La de la conexión» sin guardarla** (`ssh/login_secret.rs`): si el servidor entra con contraseña y la
  escribiste al conectar sin guardarla, el motor la conserva en memoria (`Zeroizing`) solo mientras viva esa
  sesión: se borra al cerrarla o perderla (`SessionStore::remove`) y al bloquear con el PIN (`lock_now`).
  Solo sale por `profiles_sudo_password(id, sessionId)` con el modo `login` (primero la de esa sesión, luego la
  guardada); nunca a registros ni al servidor MCP. Si la contraseña venía de la bóveda no se copia (ya se lee
  de allí).
- **Contraseña rechazada:** `runScript` (`features/privileges/run.ts`) llama a `sudoRejected`: olvida la de memoria
  y, si era la guardada (o la de la conexión), queda «failed». Administración abre el diálogo con el aviso
  («La contraseña guardada no funcionó») y pasa a «rejected»; el escáner muestra el mismo aviso con **Escribir
  otra contraseña**, sigue sin sudo y no la vuelve a probar en ese análisis (cada intento fallido cuenta para sudo).
- **Comandos con sudo del asistente (MCP) y «Ejecutar en varios servidores»:** usan la misma contraseña en
  memoria y el mismo envoltorio del motor (`snippets/sudo.rs`; ver sección 16, «sudo en los comandos del
  asistente»). En varios servidores (`exec_capture_sudo`), cada servidor la busca con `obtainSudoPassword`
  y, si hay que preguntar, el diálogo va a la cola de `features/privileges/sudoAsk.ts`, que enseña
  `components/Sudo/SudoAskHost` (uno cada vez, con «Saltar este
  servidor»). Root, sudo sin contraseña y `sudo -n` se ejecutan tal cual; si sudo la rechaza, ese servidor
  termina con error «Contraseña de sudo incorrecta» y queda rechazada (`sudoRejectedNotified`).
- **Cancelación real:** `exec_cancel(id)` → el motor pide TERM por el mismo canal y espera 1,5 s →
  si no se cierra, abre **otro** canal y ejecuta `kill -TERM -PID` (a todo el grupo de procesos) →
  si sigue vivo, KILL. Lo mismo pasa al vencer el tiempo límite. Cerrar el canal no basta: sin
  terminal, el proceso seguiría vivo en el servidor.
- Hoy pasan un `exec_id` (y por tanto se pueden cancelar a mitad) **Comandos** y **Ejecutar en
  varios servidores**. El resto usa el mismo arranque, así que también se detiene en el servidor al
  vencer el tiempo.

---

## 9. Administración del servidor (diagrama 10)

![Administración](arquitectura/10-administracion.png)

- **Sub-pestañas:** Usuarios, Grupos, Conectados ahora, Puertos, Sitios web, **Servicios**, **Paquetes**,
  **Tareas**, Mapa, Vulnerabilidades, Auditoría, **Configuración**, **Qué pueden ver** e Historial. Interfaz en `components/Admin/`, lógica en `features/admin/`. Todo pasa por el canal
  exec de la sección 8.
- **Carpetas de `components/Admin/`:** en la raíz lo común (`AdminPanel`, `AdminChrome`, `context`, `HistoryTab`,
  `PlanReview`, `PasswordField`, `MiniMarkdown`, `VirtualTable` y el CSS común; el diálogo de sudo, que usan también
  Contenedores, el mapa, el Monitor y los comandos con sudo, está en `components/Sudo/`); `users/` (usuarios,
  grupos, conectados ahora, llaves, nuevo usuario con clave, sudo de la llave, importar usuarios y contenedores de cada
  usuario); `web/` (puertos, sitios web, tráfico y registro de visitas); `vulns/` (escáner, «Arreglar», actualizar
  imagen y explicación de la IA); `audit/` (auditoría y sus arreglos); `config/` (Configuración); `visibility/` («Qué pueden ver»);
  `services/`, `packages/` y `tasks/` (Servicios, Paquetes y Tareas programadas, con su CSS común `AdminOps.css` y
  `useTabRead.ts`, que lee al abrir, otra vez con sudo y al terminar un cambio suyo). El menú
  contextual de las tablas es `ui/ContextMenu` con `look="plain"`.
- **Nuevo usuario con clave** (`KeyUserWizard.tsx`, `features/admin/keyUser.ts`): valida la llave (tipo +
  base64 + tipo interno), lee `AllowUsers/AllowGroups` con `sshd -T` (o `sshd_config`), arma el plan
  (`useradd` + `usermod -p '*'` + `authorized_keys` 700/600 + linger + bloqueo de túneles SSH cuando «Permitir
  túneles SSH» queda desmarcado, por defecto sin sudo, mediante `65-sshorus-sin-tuneles-<u>.conf` validado con
  `sshd -t` y `sshd -T -C`) y después prueba la conexión con `ssh_test_connection`. `AllowUsers` va en un plan aparte.
- **Configuración y seguridad del servidor** (`components/Admin/config/`, `features/serverConfig/`): un solo script
  de lectura (`script.ts`, con `nice`/`ionice`) que **toma tal cual** las secciones de `AUDIT_SCRIPT` que le sirven
  (`pickSections`: SSH, sudo, cortafuegos, fail2ban, `/proc`; una prueba avisa si la Auditoría las renombra) y añade
  las suyas: SELinux (`selinux.ts`: sestatus/getenforce, booleans y cambios de modo), denegaciones `avc`
  (`avc.ts`: ausearch, audit.log o journal; agrupar, explicar y arreglo solo si es seguro: boolean, `semanage port`
  o `semanage fcontext` + `restorecon` en carpetas fuera del sistema), AppArmor (`apparmor.ts`), actualizaciones
  automáticas (`autoUpdates.ts`), fail2ban (`fail2ban.ts`), sysctl (`sysctl.ts`, claves y valores de una tabla).
  `build.ts` arma las secciones con las **comprobaciones y arreglos de la Auditoría** (`sshChecks`, `userChecks`,
  `loginChecks`, `hardeningChecks`, `parseFirewall`) y la comprobación previa de `fixSafety.ts`; `read.ts` lee y
  guarda por sesión; `changeJob.ts` aplica cada cambio como tarea (`startJob` + `runElevated`, historial de
  Administración). El cortafuegos se abre en el mapa con su nodo ya elegido. Pruebas:
  `features/serverConfig/serverConfig.test.ts` y el área «Configuración» de `npm run test:distros`.
- **Servicios, Paquetes y Tareas programadas** (`features/{services,packages,schedule}/`, interfaz en
  `components/Admin/{services,packages,tasks}/`): lo leído se guarda por sesión con `sessionCache`
  (`features/admin/sessionCache.ts`) y cada cambio es un `ConfigChange` que abre **el mismo diálogo de
  Configuración** (`ConfigChangeDialog` con su `kind` y su `area`): comando exacto, confirmación escrita si es
  peligroso, tarea en segundo plano con `startConfigChange` y entrada en el historial.
  - **Servicios:** un script lee `systemctl list-units` + `list-unit-files` (o `rc-status --servicelist` +
    `rc-update show -v` en OpenRC) y los usuarios con `/run/user/<uid>`; los `--user` de otro usuario se leen y
    cambian como él con `ownerLine` de Contenedores (`runuser -u … -- env HOME=… XDG_RUNTIME_DIR=…`). Las acciones
    son una tabla (`SERVICE_ACTIONS`); SSH y las piezas del sistema piden confirmación y reiniciar SSH hace antes
    `sshd -t`. El registro es `journalctl -n 200` (los de usuario, como root por `_UID`) y «en vivo» con `-f` y
    `timeout 300` (al cerrar el canal no llega la señal a un `journalctl` de root).
  - **Paquetes:** una tabla por gestor (`MANAGERS`: dnf, yum, apt, zypper, apk) con sus comandos de leer,
    buscar, ver lo instalado, simular un «quitar» y cambiar; actualizar unos paquetes usa `upgradeCommandFor` del
    escáner (`vulnscan/fixPlan.ts`), el mismo de «Arreglar». Lo de seguridad sale de `updateinfo --security` (dnf),
    del repositorio `-security` (apt) o de la cuenta de parches (zypper). Antes de quitar se simula
    (`parseRemoval`, `removalBlocked`) y lo crítico (`isCriticalPackage`) lleva aviso fuerte.
  - **Tareas:** un script de solo lectura con cada línea de contenido precedida de `|` (ningún archivo puede
    fingir una marca `@@`): crontab de cada usuario de la cola de cron, `/etc/crontab`, `/etc/cron.d`, carpetas
    periódicas y `systemctl show` de los timers. `cronExpr.ts` valida y explica el horario; `crontab.ts` cambia una
    línea y reescribe el crontab entero (copia en `/var/backups/sshorus-cron`, y se para si el actual ya no es el
    leído).
  - Pruebas: `services.test.ts`, `packages.test.ts`, `schedule.test.ts` (salidas reales de varias distros,
    `sh -n` de los scripts y el crontab escrito de verdad con un `crontab` de mentira) y las áreas «Servicios»,
    «Paquetes» y «Tareas» de `npm run test:distros` (`scripts/distro-test/areasAdmin.ts`; lo común a las áreas,
    en `kit.ts`).
- **Qué pueden ver tus usuarios** (`VisibilityTab.tsx`, `features/admin/userVisibility.ts`, `userVisibilityPlans.ts`
  y categoría `isolation` en `features/audit/checksIsolation.ts`): revisa por cada usuario sin sudo los túneles SSH
  (`sshd -T -C`), servicios en `127.0.0.1`, `/proc` (`hidepid`), carpetas `HOME`, configuración web, `cron`/logs y
  acceso a Docker/contenedores ajenos, dando una nota por cuenta y planes de arreglo con confirmación previa.
  Con «Dar sudo» (`keyUserSudo.ts`, `sshdConf.ts`, `KeyUserSudo.tsx`): antes de crear el usuario, archivo
  `10-sshorus-solo-llave-<u>.conf` con `Match User <u>` + `AuthenticationMethods publickey` (`sshd -t`,
  `sshd -T -C` para él y para root; si falla se deshace y se para), y luego `chpasswd` por stdin en vez de
  `'*'`. La contraseña se guarda con el servidor (`sudoMode: "saved"`, `saveServer(…, sudoSecret)`). Sin NOPASSWD.
  El catálogo tiene el mismo cambio como `usuarios.crear-usuario-clave` (script entre comillas simples y
  valores como `$1…$5`), que también usa el MCP.
- **Lecturas:**
  - Usuarios, grupos y sesiones: `READ_SCRIPT` como tu usuario (`getent passwd/group`, `who`,
    `lastlog`). Como root se añade `/etc/shadow`, del que solo se saca el estado de cada cuenta.
  - **Puertos:** `ss -tulpn` (o `netstat -tulpn`), más `/proc/<pid>` para el usuario y el servicio
    systemd, y `podman ps` / `docker ps` para saber de qué contenedor es cada puerto.
  - **Sitios web:** `nginx -T` (o los archivos de configuración si falla); Caddy por su API local
    `127.0.0.1:2019/config/` o, si no responde, `caddy adapt`; caducidad de certificados con `openssl`. De esa misma
    lectura (cero SSH extra) `features/admin/webTrafficLog.ts` deduce el archivo de registro de visitas de cada sitio.
  - **Tráfico web por sitio** (`features/admin/webTraffic.ts`, `webTrafficSetup.ts`, `components/Admin/web/WebTraffic*.tsx`):
    100 % bajo demanda (sin polling), ejecuta un analizador compacto en Python 3 bajo `ionice -c3 nice -n 19` y
    `timeout 15` que salta a los últimos 8 MiB del archivo (o lee `journalctl -u caddy`) y devuelve un JSON resumido
    (~4 KB). Si el sitio no tiene log o usa uno compartido, `enableSiteLogPlan` propone un Plan con respaldo, validación
    (`caddy validate` / `nginx -t`), recarga y restauración automática si falla (Caddy con rotación `10 MB × 5`, 30 días).
  - `readElevated`: si tienes sudo se lee como root; si sudo falla, se repite como tu usuario.
- **Cambios:** cada cambio es un **Plan** (pasos ya escapados que se ejecutan con `sh -e` como root,
  más un secreto aparte que se ve enmascarado). `PlanReview` muestra **el comando exacto** y cómo se
  eleva antes de ejecutar; lo peligroso pide escribir el nombre para confirmar.
- **Historial:** cada cambio queda en `localStorage`, por servidor, con las últimas 300 entradas y
  nunca contraseñas.
- **Se adapta al servidor:** shadow-utils (`useradd`, `usermod`, `chpasswd`, `chage`…) o busybox
  (`adduser`, `deluser`); grupo de administración `sudo` (Debian/Ubuntu) o `wheel`.
- **Atajos:** Puertos → "Abrir túnel" (sección 10); Sitios web → ir a su puerto, abrir la
  configuración en el editor, comprobar (`nginx -t` / `caddy validate`) y recargar (también como Plan).
- **Mapa de infraestructura** (`features/infra/`, lienzo en `components/InfraMap/`, cargado aparte):
  - `collect.ts` lee un servidor solo con lecturas: `PORTS_SCRIPT` y `WEB_SCRIPT` (con `readElevated`),
    `INFRA_SCRIPT` (SO, IPs, cortafuegos ufw/firewalld/nftables, usuarios uid ≥ 1000, `ss -tnp state
    established`) y los contenedores como en Contenedores. Con sudo (contraseña de `obtainSudoPassword`,
    sin preguntar) entra como cada usuario (`readOwners` + `as_owner_script`) para sus contenedores
    rootless y sus `systemctl --user`.
  - `graph.ts` (puro) arma nodos y aristas: puerto expuesto → quien escucha (contenedor por cgroup o por
    puerto publicado, servicio, proceso), proxy → sitio → upstream (`proxy_pass`/`reverse_proxy` a un
    puerto local, a un contenedor por nombre o a otro servidor del proyecto) y conexiones TCP salientes
    cuyo destino es una IP de otro servidor del proyecto. Cada nodo tiene dueño (`sistema` o el usuario).
  - `layout.ts` (puro): columnas por capa, una caja por servidor y una banda por usuario; filas por
    baricentro y regresión isotónica (`spreadRows`). SVG propio sin dependencias: exportar a SVG/PNG es
    serializar el mismo dibujo con los colores del tema ya resueltos (`local_write_bytes` para el PNG).
  - Pruebas: `src/features/infra/infra.test.ts` (`npm test -- infra`); escena `mapa` en la vista previa.

---

## 10. Túneles (diagrama 11)

![Túneles](arquitectura/11-tuneles.png)

- **Local (-L):** el motor escucha en tu PC (p. ej. `127.0.0.1:8080`); cada conexión abre un canal
  `direct-tcpip` hacia un destino visto desde el servidor.
- **Remoto (-R):** el motor pide `tcpip-forward` al servidor; cuando alguien entra a ese puerto, el
  servidor abre un canal `forwarded-tcpip` que llega por `ssh::handler` a `tunnels::remote`, y el
  motor lo conecta con el destino en tu PC.
- **SOCKS5 (-D):** proxy mínimo en tu PC (solo CONNECT, sin usuario); cada petición es un canal
  `direct-tcpip` al `host:puerto` pedido.
- Se guardan en `tunnels.json`. El **vigilante** del motor (cada segundo) marca "Esperando" si se cae
  la conexión, reabre los remotos al reconectar (hasta 30 intentos), arranca los `autoStart` en
  sesiones nuevas y para los túneles de pestañas cerradas. Los locales y SOCKS siguen funcionando
  tras una reconexión sin reabrir el puerto.
- La pestaña Túneles muestra estado, conexiones y bytes con el evento `tunnel://status`.
- **"Abrir túnel a mi PC"** (desde Administración → Puertos y desde los puertos publicados de
  Contenedores): `openLocalTunnel` reutiliza o crea un túnel local guardado, lo arranca y copia
  `localhost:PUERTO`. Si el puerto es menor de 1024, en tu PC se usa uno libre.

---

## 11. Arrastrar del servidor al escritorio (diagrama 12)

![Arrastre al sistema](arquitectura/12-arrastre-al-sistema.png)

- **Primero se descarga y después se arrastra.** `drag_out_dir` crea una carpeta nueva en la caché
  de arrastre y lo seleccionado se descarga ahí con el motor de transferencias normal (cola,
  progreso, pausa, reanudación: se ve en el panel).
- Con la descarga lista y el botón del ratón todavía apretado, la interfaz llama a `drag_out_start`.
  `check_paths` exige rutas absolutas, sin `..`, existentes y dentro de la caché; luego empieza un
  arrastre nativo y, al soltar, el gestor de archivos copia desde la caché.
- **Por sistema:** Linux, GTK3 propio (`dragout/linux.rs`, X11 y Wayland, `text/uri-list` con URIs
  bien codificadas); Windows, `SHDoDragDrop` del Shell con `CF_HDROP` (`win.rs`, aún sin probar en
  un Windows real); macOS, crate `drag` (`macos.rs`).
- Mientras dura el arrastre, la ventana de SSHorus también recibe el "soltar": el explorador lo
  ignora con `ownDragActive()` / `isOwnDragPaths()` para **no volver a subir lo propio**.
- Si lo preparado no cambió en el servidor (mismo tamaño y fecha), el siguiente arrastre es
  inmediato. Más de 1 GB pregunta antes. Al abrir la app se borra lo de más de un día.
- Por qué así: Wayland no admite "archivos prometidos", y las promesas de Windows y macOS
  descargarían por fuera del motor, sin cola ni reanudación.
- **Arrastre directo (experimental, solo Windows, apagado por defecto)**: con el ajuste encendido
  (`features/fileExplorer/directDrag.ts`, en `localStorage`), la interfaz llama antes a `drag_out_direct`
  (`dragout/direct/`). El motor recorre por SFTP lo elegido (`list.rs`: carpetas antes que su contenido,
  nombres adaptados a Windows, sin enlaces a carpetas, tope de 10 000 elementos y rutas de menos de 260
  caracteres) y ofrece archivos virtuales: `CFSTR_FILEDESCRIPTORW` (lista) y `CFSTR_FILECONTENTS` con un
  `IStream` por archivo (`win/`, objetos COM hechos a mano sobre las tablas del crate `windows`, sin la
  macro `implement`, que pediría `windows-core` como dependencia). El Explorador lee al soltar; cada
  `Read` pasa a tokio por trozos de 1 MiB con cancelación y 120 s de tiempo límite (`reader.rs`), en un
  canal SFTP propio. Cada archivo aparece en el panel de Transferencias al empezar a leerse (`jobs.rs`,
  los mismos eventos que el motor; `transfer_cancel` y `transfer_clear_finished` también los tocan),
  sin pausa ni reanudación. Si algo falla antes de empezar, la interfaz sigue con el camino de arriba.
  macOS (`NSFilePromiseProvider`) está diseñado en `docs/PENDIENTES.md` pero falta la dependencia
  (`objc2`/`objc2-app-kit`); Linux no tiene equivalente.

---

## 12. Publicación y actualizaciones (diagrama 13)

![Publicación y actualizaciones](arquitectura/13-publicacion-y-actualizaciones.png)

- **`.github/workflows/ci.yml`:** en cada push o pull request a `main`, en Linux y Windows: `tsc`,
  `vite build`, `cargo clippy` (en Linux con `-D warnings`) y `cargo test --lib`. Comprueba, no publica.
- **`.github/workflows/release.yml`:** con una etiqueta `v*` o a mano. Antes hay que subir la versión
  en `tauri.conf.json`, `Cargo.toml` y `package.json`. Instaladores: Linux `.deb`, `.rpm` y
  `.AppImage`; Windows `.msi` y `-setup.exe`; macOS `.dmg` universal. Un sistema que falla no cancela los demás.
- **Firma:** con el secreto `TAURI_SIGNING_PRIVATE_KEY` cada instalador lleva su `.sig` y se sube
  `latest.json`. Sin el secreto salen los instaladores, pero sin actualización automática.
- **Notas:** la sección de esa versión en `CHANGELOG.md`, que va al Release y a `latest.json`.
- **Release en borrador:** la app no lo ve hasta que lo publicas a mano; solo cuenta el Release
  publicado más reciente.
- **En la app** (`tauri-plugin-updater`): busca a los 6 s de abrir (desactivable), lee
  `latest.json`, verifica la firma con la `pubkey` de `tauri.conf.json`, descarga e instala según el
  formato (AppImage reemplaza el archivo, `.deb`/`.rpm` con `pkexec`, NSIS o MSI en modo pasivo,
  macOS reemplaza la app) y reinicia con `tauri-plugin-process`.
- Los instaladores de Windows y macOS aún no llevan firma del sistema (SmartScreen o Gatekeeper
  pueden avisar la primera vez).

---

## 13. GitHub dentro de la app (diagrama 14)

![GitHub](arquitectura/14-github.png)

- **Token** en el llavero (servicio `sshorus`, usuario `github-token`), o en la bóveda si hay PIN;
  nunca en `github.json` ni en la interfaz.
- **Todas las peticiones salen del motor** (`github/`, reqwest + rustls). Solo puede hablar con hosts
  de GitHub: no es un proxy genérico. Los errores llegan en español.
- **Llaves:** subir una llave pública de tu PC (`~/.ssh/*.pub`, solo lectura, rechaza cualquier
  privada) a tu cuenta, o traer las llaves de un usuario de GitHub al `authorized_keys` del servidor
  (por exec, sin duplicar).
- **Repos y despliegues:** para un repo privado se crea en el servidor una llave de despliegue de
  solo lectura y solo su `.pub` va a GitHub. Clonar y "Actualizar" (`git pull --ff-only` + los
  comandos de la receta) se ejecutan en el servidor por exec. Las recetas se guardan en `github.json`.
- **Actions:** ver workflows y ejecuciones, y lanzar uno a mano (`workflow_dispatch`).
- **Sincronización:** `sshorus-sync.json` en un Gist secreto, cifrado en el motor con AES-256-GCM y
  una clave Argon2id de una frase que solo vive en memoria. Sin contraseñas.
- **Compartir comandos** por un Gist o un archivo de un repositorio.

---

## 14. Bóveda con PIN y bloqueo (diagrama 15)

![Bóveda y bloqueo](arquitectura/15-boveda-y-bloqueo.png)

- **Es opcional** (Ajustes → Seguridad). Sin bóveda todo sigue como antes: contraseñas, frases y
  tokens (GitHub, MCP e IA de informes) en el llavero del sistema (`storage/secrets/`).
- **Con bóveda**, esos secretos salen del llavero y pasan a `<config>/sshorus/vault.json`: un sobre
  AES-256-GCM (formato `sshorus-vault`) con la cabecera autenticada, escritura atómica, permisos 0600
  y un nonce nuevo en cada guardado. "Proteger con PIN" los mueve del llavero a la bóveda; "Quitar
  PIN" (pide el PIN) los devuelve.
- **Qué guarda:** por servidor, la contraseña o frase de conexión (id = id del servidor) y, si eliges
  «Contraseña de sudo: Guardar», la de sudo (id `<id>:sudo`). Activar o quitar el PIN, «Olvidé mi PIN»,
  borrar y duplicar un servidor mueven, borran o copian las dos (`secrets::server_secret_ids`). El modo
  (`sudoMode`: `ask`, `login` o `saved`) va en el perfil; la contraseña, nunca (tampoco en el Gist).
  En el editor del servidor se elige «Contraseña de sudo»: **Pedir cada vez** (`ask`), **La de la
  conexión** (`login`) o **Guardar** (`saved`). Sin bóveda, la de sudo guardada va al llavero con el
  mismo id `<id>:sudo`.
- **Ver una contraseña guardada:** el botón de ojo de los campos de contraseña (`features/serverEditor/SecretInput.tsx`)
  llama a `profiles_reveal_secret`, que con bóveda pide y comprueba el PIN en el motor antes de devolverla.
- **Candado en la barra de pestañas** (`components/Tabs/LockButton.tsx`): bloquear ahora, cambiar el
  PIN y abrir Ajustes → Seguridad.
- **El PIN es de 6 números** (`vault::check_new_pin`, también en el motor). El tipo va en la cabecera
  autenticada del sobre (`kind: "pin6"`): cambiarlo o quitarlo rompe el descifrado. Las bóvedas de antes,
  creadas con una contraseña libre, no lo llevan: se tratan como `text` y la pantalla de bloqueo muestra
  un campo de texto hasta que se cambia el PIN. 6 números bastan porque sin la llave del equipo no se
  puede probar ningún PIN contra el archivo, y en el equipo frenan las esperas tras fallos.
- **Cómo se saca la llave:** Argon2id recibe el PIN y, como su
  "secreto" K, una **llave del equipo** de 32 bytes al azar guardada en el llavero (usuario
  `vault-device-key`). El coste se calibra en tu equipo para tardar unos 0,75 s (64 o 128 MiB, de 3 a
  20 pasadas) y queda guardado en el archivo. La llave AES-256 solo vive en memoria
  (`storage/vault.rs`, `storage/cipher.rs`; el mismo cifrado que usa la copia en Gist).
- **Fallos de PIN:** `vault-attempts.json` deja 5 fallos libres; después hay que esperar 30 s, el
  doble con cada fallo, hasta 15 min. La espera sigue aunque reinicies la app y fallar nunca borra nada.
- **Estados:** sin bóveda → desbloqueado ⇄ bloqueado. Se bloquea al abrir la app, tras 5–60 min sin
  uso (15 por defecto; el tiempo con el equipo suspendido también cuenta), con Ctrl+Shift+L o con el
  botón. "Olvidé mi PIN" (escribiendo BORRAR) borra la bóveda: se pierden las contraseñas guardadas
  y los tokens (el del MCP se vuelve a crear), y se conservan servidores, llaves de `~/.ssh`, comandos, túneles, ajustes y la copia en Gist.
- **El bloqueo vive en el motor** (`storage/lock.rs`): mientras está bloqueado, `secrets::*` responde
  `Locked` aunque una ventana siga a la vista. Cada cambio se avisa con `vault://state` a todas las
  ventanas, incluidos los editores aparte, que se tapan y dejan de recibir teclas (`features/lock/`).
  Las ventanas avisan de la actividad del usuario con `vault_activity` y un vigilante del motor
  bloquea por inactividad.
- **Al bloquear se borra de memoria** la llave y los secretos (`Zeroizing` los pisa con ceros), el
  token de GitHub en caché y las contraseñas de sudo de todas las conexiones (`forgetAllSudo`). Las
  conexiones abiertas siguen vivas; las contraseñas de sudo guardadas se vuelven a leer (y comprobar con
  `sudo -v`) al desbloquear, cuando un panel las necesita (`features/privileges/stored.ts`); una reconexión que necesita contraseña espera al desbloqueo
  ("esperando a que desbloquees SSHorus") y sigue sola después (`ssh/reconnect.rs`).
- **Qué protege:**

| Quién ataca | ¿Protegido? | Por qué |
|-------------|-------------|---------|
| Alguien sentado en tu PC | Sí | Pantalla de bloqueo en todas las ventanas, PIN y esperas crecientes. Ojo: las conexiones abiertas siguen vivas, solo se tapa la pantalla. |
| Alguien que copia `vault.json` a otro PC | Sí | Allí falta la llave del equipo, así que no puede probar PIN fuera de tu equipo. Cambiar la cabecera rompe el descifrado. |
| Un programa malicioso con tu usuario | En parte | Ya no lee las contraseñas directamente del llavero, pero podría ver el PIN al escribirlo, leer la memoria mientras está desbloqueado o copiar también la llave del equipo del llavero. |

  No se cifran aquí servidores, ajustes ni tus llaves de `~/.ssh` (las llaves se protegen con su propia frase).

---

## 15. Terminales persistentes con tmux (diagrama 16)

![Terminales con tmux](arquitectura/16-terminales-tmux.png)

- **Nombre estable:** cada sub-pestaña de terminal tiene su sesión, `sshorus-` + 8 caracteres
  hexadecimales al azar. Según el modo, la interfaz pide tmux y `term_open` recibe `{ name, replay }`.
- **Buscar tmux** (`terminal/tmux.rs`): el motor lo busca por exec, primero en el PATH y luego en
  rutas típicas (`/usr/local/bin`, `/opt/homebrew/bin`…), y exige la versión 1.8 o más nueva (por
  `new-session -A`). El resultado se recuerda por conexión; si falta, solo 20 s, por si lo instalas.
  Sin tmux se abre una shell normal y la respuesta (`TermOpened`) lo avisa.
- **Servidor tmux propio:** el canal con PTY ejecuta `sh -c '… new-session -A -s sshorus-…'` sobre
  `tmux -L sshorus -f /dev/null`. No toca tu `~/.tmux.conf` ni tus sesiones, y `list-sessions` solo
  ve las de SSHorus. Si ese servidor no corre, lo arranca con sus ajustes: sin barra de estado, sin
  tecla prefijo (Ctrl+B llega a los programas), sin pantalla alternativa (la rueda, la búsqueda, la
  selección y los enlaces son los de xterm.js) e historial de 50.000 líneas.
- **Si se corta la red:** la sesión sigue viva en el servidor y la reconexión automática (mismo
  `sessionId`) se engancha a la misma sesión ("volviendo a la sesión tmux").
- **Reabrir en una terminal nueva** (botón "Reconectar" o desde la lista): antes de engancharse se
  vuelcan hasta 10.000 líneas de historial (`capture-pane`) en xterm.js y luego tmux redibuja la pantalla.
- **Cerrar o desacoplar:** la ✕ cierra la terminal y mata su sesión (`kill-session`, como una shell
  normal); "Desacoplar" la deja corriendo. Cerrar una pestaña de conexión conectada termina sus
  sesiones; si la conexión se perdió o cerraste la app, quedan en el servidor.
- **"Sesiones en el servidor":** `term_tmux_list` lista las sesiones sueltas (un contador en la barra
  avisa si hay alguna). Se pueden reabrir, cerrar (`term_tmux_kill`) o copiar
  `tmux -L sshorus attach -t sshorus-…` para engancharse desde una shell normal.
- **Modos:** Automático (tmux si el servidor lo tiene), Siempre (si falta, terminal normal y un aviso
  con el comando para instalarlo según la distro) y Nunca. Hay un ajuste general (`terminalTmux`) y
  otro por servidor; manda el del servidor.

---

## 16. Servidor MCP para asistentes de IA (diagrama 8)

![Servidor MCP](arquitectura/08-servidor-mcp.png)

Construido para la v0.5.0. Un asistente de IA (Claude Code, Claude Desktop u otro cliente MCP) trabaja con tus
servidores a través de SSHorus: usa las conexiones abiertas en la app y **nunca ve contraseñas ni llaves**.
Apagado por defecto (Ajustes → Asistentes de IA (MCP)). Detalle, herramientas y límites en
[el historial de pendientes](historial/PENDIENTES-historial.md#3-servidor-mcp-conectar-asistentes-de-ia).

**Camino de una petición**

1. **Transporte.** El cliente habla HTTP «streamable» con `http://127.0.0.1:<puerto>/mcp` (47821 por defecto),
   o por stdio con el puente `sshorus-mcp`, que reenvía cada mensaje a esa dirección. El puente no tiene lógica:
   lleva el token de la variable `SSHORUS_MCP_TOKEN` o, si el asistente se emparejó, del llavero, y lee el puerto de `mcp.json`; si la app está cerrada,
   contesta él mismo «Abre SSHorus para usar tus servidores» y avisa (`tools/list_changed`) cuando se abre.
2. **Puerta** (`mcp/http.rs`): cabecera `Origin` → 403; `Host` que no sea `127.0.0.1`/`localhost`/`[::1]` con el
   puerto de SSHorus → 421 (DNS rebinding); SSHorus bloqueado → error «SSHorus está bloqueado: desbloquéalo para
   continuar»; token `Bearer` distinto → 401 con `WWW-Authenticate: Bearer resource_metadata=…` (de ahí arranca
   OAuth). El token general se lee de la bóveda o el llavero (`mcp-token`) y se olvida al bloquear; los de los
   asistentes (`tvc_` del puente, `tvo_` de OAuth) se comprueban fuera del hilo async (huella Argon2id).
3. **SDK** (`mcp/server.rs`, crate `rmcp` 3.9): sin sesiones y con respuestas JSON; anuncia 31 herramientas
   con su esquema y pasa cada llamada a `McpCore`.
4. **Reglas** (`mcp/core.rs` + `mcp/policy.rs`): el servidor tiene que tener acceso (Sin acceso / Solo lectura /
   Completo, en `mcp.json`); las lecturas pasan; los cambios abren el diálogo `mcp://approval` en la ventana
   principal (que se trae al frente) y esperan la respuesta (`mcp_approval_reply`) hasta el tiempo límite; lo
   peligroso pregunta siempre, salvo con el modo automático «todo» (abajo).
5. **Motor** (`mcp/backend.rs`): exec cancelable con `ExecRegistry` (id `mcp-…`, se puede detener desde el panel),
   `SftpStore` (lectura por trozos y guardado atómico) y la cola de transferencias. Lo que vive en TypeScript se
   pide a la interfaz con `mcp://ui-request` → `mcp_ui_reply`: abrir la pestaña de conexión, el catálogo de la
   Biblioteca y los escaneos de puertos, sitios y contenedores. Las vulnerabilidades van directo al motor
   del escáner (sección 16b).
6. **Registro** (`mcp/audit.rs`): cada acción, también las rechazadas, va a `mcp-audit.jsonl` y al panel
   «Actividad del asistente» (evento `mcp://activity`).

**Emparejar asistentes** (`mcp/pairing/`, `mcp/bridge/pair.rs`, `components/McpPairing/`): la IA ejecuta
`sshorus-mcp pair`; el puente mira su cadena de procesos padre (`bridge/caller.rs`: `/proc` en Linux, `ps` en macOS,
PowerShell en Windows) para saber qué asistente es (`bridge/clients.rs`, una tabla) y pide `POST /pair`. La app
(solo 127.0.0.1, sin `Origin`, nada si está bloqueada; una petición esperando por asistente y 3 por minuto) abre el
diálogo `mcp://pair-request` encima de Ajustes y espera hasta 2 min. Si aceptas, crea un token `tvc_<kid>_<secreto>`
solo para ese asistente y guarda su huella Argon2id con sus permisos en `mcp-clients.json`; el puente lo guarda en el
llavero (`sshorus` / `mcp-client:<id>`) y se registra en el asistente sin token (`claude mcp add -s user sshorus -e
SSHORUS_MCP_CLIENT=claude -- ~/.local/bin/sshorus-mcp`). En cada petición `http.rs` identifica el token y deja
un `Caller` en ella: con un asistente emparejado valen **solo sus permisos por servidor**; con el token general, los de
`mcp.json`. Al arrancar, `install.rs` copia el puente a `~/.local/bin` (o `%LOCALAPPDATA%\SSHorus\bin`).
El diálogo, su espera, el límite y el registro son una sola pieza (`pairing/consent.rs`) que usan los dos caminos;
quien pide conectarse se describe igual en ambos (`pairing/applicant.rs`: id, nombre, «Puente» u «OAuth» y los datos
que ve el diálogo). Un `kid` nunca se repite (ni con revocados). Si un asistente tiene Completo en un servidor,
«Aceptar automáticamente» se puede activar ahí (`McpCore::auto_allowed`, con `PairedAccess`), pero solo vale para
quien tenga ese acceso (`auto_level_for` con el acceso de quien llama); `prune_auto_at` lo apaga donde ya nadie puede.
Con `pair --access <servidor>=<none|read|full>` (o el parámetro `access` de `sshorus_emparejar`, que solo prepara esa
orden) el puente manda lo que pide en `PairRequest.access` (`bridge/access.rs`: leer, topes y claves repetidas, las
mismas comprobaciones en los dos lados; campo opcional: versiones viejas y nuevas se entienden). La app lo resuelve
contra los servidores guardados (`pairing/asked.rs`: nombre o id; si no existe, es ambiguo o se contradice no se aplica
a ninguno, tampoco lo de `*`) y lo pasa al diálogo como valores de partida (`PairPrompt.requested`): se guarda lo que
mande el diálogo. Nada de eso va en la respuesta al asistente; queda en el registro junto a lo concedido. Pedir no
toca «Aceptar automáticamente»: el diálogo recibe dónde está activo o guardado (`PairPrompt.auto`, con
`auto_all_at`: también donde hoy nadie puede usarlo) y avisa al elegir Completo ahí.

**Emparejar por OAuth** (`mcp/oauth/`): para clientes que se conectan por HTTP directo
(`claude mcp add --transport http sshorus http://127.0.0.1:<puerto>/mcp`), siguiendo la autorización de MCP
(2025-11-25 / 2026-07-28: OAuth 2.1, PKCE S256, RFC 9728, RFC 8414, RFC 8707, RFC 9207). SSHorus es a la vez
servidor de recursos y de autorización, en el mismo `127.0.0.1`. Piezas puras: `metadata` (direcciones según el
`Host` comprobado y los documentos `/.well-known/oauth-protected-resource[/mcp]` y `oauth-authorization-server`),
`redirect` (solo vuelta a `http://127.0.0.1|[::1]|localhost`, misma ruta y consulta que lo registrado, cualquier
puerto: RFC 8252), `pkce`, `clients` (documento de metadatos del cliente, que se descarga por HTTPS sin seguir
redirecciones, y registro dinámico RFC 7591, ambos solo clientes públicos), `form` y `store` (en memoria: peticiones
de autorización, códigos de 60 s y un solo uso, tokens de acceso de 1 h; solo huellas). `directory` resuelve el
`client_id` (caché de documentos; registros en `mcp-oauth-registrations.json`). `authorize` valida `/authorize`,
guarda la petición y sirve la página «Vuelve a SSHorus para aceptar» (`page`, sin JavaScript ni secretos), que se
recarga en `/authorize/wait`: ahí se muestra el MISMO diálogo del puente y se vuelve al cliente con `code`, `state` e
`iss`, o con `error=access_denied`. `grant` canjea el código (mismo cliente, misma dirección de vuelta, verificador
PKCE, recurso) y crea la ficha del asistente en la lista de siempre (`mcp-clients.json`, `via: oauth`) con la huella
del token de renovación; cada renovación lo cambia (`ClientRegistry::rotate`, atómico). Un código repetido revoca lo
que dio. `/revoke` (RFC 7009) con el de renovación desconecta al asistente. `route` es lo único que sabe de HTTP.
Revocar en Ajustes quita la ficha: los tokens de acceso que queden en memoria dejan de valer porque su `kid` ya no
es de nadie.

**Aceptar automáticamente** (`policy::decide_auto` y `effective_auto`, `McpCore::set_auto_at`,
`features/mcp/AutoAccept.tsx`)

Por servidor y solo con acceso Completo. Niveles (`AutoLevel`): `off` (como siempre), `changes` (los cambios
no peligrosos pasan solos) y `all` (también lo peligroso y sudo; la interfaz lo advierte en rojo y pide
confirmación). Duración: 15 min, 1 h o hasta cerrar SSHorus viven solo en memoria (`McpCore.auto_temp`, con
`until` en Unix ms); «siempre» se guarda en `mcp.json` (`autoAccept`). El temporal manda sobre el guardado.
Seguridad: con SSHorus bloqueado no vale (`effective_auto` devuelve `off`, y la puerta ya rechaza todo); en
Solo lectura y Sin acceso no se puede activar y las reglas no cambian (los cambios se siguen rechazando);
al cambiar permisos (generales o de un asistente) o revocar, `prune_auto_at` apaga el guardado y el temporal donde
ya nadie tiene Completo o Solo lo marcado. Una regla «Permitir siempre» sigue anotándose como regla. Cada acción aceptada así lleva en el
registro `auto: true` (y `autoDanger` si era peligrosa o con sudo) y `approvedBy` «automático (…)»; la
interfaz la marca «automático» en la actividad y avisa con un toast si era peligrosa. Comandos
`mcp_auto_list`, `mcp_set_auto`, `mcp_auto_off_all` y evento `mcp://auto` (lista `AutoState`), que alimenta el
indicador «Automático» de la barra de pestañas (un clic lo apaga en todos los servidores). El diálogo de
permiso también ofrece activarlo y, si el modo cubre la petición, la permite en ese momento.

**sudo en los comandos del asistente** (`snippets/sudo.rs`, que `mcp::sudo` reexporta; `features/mcp/sudoAsk.ts`)

Sin terminal, sudo no puede preguntar la contraseña. Si `run_command` lleva `sudo` (la misma regla que lo
marca como peligroso, `policy::uses_sudo`) o `run_catalog_command` ejecuta un comando marcado «sudo»,
después de que lo apruebes (se pregunta siempre, salvo con «Aceptar automáticamente: todo»):

1. El motor pide la contraseña a la interfaz (`mcp://ui-request` de tipo `sudo`). La interfaz mira los
   privilegios de la conexión (root o sudo sin contraseña → se ejecuta tal cual) y la busca como los paneles,
   según el ajuste del servidor (`ask`, `login` o `saved`): `obtainSudoPassword` (en memoria → guardada → otra
   pestaña del mismo servidor) y, si no hay, el diálogo de siempre (`SudoDialog`). Queda en memoria de esa
   conexión: es la misma caché que la de Administración, así que se pide como mucho una vez por conexión.
   Con el modo automático no cambia nada: si ya está en memoria o guardada no se muestra nada; si no hay
   ninguna, el diálogo aparece una vez (con la opción de guardarla).
2. El motor ejecuta un envoltorio POSIX con la contraseña en la primera línea de stdin (nunca en la línea de
   comandos). El envoltorio la comprueba una vez con `sudo -k -S -v` (si es incorrecta sale en seguida, con un
   solo intento fallido); crea una carpeta temporal 0700 (mktemp, primero en tmpfs, que permita ejecutar) con
   un FIFO, un ayudante askpass y un `sudo` de paso que llama al de verdad con `-A`, y la pone delante en
   PATH. Un proceso hijo escribe la contraseña en el FIFO cada vez que el askpass la lee: no queda en ningún
   archivo ni en el entorno o las variables del comando. Así funcionan `sudo a && sudo b`,
   `echo x | sudo tee /etc/y` (el stdin del comando no se toca), `sudo bash -c '…'`, `xargs sudo`…
   (cada sudo sin terminal vuelve a autenticarse; no hace falta compartir la marca de tiempo). Al terminar,
   cancelar o vencer el tiempo, se detiene el escritor y se borra la carpeta. Un `sudo` con ruta absoluta
   (`/usr/bin/sudo`) no pasa por PATH y no recibe la contraseña.
3. La salida se devuelve sin la contraseña (por si un comando la mostrara se cambia por `********`). Si sudo
   la rechaza: error «Contraseña de sudo incorrecta», la interfaz la olvida y la guardada queda como
   rechazada (`sudoRejectedNotified`, estado «rejected»); la próxima vez se pide. El registro solo guarda el
   comando del asistente y «(con sudo)».

**Herramientas**

| Herramientas | Permiso |
|--------------|---------|
| `list_servers`, `list_projects`, `list_sessions`, `list_catalog`, `transfer_status` | Lectura (pasa sola) |
| `list_dir`, `stat`, `read_file`, `list_ports`, `list_sites`, `list_containers`, `get_infra_map`, `get_db_schema` (`mcp/core/db_schema.rs`; lo lee la interfaz: `features/databases/mcp.ts`) | Lectura (pasa sola) |
| `get_vuln_report` (último informe del escáner, resumido), `get_audit_report` (última auditoría) | Lectura (pasa sola, también en Solo lectura) |
| `connect`, `download`, `scan_vulnerabilities` (análisis sin sudo, 600 s por defecto, cancelable), `run_audit` (auditoría sin sudo) | Pregunta, con «Permitir siempre»; también en Solo lectura |
| `run_command`, `run_catalog_command` (los 📊 pasan solos; con sudo, SSHorus pone la contraseña), `write_file`, `upload` | Pregunta; en Solo lectura, rechazado |
| `run_with_password` (`mcp/core/password_run.rs` + `mcp/pty_run.rs`: programa en un PTY sin eco; SSHorus escribe la contraseña elegida en tu diálogo cuando lo pide y la tapa en la salida; nunca automático) | Pregunta siempre (diálogo propio); en Solo lectura, rechazado |
| `request_sudo_password` (apagado por defecto: sin el ajuste ni se anuncia; si está encendido, entrega la contraseña de sudo tras un diálogo propio), `reboot_server` (`mcp/core/reboot.rs`: avisa a `ssh/reboot_wait.rs` y reinicia con sudo) | Pregunta siempre (sin «Permitir siempre» en `reboot_server`); en Solo lectura, rechazado |
| `get_deploy_guide` (la receta de despliegue), `check_dns`, `deploy_status` (`mcp/core/deploy.rs`) | Lectura (pasa sola, también en Solo lectura) |
| `create_app_user`, `deploy_app` (`mcp/core/deploy_change.rs`: script como root con sudo; en «Solo lo marcado», «Usuarios: crear» o «Contenedores»/«Servicios») | Pregunta siempre (usa sudo); en Solo lectura, rechazado |

Lo peligroso pregunta siempre, sin «Permitir siempre». Detalle y límites de cada una en
[el historial de pendientes](historial/PENDIENTES-historial.md#herramientas).

**Desplegar con la IA** (`mcp/deploy/`, lógica pura; `mcp/core/deploy.rs` y `deploy_change.rs`)

La IA lee la receta (`deploy/guide.rs`) y la sigue con herramientas de alto nivel en vez de improvisar comandos con
sudo. `check` valida todo lo que manda (nombres, imagen, dominio, puertos, variables, volúmenes, rutas) y cada valor
va citado en el script. `create_app_user` (`user_script.rs`) crea un usuario sin contraseña ni sudo, con linger,
subuid/subgid y `~/apps`. `deploy_app` (`app_script.rs`) ejecuta como root lo mínimo (comprobar systemd, el usuario
y Podman, linger y esperar a su systemd) y lo demás como el usuario de la app con `runuser` y su
`XDG_RUNTIME_DIR`: copiar lo subido (lee con `tar` el usuario conectado, `$SUDO_USER`, y escribe el de la app: así un
enlace no sirve para leer ni escribir fuera), descargar, construir o cargar la imagen, el archivo de variables (600) y la unidad
`~/.config/systemd/user/<app>.service` (contenedor con `podman run --sdnotify=conmon --replace`, `-p 127.0.0.1:…` y
volúmenes `:Z`, o un programa con `WorkingDirectory=%h/apps/<app>`); al final, el estado y, si falla, los logs
(`journalctl _UID`). El sudo es el mismo de `run_command` (`exec_sudo_raw` de `core/elevation.rs`). `check_dns`
(`dns.rs`) y `deploy_status` (`status.rs`) solo leen, sin sudo, y devuelven un texto con ✓/⚠/✗ y qué hacer. Los
sitios web reutilizan las filas de la Biblioteca (`features/admin/webSites.ts`) por `run_catalog_command`.

## 16b. Escáner de vulnerabilidades (v0.5.0 · diagrama 17)

![Escáner de vulnerabilidades](arquitectura/17-vulnerabilidades.png)

Sub-pestaña **«Vulnerabilidades»** en Administración. Dice qué hay instalado (paquetes, kernel, sudo,
OpenSSH, nginx, Caddy, Podman, Docker, Node, Python, PHP, Java e imágenes de contenedores) y qué avisos
de seguridad le afectan, con gravedad, si tiene arreglo y el comando para actualizar (solo para copiar o
insertar en la terminal sin Enter). Detalle, pruebas y cambios respecto al diseño:
[el historial de pendientes, sección 10](historial/PENDIENTES-historial.md#10-escáner-de-vulnerabilidades--hecho-v050).

**Cómo va un análisis:**

1. La interfaz (`src/features/vulnscan/run.ts`) pide al motor el script de cada fase (`vulnscan_script`) y lo
   ejecuta en el servidor con `runScript`, cada uno con su `execId` (Cancelar lo detiene en el servidor):
   detectar (20 s) → inventario (60 s) → herramienta de la distro (300 s) → con sudo, usuarios con
   contenedores → listado de imágenes y una lectura por imagen (120–180 s). Las fases 1–3 van sin root.
2. Las salidas en bruto vuelven al motor con `vulnscan_analyze` (`src-tauri/src/vulnscan/`):
   - `parse/` las lee (rpm, dpkg, apk, dnf4/dnf5, debsecan, pro, zypper, Trivy);
   - `ecosystem.rs` elige el ecosistema de OSV de una lista fija (un ecosistema inválido tumba un lote);
   - `osv.rs` consulta `api.osv.dev` en lotes de 1000 con paginación, pide el detalle de cada aviso (8 a la
     vez, con reintentos) y lo guarda en la caché (`cache.rs`);
   - `analyze.rs` junta OSV, la distro y Trivy en **una fila por CVE, paquete fuente y objetivo**, y
     `severity.rs` pone la gravedad (distro → CVSS v2/v3/v4 → sin clasificar);
   - `store.rs` lo guarda en el historial. El progreso llega por el evento `vulnscan://progress`.
3. La interfaz pinta el resumen, la tabla (`VulnsTab.tsx`), el detalle (`VulnDetail.tsx`) y el historial.

**Fuentes (la lista sale de bases reales, nunca de una IA):**
- **OSV.dev** desde tu PC: solo ecosistema, nombre y versión de paquetes (cada informe guarda lo enviado
  para «ver qué se envía»). Debian, Ubuntu (y Ubuntu Pro), Alpine, Rocky, AlmaLinux y openSUSE; programas
  sin paquete de la distro por `Bitnami` y `Go`.
- **La herramienta de la distro**, en el servidor y sin root: `dnf updateinfo` / `dnf advisory`,
  `pro api u.pro.security.cves.v1`, `debsecan` (si está) y `zypper list-patches`. Fedora y RHEL solo
  con ella.
- **Trivy**, si el servidor ya lo tiene: para las imágenes del usuario conectado y de root, con una
  plantilla de una línea por hallazgo (el JSON pasa del límite de 2 MB del canal exec).

**Imágenes:** se lee su base de paquetes sin arrancar nada: `podman image mount` (dentro de
`podman unshare` si no eres root) y `rpm --dbpath` del anfitrión, o solo el `rpm` de la imagen sin red; en
Docker `docker create` + `docker cp`. Con sudo se entra como cada usuario con `runuser -u` / `sudo -u -H`
/ `su`. Cada hallazgo dice su imagen y qué contenedores la usan.

**IA opcional (`src-tauri/src/ai/`), solo para explicar** (Ajustes → IA para explicar informes; no es el
MCP: aquí SSHorus le pregunta a la IA): endpoint compatible con OpenAI. URL base y modelo en
`settings.json` (`ai`), token `ai-token` en la bóveda o el llavero (bloqueado = sin IA). HTTPS
obligatorio salvo `localhost`; sin redirecciones; el token solo va a la URL guardada. Antes de enviar se
muestra el texto exacto (el servidor se llama «servidor-1»; sin IP, usuarios, rutas, contenedores ni
secretos) y hay que confirmar. Los comandos que proponga nunca se ejecutan solos.

**Desde el servidor MCP:** `get_vuln_report` usa `vulnscan::store::latest_report(id)` (el último informe de
un servidor) y `scan_vulnerabilities` usa `vulnscan::scan::scan_session(sesión, opciones)` (un análisis
completo sin sudo desde el motor, con los mismos scripts y los ajustes del escáner). Al asistente le llega
un resumen (`mcp/vuln.rs`): recuento por gravedad, fuentes, avisos y los hallazgos más graves (20 por
defecto, máximo 100). El análisis pide permiso la primera vez, tiene tiempo límite y se puede detener.

## 16c. Auditar servidor

Sub-pestaña **«Auditoría»** en Administración (`components/Admin/audit/AuditTab.tsx`). Un botón revisa todo, sin
instalar nada, y da una nota.

1. `src/features/audit/run.ts` ejecuta con la elevación de Administración (`readElevated`; si sudo falla,
   sigue sin elevar): `AUDIT_SCRIPT` (`script.ts`, POSIX sh, una sección `@@` por tema), `PORTS_SCRIPT` y
   `WEB_SCRIPT` (los de Puertos y Sitios web), y lee el último informe del escáner (`vulnscan_latest`).
2. `checks.ts` convierte las salidas en comprobaciones `ok · warn · bad · info · skip`, cada una con una
   línea (`detail`, sin usuarios, IP ni rutas: es lo único que va a la IA), lo afectado (`items`) y el
   arreglo (`fix`: comando, si es peligroso, si es solo para copiar). Lo que necesita root y no se pudo
   leer queda en `skip`.
3. `score.ts`: cada comprobación tiene su nota («mal» 75 − 10·peso, «aviso» 90 − 3·peso); la categoría toma
   la peor y resta 4 por cada otro problema (mínimo 25: un solo grave la deja en ~45). La general es la
   media ponderada (con un «mal» de peso 3 no pasa de 75, C). `compare` marca qué mejoró o empeoró.
4. El motor solo guarda (`src-tauri/src/audit/`): `<config>/sshorus/audit/<idServidor>.json`, las 30
   últimas, 0600, se borra con el servidor. `export.ts` hace Markdown y HTML; `aiPayload.ts` el texto
   para «Explicar con IA».
5. **Arreglar** usa `PlanModal` (comando exacto, `runPlan` como root, historial de Administración); lo
   peligroso pide escribir «ARREGLAR». Nunca se arregla nada solo.
6. **MCP:** `get_audit_report` (lectura, sin conexión) y `run_audit` (pide permiso; la interfaz audita sin
   sudo por `ui_request("audit")` y lo guarda). Resumen en `mcp/server_audit.rs`.

7. **Contenedores de los usuarios** (con sudo): `userContainers.ts` lee la lista de usuarios con Podman propio
   (`loadStoreUsers`) y, con `readOwners` de Contenedores, un `podman inspect` como cada dueño (su HOME y su
   XDG_RUNTIME_DIR, o `/tmp/sshorus-run-<uid>`); `checksUserContainers.ts` da las comprobaciones `ctr.users.*` y
   escribe los arreglos como el dueño (`ownerLine`: `runuser -u U -- …` o `su`). Sin sudo, `ctr.users` queda en `skip`.
8. **«Auditar proyecto»** (`projectAuditJob.ts`): una tarea con un paso por servidor, como mucho 3 a la vez
   (`runPool` de `projectAudit.ts`, que también calcula la media y lo que más se repite). Usa la pestaña abierta o
   conecta sin diálogos (`ssh.connect`) y cierra esa conexión al acabar; sudo sin preguntar (pestaña, sin
   contraseña o guardada) y si no, sin sudo. Cada servidor guarda su informe como «Auditar servidor». El estado va en
   `projectStore.ts`; la interfaz en `components/ProjectAudit/` (montada en `App`), y «Abrir en Administración»
   pide la sub-pestaña con `nav.ts` (`useAuditNav`).

9. **Auditoría programada** (solo con la app abierta): `schedule.ts` (puro: cuándo toca, puesta al día de una sola
   vez, qué servidores entran, bloqueo y la nota de cómo fue), `scheduleStore.ts` (en `localStorage`,
   `sshorus.audit.schedule.v1`, y la comparación abierta), `scheduler.ts` (`initAuditSchedule` desde `App`: una vuelta
   cada 5 minutos y otra al desbloquear o al programar algo) y `scheduleJob.ts` (cargado con `import()`: una tarea con
   `auditServer` de «Auditar proyecto», 3 a la vez, sin el aviso «terminó»). `auditDiff.ts` compara con el informe
   anterior usando `compare`; si empeora, un aviso con «Ver» abre `components/ProjectAudit/AuditChangesDialog.tsx`
   (montado por `ProjectAuditHost`). El selector y su explicación, en `components/Admin/audit/AuditSchedule.tsx`.

Pruebas: `src/features/audit/audit.test.ts` (salidas reales de Rocky, Debian y Alpine en contenedores, y
un servidor con problemas), `userContainers.test.ts` (salida real de Podman), `projectAudit.test.ts`, `schedule.test.ts`,
`auditDiff.test.ts` y `src-tauri/src/audit/tests.rs`.

---

## 17. Seguridad

- **Contraseñas, frases, contraseñas de sudo guardadas y tokens** (GitHub, `mcp-token` del servidor MCP y
  `ai-token` de la IA que explica informes) en el llavero del sistema o, con PIN, en la bóveda
  cifrada (`vault.json`, AES-256-GCM con llave Argon2id del PIN de 6 dígitos y de una llave del equipo). Nunca en
  archivos sin cifrar ni en la interfaz.
- **Bloqueo con PIN** (opcional): el estado vive en el motor, que no entrega secretos mientras está
  bloqueado; todas las ventanas se tapan; al bloquear se borran de la memoria la llave, los secretos,
  el token en caché y las contraseñas de sudo. Esperas crecientes tras 5 PIN incorrectos.
- **Contraseña de sudo** en memoria, por conexión (y, si lo eliges, guardada como un secreto más
  del servidor, `<id>:sudo`); viaja siempre por stdin, nunca en la línea
  de comandos ni en el historial. El motor borra el búfer al terminar.
- **Historial por servidor:** solo en este equipo (no va a la copia en Gist). Lo escrito en la terminal se guarda
  solo si el usuario lo activa y nunca tras un aviso de contraseña, frase o código; antes de escribir, el motor tapa
  las contraseñas guardadas del servidor (las largas), las llaves con forma conocida y lo que sigue a `password=`,
  `--password`, `mysql -p`, `Bearer`, `usuario:clave@`… Ninguna herramienta del MCP lo lee.
- **Asistentes de IA (MCP)** apagados por defecto; solo `127.0.0.1` con token; permiso por servidor; los cambios
  piden tu aprobación y lo peligroso siempre; con SSHorus bloqueado no hacen nada; nunca reciben contraseñas.
  Un comando con sudo que apruebas se eleva con la contraseña de sudo de la conexión (la de la interfaz, o el
  diálogo), pero el asistente no la ve: va por stdin a un envoltorio que se la da a sudo por un askpass
  temporal (FIFO, sin archivos con la contraseña), no aparece en la respuesta (se tapa si un comando la
  muestra), ni en la línea de comandos remota, ni en el registro. Límite: un comando aprobado se ejecuta como
  tu usuario y, con sudo, como root; uno escrito a propósito para robarla (leyendo el FIFO mientras corre)
  podría hacerlo, por eso los comandos con sudo piden tu aprobación siempre: revísalos.
- **Cuenta de Claude Code en un servidor** (botón del robot de la terminal SSH; interfaz en
  `components/Terminal/ClaudeVps*.tsx`, lógica sin secretos en `features/claudeVps/`, lo que recibe el secreto en
  `localterm/claude_vps/`). Flujo: la interfaz lee el estado del servidor (usuario, `claude`, qué puso SSHorus)
  con un script sin secretos; el usuario elige **Llave de acceso** (la de `claude setup-token`, que crea en una
  terminal local y pega en un campo de contraseña) o **Copiar mi sesión**; el motor la envía y la interfaz escribe
  en la terminal solo el comando para abrir `claude` (con la llave, `. "$HOME/.config/sshorus/claude-env.sh"`,
  que la lee del archivo). Cómo viaja: con **Copiar mi sesión** el motor lee `~/.claude/.credentials.json` del PC
  en ese momento (nunca pasa por la interfaz), se queda solo con `claudeAiOauth` (los tokens de MCP del PC no
  viajan), y la manda; la llave pegada va de la interfaz al motor, que comprueba su forma. Las dos van en
  `Zeroizing` (se pisan con ceros) por la **entrada estándar de un canal exec** de la sesión abierta, detrás de un
  script fijo del motor que la escribe con `cat` en un archivo 0600 (`umask 077`, temporal y `mv`): nunca en la
  línea de comandos remota, el entorno de ese canal, archivos temporales del PC, registros ni errores (el error
  solo lleva una línea de stderr que no parezca un secreto). Ni el MCP ni otra IA tienen herramienta para esto.
  En el servidor: `~/.claude/.credentials.json` (y la marca `~/.config/sshorus/claude-session`; la sesión que
  hubiera se guarda en `~/.config/sshorus/claude-credentials-antes.json` y se repone al quitar) o
  `~/.config/sshorus/claude-token` + `claude-env.sh` y una línea marcada en los archivos de inicio de la shell.
  **Quitar mi cuenta de este servidor** borra exactamente eso. Límite: quien sea root en el servidor, o pueda
  ejecutar comandos como ese usuario, puede leerla.
- **Verificación de huella** del servidor con `~/.ssh/known_hosts`, igual que `ssh`.
- **Antes de cambiar algo como root** se muestra el comando exacto (Plan) y lo peligroso pide confirmación escrita.
- **Permisos de Tauri (capabilities):** la interfaz solo puede llamar a los comandos definidos; las
  ventanas de editor aparte (`editor-*`) tienen su propia capability.
- **CSP** activa: la ventana no carga scripts externos ni se conecta a internet. Las peticiones a
  GitHub las hace el motor, y solo a hosts de GitHub.
- **Archivos de configuración** con escritura atómica, permisos 0600/0700 en Unix y copia `.bak` si se dañan.
- **El editor guarda de forma atómica** (archivo temporal + renombrar).
- **Gist de sincronización** cifrado en tu PC antes de subirlo.
- **Actualizaciones** verificadas con firma antes de instalarse.

---

## 18. Plan por fases

| Fase | Qué se construye | Estado |
|------|------------------|--------|
| 0–8 | Proyecto, SSH con huellas, terminal, explorador, transferencias masivas, servidores y proyectos, editor, temas y ajustes, reconexión | Hecho |
| 9 | Biblioteca de comandos ([detalle](historial/PENDIENTES-historial.md#1-biblioteca-de-comandos)) | Hecho |
| 9b | Exportar e importar con `~/.ssh/config` ([detalle](historial/PENDIENTES-historial.md#5-exportar-servidores-a-sshconfig)) | Hecho |
| 10 | Servidor MCP para asistentes de IA ([detalle](historial/PENDIENTES-historial.md#3-servidor-mcp-conectar-asistentes-de-ia)) | Hecho (v0.5.0); falta probar con Claude Code y Claude Desktop reales |
| 11 | Optimización y rendimiento, panel de diagnóstico ([detalle](historial/PENDIENTES-historial.md#81-optimización--rendimiento)) | Hecho; falta medir en la app real |
| 12 | Administración: usuarios, grupos, sesiones, puertos y sitios web ([detalle](historial/PENDIENTES-historial.md#82-gestión-del-servidor-usuarios-y-grupos)) | Hecho; servicios, firewall y paquetes pendientes |
| 13 | Monitor en vivo con alertas ([detalle](historial/PENDIENTES-historial.md#83-monitoreo-en-vivo)) | Hecho |
| 14 | Túneles local, remoto y SOCKS ([detalle](historial/PENDIENTES-historial.md#84-túneles-port-forwarding)) | Hecho |
| 15 | Versiones, actualizaciones automáticas e instaladores para Linux, Windows y macOS ([detalle](historial/PENDIENTES-historial.md#85-versiones-y-actualizaciones)) | Hecho |
| 16 | Ejecutar en varios servidores a la vez ([detalle](historial/PENDIENTES-historial.md#86-ejecutar-en-varios-servidores-a-la-vez)) | Hecho |
| 17 | GitHub: Actions y cuenta en la app ([detalle](historial/PENDIENTES-historial.md#9-github)) | Hecho |
| 18 | Contenedores Podman / Docker | Hecho |
| 19 | Arrastrar al escritorio | Hecho; falta probar en Windows real y compilar en macOS |
| 20 | Terminales persistentes con tmux (ver sección 15) | Hecho |
| 21 | PIN, bóveda de contraseñas y bloqueo (ver sección 14) | Hecho |
| 22 | Escáner de vulnerabilidades (ver sección 16b, [detalle](historial/PENDIENTES-historial.md#10-escáner-de-vulnerabilidades--hecho-v050)) | Hecho (v0.5.0); falta probar Docker real y otros usuarios con systemd |

---

## 19. Comandos útiles

```bash
npm run tauri dev      # Abrir la app en modo desarrollo (se recarga sola)
npm run tauri build    # Generar instaladores en src-tauri/target/release/bundle/
npm test               # Pruebas de la interfaz (todas las src/**/*.test.ts)
npm test -- sidebar    # Solo las que tengan «sidebar» en la ruta
npm run lint           # ESLint (0 errores y 0 avisos)
npm run check          # ESLint, ciclos entre carpetas, tope de 500 líneas y pruebas (como la CI)
```

### Editar los diagramas

Cada diagrama es un SVG escrito a mano (los iconos van dentro de cada archivo, sin dependencias).
Después de editarlo, genera el PNG con Inkscape y revísalo:

```bash
inkscape docs/arquitectura/NN-nombre.svg --export-type=png --export-filename=docs/arquitectura/NN-nombre.png
```
