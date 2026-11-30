// Quién lanzó un programa que escucha: pm2 (Node), una sesión de screen o tmux, o nohup / a mano desde
// una sesión. Se lee en el script de Puertos (por cada PID) y se cuenta en Puertos, el mapa y «Cerrar
// puerto». Funciones puras.

export type Launcher =
  /**
   * Lo vigila pm2: si se termina, pm2 lo vuelve a arrancar. `daemon`: PID del «God Daemon»; `cluster`:
   * el puerto lo tiene el propio daemon (modo cluster: reparte las conexiones entre sus copias).
   * `app` y `pmId` salen de su entorno (solo se leen como su dueño o con sudo).
   */
  | { kind: "pm2"; daemon: number; home: string | null; app: string | null; pmId: number | null; cluster: boolean }
  /** Corre dentro de una sesión de screen o tmux (`pid`: el de screen/tmux). */
  | { kind: "screen" | "tmux"; pid: number; session: string | null }
  /** Lanzado a mano desde una sesión: con nohup (`sure`) o suelto (`&`, `disown`). Nada lo vuelve a arrancar. */
  | { kind: "nohup"; sure: boolean };

/**
 * Líneas del bucle `for p in …` de @@procs (Puertos). Dejan en variables lo que se añade a cada línea con
 * `LAUNCHER_FIELDS`: PID y nombre del padre, si ignora SIGHUP o escribe en nohup.out, `pm_id` y `name`
 * de su entorno (lo que pone pm2; sin permiso no se ve) y el primer antepasado que sea pm2, screen o tmux.
 */
export const LAUNCHER_SH = [
  "  pp=$(awk '/^PPid:/{print $2}' /proc/$p/status 2>/dev/null); pc=$(cat /proc/$pp/comm 2>/dev/null | tr -d '|')",
  "  h=0; case $(awk '/^SigIgn:/{print substr($2,length($2))}' /proc/$p/status 2>/dev/null) in [13579bdfBDF]) h=1;; esac",
  "  case $(readlink /proc/$p/fd/1 2>/dev/null) in */nohup.out) h=1;; esac",
  // Los saltos de línea de una variable no cuentan como otra variable (y dejan un nombre no válido).
  "  e=$(cat /proc/$p/environ 2>/dev/null | tr '\\n\\0' '\\001\\n' | grep -E '^(pm_id|name)='); n=",
  "  i=$(printf '%s\\n' \"$e\" | sed -n 's/^pm_id=//p' | head -n1); [ -n \"$i\" ] && n=$(printf '%s\\n' \"$e\" | sed -n 's/^name=//p' | head -n1 | tr -d '|')",
  "  a=$p; l=; k=0",
  '  while [ $k -lt 6 ] && [ "${a:-0}" -gt 1 ] 2>/dev/null; do',
  "    x=$(cat /proc/$a/cmdline 2>/dev/null | tr '\\0\\n' '  ' | cut -c1-200)",
  '    case "$x" in "PM2 v"*"God Daemon"*) l="$a $x"; break;; esac',
  // El nombre del programa, entero: «screenshot-api» o «vim /etc/tmux» no son screen ni tmux.
  '    w=${x%% *}; w=${w##*/}; case "$w" in SCREEN|screen|tmux|tmux:) l="$a $x"; break;; esac',
  "    a=$(awk '/^PPid:/{print $2}' /proc/$a/status 2>/dev/null); k=$((k+1))",
  "  done",
];

/** Lo que se añade a la línea «pid|usuario|cgroup|ámbito» de cada PID (el lanzador va al final: puede llevar «|»). */
export const LAUNCHER_FIELDS = "|$pp|$pc|$h|$i|$n|$l";

const PM2_RE = /^PM2 v[\w.-]+: God Daemon(?: \((.*)\))?$/;
const SESSION_RE = /^[\w.:@-]{1,64}$/;
/** Nombre de app de pm2 que se enseña (los comandos usan siempre su número). */
const APP_RE = /^[\p{L}\p{N} ._@:+/-]{1,100}$/u;

export function validAppName(s: string): boolean {
  return APP_RE.test(s) && s.trim() === s;
}

function session(cmd: string, re: RegExp): string | null {
  const m = re.exec(cmd);
  return m && SESSION_RE.test(m[1]) ? m[1] : null;
}

/**
 * Los campos de `LAUNCHER_FIELDS` (sin el «|» inicial, ya separados) → quién lo lanzó (null = nadie
 * especial: un servicio, un contenedor o un programa en primer plano). `cgroup`: el último
 * `*.service`/`*.scope` de /proc/<pid>/cgroup.
 */
export function parseLauncher(pid: number, fields: string[], cgroup: string): Launcher | null {
  const [ppid = "", parentComm = "", hup = "", pmId = "", pmName = "", ...rest] = fields;
  const m = /^(\d+) (.*)$/.exec(rest.join("|").trim());
  if (m) {
    const lp = Number(m[1]);
    const cmd = m[2].trim();
    const pm = PM2_RE.exec(cmd);
    if (pm) {
      const id = /^\d+$/.test(pmId) ? Number(pmId) : null;
      return { kind: "pm2", daemon: lp, home: pm[1] ?? null, app: id !== null && validAppName(pmName) ? pmName : null, pmId: id, cluster: lp === pid };
    }
    if (/^(\S*\/)?(screen|SCREEN)(\s|$)/.test(cmd)) return { kind: "screen", pid: lp, session: session(cmd, /\s-[A-Za-z]*S\s+(\S+)/) };
    if (/^(\S*\/)?tmux(:|\s|$)/.test(cmd)) return { kind: "tmux", pid: lp, session: session(cmd, /\s-s\s+(\S+)/) };
  }
  // Solo lo lanzado desde una sesión de usuario (sin systemd no hay cgroup): un servicio que ignore SIGHUP no cuenta.
  const fromSession = /^session-\w+\.scope$/.test(cgroup);
  if (hup === "1" && (fromSession || cgroup === "")) return { kind: "nohup", sure: true };
  if (fromSession && (ppid === "1" || parentComm === "systemd")) return { kind: "nohup", sure: false };
  return null;
}

/** «pm2: api», «tmux «web»», «nohup»… para Puertos y el mapa. */
export function launcherLabel(l: Launcher | null | undefined): string | null {
  if (!l) return null;
  switch (l.kind) {
    case "pm2":
      return `pm2: ${l.app ?? (l.cluster ? "modo cluster" : "app")}`;
    case "screen":
    case "tmux":
      return l.session ? `${l.kind} «${l.session}»` : l.kind;
    default:
      return l.sure ? "nohup" : "lanzado a mano";
  }
}

/** Dónde corre, en una frase corta («dentro de una sesión de tmux «web» de ana»). */
export function launcherWhere(l: Launcher, user: string | null): string {
  const of = user ? ` de ${user}` : "";
  switch (l.kind) {
    case "pm2":
      return `bajo pm2${of}${l.app ? ` (app «${l.app}»)` : ""}`;
    case "screen":
    case "tmux":
      return `dentro de una sesión de ${l.kind}${l.session ? ` «${l.session}»` : ""}${of}`;
    default:
      return l.sure ? `lanzado con nohup${user ? ` por ${user}` : ""}` : `lanzado a mano desde una sesión${of}, sin nada que lo vigile`;
  }
}
