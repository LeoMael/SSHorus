// Scripts de pm2: buscar quién lo usa (daemons en marcha y carpetas ~/.pm2), leer las apps de un usuario
// (ya como él) y los comandos de pm2 como su dueño. Nunca se arranca pm2 por leer: `pm2 jlist` solo se
// pide si su daemon ya está en marcha (si no, se lee la lista guardada). Funciones puras.
import { shQuote, shQuoteMinimal as q } from "../../lib/remote";
import { pm2GuardScript, READ_LIST_JS, type Pm2Expect } from "./pm2Guard";
import type { Pm2Target } from "./types";

/** Mismas reglas que los usuarios de Contenedores (`validOwnerUser`). */
export const USER_RE = /^[A-Za-z0-9_.][A-Za-z0-9_.-]{0,31}$/;
/** Ruta absoluta sin espacios ni caracteres raros (rutas de pm2, node, HOME y PM2_HOME). */
export const PATH_RE = /^\/[A-Za-z0-9._@+/-]{0,300}$/;

/**
 * Pasa `pm2 jlist` (o dump.pm2) a una línea JSON por app con solo lo que se enseña: el entorno de cada
 * app (donde suele haber contraseñas) no sale del servidor. Funciona con Node viejo (sin `??`).
 */
export const PROJECT_JS = [
  READ_LIST_JS('console.log("@@bad")'),
  "if(!Array.isArray(l))return;",
  "for(const a of l){const e=a.pm2_env||a,m=a.monit||{},v=e.env||{};",
  "console.log(JSON.stringify({id:d(a.pm_id,d(e.pm_id,null)),name:d(a.name,e.name),pid:d(a.pid,null),status:d(e.status,null),",
  "restarts:d(e.restart_time,0),unstable:d(e.unstable_restarts,0),uptime:d(e.pm_uptime,null),cpu:d(m.cpu,null),mem:d(m.memory,null),",
  "cwd:d(e.pm_cwd,null),mode:d(e.exec_mode,null),script:d(e.pm_exec_path,null),ns:d(e.namespace,null),port:d(e.PORT,d(v.PORT,null))}))}})",
].join("");

/** Secciones: @@me · @@daemons («pid|usuario|cmdline») · @@users («nombre|uid|home|tiene ~/.pm2») · @@end. */
export const PM2_DISCOVER_SCRIPT = [
  "echo @@me; id -un",
  "echo @@daemons",
  "grep -l 'God Daemon' /proc/[0-9]*/cmdline 2>/dev/null | while read -r f; do",
  "  d=${f%/cmdline}; c=$(cat \"$f\" 2>/dev/null | tr '\\0' ' ' | cut -c1-300)",
  "  case \"$c\" in 'PM2 v'*) echo \"${d#/proc/}|$(stat -c %U \"$d\" 2>/dev/null)|$c\";; esac",
  "done",
  "echo @@users",
  "{ getent passwd 2>/dev/null || cat /etc/passwd; } | awk -F: '$3==0 || ($3>=1000 && $3<60000) {print $1\"|\"$3\"|\"$6}' | while IFS='|' read -r n u h; do",
  '  d=0; [ -d "$h/.pm2" ] && d=1; echo "$n|$u|$h|$d"',
  "done",
  "echo @@end",
].join("\n");

/**
 * Lo que se ejecuta ya como el usuario: dónde está pm2, si su daemon está en marcha, si arranca con el
 * servidor (servicio `pm2-<usuario>`), sus apps y los puertos TCP de sus procesos.
 * Secciones: @@info («clave=valor») · @@apps o @@saved (JSON por línea) · @@ss · @@end.
 */
export function pm2UserScript(home: string, pm2Home: string): string {
  if (!PATH_RE.test(home) || !PATH_RE.test(pm2Home)) throw new Error("Ruta de pm2 no válida");
  return [
    `HOME=${shQuote(home)}; PM2_HOME=${shQuote(pm2Home)}; export HOME PM2_HOME`,
    "PATH=$PATH:/usr/local/bin:/usr/bin:/bin; export PATH",
    `J=${shQuote(PROJECT_JS)}`,
    'H=$PM2_HOME; D=$(cat "$H/pm2.pid" 2>/dev/null); R=',
    "case \"$D\" in ''|*[!0-9]*) D=;; *) grep -q 'God Daemon' /proc/$D/cmdline 2>/dev/null && R=1 || D=;; esac",
    'N=; [ -n "$R" ] && N=$(readlink /proc/$D/exe 2>/dev/null); F=; [ -n "$N" ] && F=${N%/*}/pm2',
    "P=",
    'for c in "$F" "$(command -v pm2 2>/dev/null)" "$HOME"/.nvm/versions/node/*/bin/pm2 "$HOME"/.npm-global/bin/pm2 "$HOME"/.local/bin/pm2 "$HOME"/.volta/bin/pm2 "$HOME"/.bun/bin/pm2 /usr/local/bin/pm2 /usr/bin/pm2; do',
    '  [ -n "$c" ] && [ -x "$c" ] && { P=$c; break; }',
    "done",
    '[ -n "$N" ] && [ -x "$N" ] || N=',
    '[ -z "$N" ] && [ -n "$P" ] && [ -x "${P%/*}/node" ] && N=${P%/*}/node',
    '[ -z "$N" ] && N=$(command -v node 2>/dev/null)',
    "S=unknown; if command -v systemctl >/dev/null 2>&1 && [ -d /run/systemd/system ]; then S=$(systemctl is-enabled \"pm2-$(id -un).service\" 2>/dev/null); fi",
    "echo @@info",
    'echo "running=$R"; echo "daemon=$D"; echo "pm2=$P"; echo "node=$N"; echo "startup=$S"',
    'M=; [ -f "$H/dump.pm2" ] && M=1; echo "dump=$M"',
    "T=; command -v timeout >/dev/null 2>&1 && T='timeout 20'",
    'if [ -n "$P" ] && [ -n "$N" ]; then',
    '  if [ -n "$R" ]; then echo @@apps; PATH="${N%/*}:$PATH" $T "$P" jlist 2>/dev/null | "$N" -e "$J"',
    '  elif [ -n "$M" ]; then echo @@saved; "$N" -e "$J" <"$H/dump.pm2"; fi',
    "fi",
    "echo @@ss; ss -tlnp 2>/dev/null",
    "echo @@end",
  ].join("\n");
}

/** Ejecuta `inner` como `user`, ya siendo root (`runuser`, o `su` si no lo hay). */
export function asUserScript(user: string, inner: string): string {
  if (!USER_RE.test(user)) throw new Error("Usuario no válido");
  const u = q(user);
  return `if command -v runuser >/dev/null 2>&1; then runuser -u ${u} -- sh -c ${shQuote(inner)}; else su -s /bin/sh ${u} -c ${shQuote(inner)}; fi`;
}

/** El comando de pm2 tal cual (con su PM2_HOME y node en el PATH), ya como su dueño. */
function pm2Command(t: Pm2Target, args: string[]): string {
  const path = t.nodeDir ? `PATH=${q(t.nodeDir)}:$PATH ` : "";
  return `HOME=${q(t.home)} PM2_HOME=${q(t.pm2Home)} ${path}${q(t.pm2)} ${args.map(q).join(" ")}`;
}

export interface Pm2Line {
  /** Lo que se ejecuta. */
  script: string;
  /** Lo mismo sin la comprobación previa, para enseñarlo entero. */
  exact: string;
  /** Para enseñarlo antes de confirmar («runuser -u ana -- pm2 stop 3»). */
  show: string;
  /** Hace falta root: es de otro usuario. */
  root: boolean;
}

/**
 * Comandos de pm2 como el dueño de las apps: los tuyos tal cual; los de otro usuario, entrando como él
 * (root también, siempre con sudo explícito: nunca se toca el pm2 de root sin él). Con `expect`, antes se
 * comprueba en el servidor que esos números siguen siendo esas apps; si no, no se ejecuta nada.
 */
export function pm2Lines(t: Pm2Target, cmds: string[][], expect: Pm2Expect[] = []): Pm2Line {
  const inner = cmds.map((a) => pm2Command(t, a)).join(" && ");
  const guarded = expect.length ? `${pm2GuardScript(t, expect)}\n${inner}` : inner;
  const short = cmds.map((a) => `pm2 ${a.map(q).join(" ")}`).join(" && ");
  if (t.self) return { script: guarded, exact: inner, show: short, root: false };
  if (t.user === "root") return { script: guarded, exact: inner, show: `${short} (como root)`, root: true };
  return {
    script: asUserScript(t.user, guarded),
    exact: asUserScript(t.user, inner),
    show: `runuser -u ${q(t.user)} -- sh -c ${shQuote(short)}`,
    root: true,
  };
}

/** Las últimas líneas del registro de una app (no se queda siguiendo). */
export function pm2LogsArgs(id: number, lines = 200): string[] {
  return ["logs", String(id), "--lines", String(Math.max(1, Math.floor(lines))), "--nostream"];
}

/** El comando que imprime `pm2 startup` (como root, para que pm2 arranque con el servidor), para enseñarlo. */
export function startupCommand(t: Pm2Target): string {
  const path = t.nodeDir ? `env PATH=$PATH:${q(t.nodeDir)} ` : "";
  const sudo = t.self && t.user === "root" ? "" : "sudo ";
  return `${sudo}${path}${q(t.pm2)} startup systemd -u ${q(t.user)} --hp ${q(t.home)}`;
}
