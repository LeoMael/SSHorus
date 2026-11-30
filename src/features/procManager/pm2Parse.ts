// Lectura de pm2: quién lo usa (daemons y carpetas ~/.pm2), las apps de un usuario (la proyección de
// `pm2 jlist` o de dump.pm2) y sus puertos (`ss -tlnp`). Funciones puras.
import { splitSections } from "../../lib/remote";
import { appKey } from "./pm2Guard";
import { PATH_RE, USER_RE } from "./pm2Script";
import type { Pm2App, Pm2Install, Pm2Startup, Pm2Status, Pm2Target, Pm2User } from "./types";

export interface Pm2Daemon {
  pid: number;
  user: string;
  /** PM2_HOME que dice su línea de comandos («PM2 v5.4.3: God Daemon (/home/ana/.pm2)»); null = no lo dice (~/.pm2). */
  home: string | null;
}

export interface Pm2Candidate {
  name: string;
  uid: number;
  home: string;
  /** PM2_HOME (el del daemon o ~/.pm2). */
  pm2Home: string;
  daemon: number | null;
}

export interface Pm2Discovery {
  me: string | null;
  /** Usuarios con pm2 (daemon en marcha o carpeta ~/.pm2); uno con varios daemons sale una vez por carpeta. */
  users: Pm2Candidate[];
}

const DAEMON_RE = /^PM2 v[\w.-]+: God Daemon(?: \((.*)\))?$/;

export function parseDiscovery(stdout: string): Pm2Discovery {
  const s = splitSections(stdout);
  const me = (s.get("me") ?? [])[0]?.trim() || null;
  const daemons: Pm2Daemon[] = [];
  for (const line of s.get("daemons") ?? []) {
    const [pid, user = "", ...rest] = line.split("|");
    const m = DAEMON_RE.exec(rest.join("|").trim());
    if (!/^\d+$/.test(pid) || !m || !USER_RE.test(user)) continue;
    // Una carpeta rara no se usa (ni se cambia por ~/.pm2: sería otro pm2).
    if (m[1] !== undefined && !PATH_RE.test(m[1])) continue;
    daemons.push({ pid: Number(pid), user, home: m[1] ?? null });
  }
  const users: Pm2Candidate[] = [];
  for (const line of s.get("users") ?? []) {
    const [name, uidS, home = "", dir] = line.split("|");
    if (!USER_RE.test(name) || !/^\d+$/.test(uidS) || !PATH_RE.test(home)) continue;
    if (users.some((u) => u.name === name)) continue;
    const own = `${home.replace(/\/$/, "")}/.pm2`;
    const homes = new Map<string, number | null>();
    for (const d of daemons) if (d.user === name && !homes.has(d.home ?? own)) homes.set(d.home ?? own, d.pid);
    if (!homes.size && dir === "1") homes.set(own, null);
    for (const [pm2Home, daemon] of homes) users.push({ name, uid: Number(uidS), home, pm2Home, daemon });
  }
  return { me, users };
}

/**
 * El usuario conectado. Con sudo, el `id -un` del script dice root (no es él), así que manda el que ya
 * conoce la interfaz; si no se sabe, ninguno es «tuyo» y todo va con sudo.
 */
export function connectedUser(known: string | null, elevated: boolean, scriptUser: string | null): string | null {
  return known ?? (elevated ? null : scriptUser);
}

const STATUS: Record<string, Pm2Status> = {
  online: "online",
  stopped: "stopped",
  errored: "errored",
  launching: "launching",
  "waiting restart": "launching",
  "one-launch-status": "launching",
  stopping: "stopping",
};

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);

function parseApp(line: string, saved: boolean): Pm2App | null {
  let o: Record<string, unknown> | null;
  try {
    o = JSON.parse(line) as Record<string, unknown> | null;
  } catch {
    return null;
  }
  if (!o || typeof o !== "object") return null;
  const name = str(o.name);
  if (!name) return null;
  const raw = str(o.status) ?? "";
  const id = num(o.id);
  const port = Number(o.port);
  const mode = o.mode === "cluster_mode" ? "cluster" : o.mode === "fork_mode" ? "fork" : null;
  return {
    id: id !== null && Number.isInteger(id) && id >= 0 ? id : null,
    name,
    pid: num(o.pid) || null,
    status: saved ? "saved" : (STATUS[raw] ?? "other"),
    rawStatus: saved ? "guardada" : raw,
    restarts: num(o.restarts) ?? 0,
    unstable: num(o.unstable) ?? 0,
    uptime: num(o.uptime),
    cpu: num(o.cpu),
    memory: num(o.mem),
    cwd: str(o.cwd),
    mode,
    script: str(o.script),
    namespace: str(o.ns),
    ports: [],
    envPort: Number.isInteger(port) && port > 0 && port < 65536 ? port : null,
  };
}

/** `ss -tlnp` → PID → puertos TCP en escucha. */
export function listenByPid(lines: string[]): Map<number, number[]> {
  const out = new Map<number, number[]>();
  for (const line of lines) {
    const f = line.trim().split(/\s+/);
    const i = f.indexOf("LISTEN");
    const port = /:(\d+)$/.exec(f[i + 3] ?? "");
    if (i < 0 || !port) continue;
    for (const m of line.matchAll(/pid=(\d+)/g)) {
      const list = out.get(Number(m[1])) ?? [];
      if (!list.includes(Number(port[1]))) list.push(Number(port[1]));
      out.set(Number(m[1]), list);
    }
  }
  return out;
}

/**
 * Los puertos de cada app: los de su PID y, en modo cluster (el puerto lo tiene el daemon), los del
 * daemon si solo hay una app en cluster o si su variable PORT coincide.
 */
export function assignPorts(apps: Pm2App[], listen: Map<number, number[]>, daemon: number | null): void {
  const cluster = apps.filter((a) => a.mode === "cluster");
  const clusterApps = new Set(cluster.map(appKey));
  const daemonPorts = daemon ? (listen.get(daemon) ?? []) : [];
  for (const a of apps) {
    const own = a.pid ? (listen.get(a.pid) ?? []) : [];
    let viaDaemon: number[] = [];
    if (a.mode === "cluster" && a.status === "online") {
      viaDaemon = clusterApps.size === 1 ? daemonPorts : daemonPorts.filter((p) => p === a.envPort);
    }
    a.ports = [...new Set([...own, ...viaDaemon])].sort((x, y) => x - y);
  }
}

const STARTUP: Record<string, Pm2Startup> = { enabled: "enabled", disabled: "disabled", masked: "disabled", linked: "disabled", unknown: "unknown" };

/** La salida de `pm2UserScript` para un usuario ya buscado. */
export function parsePm2User(stdout: string, c: Pm2Candidate): Pm2User {
  const s = splitSections(stdout);
  const base = { user: c.name, uid: c.uid, home: c.home, pm2Home: c.pm2Home, daemon: c.daemon };
  if (!s.has("end")) return { ...base, install: null, apps: [], saved: false, error: "No se pudo leer pm2" };
  const kv = new Map<string, string>();
  for (const line of s.get("info") ?? []) {
    const i = line.indexOf("=");
    if (i > 0) kv.set(line.slice(0, i), line.slice(i + 1).trim());
  }
  const path = (k: string) => {
    const v = kv.get(k) ?? "";
    return PATH_RE.test(v) ? v : null;
  };
  const node = path("node");
  const daemon = kv.get("running") === "1" && /^\d+$/.test(kv.get("daemon") ?? "") ? Number(kv.get("daemon")) : null;
  const install: Pm2Install = {
    pm2: path("pm2"),
    nodeDir: node ? node.replace(/\/[^/]+$/, "") || "/" : null,
    home: c.pm2Home,
    daemon,
    dump: kv.get("dump") === "1",
    startup: STARTUP[kv.get("startup") ?? ""] ?? (kv.get("startup") === "" || kv.get("startup") === "not-found" ? "missing" : "unknown"),
  };
  const saved = s.has("saved");
  const lines = s.get(saved ? "saved" : "apps") ?? [];
  const apps = lines.map((l) => parseApp(l, saved)).filter((a): a is Pm2App => a !== null);
  assignPorts(apps, listenByPid(s.get("ss") ?? []), daemon);
  let error: string | null = null;
  if (s.has("bad") || (lines.length && !apps.length)) error = "pm2 respondió algo que no se entiende";
  else if (!install.pm2 && (daemon || install.dump)) error = "pm2 está en uso, pero no se encontró el programa pm2 en su PATH";
  else if (install.pm2 && !node) error = "No se encontró node para este pm2";
  return { ...base, install, apps, saved, error };
}

/** Con quién y cómo ejecutar pm2 para este usuario (null si no se encontró pm2). */
export function pm2Target(u: Pm2User, me: string | null): Pm2Target | null {
  const i = u.install;
  if (!i?.pm2) return null;
  return { user: u.user, uid: u.uid, home: u.home, pm2Home: i.home, pm2: i.pm2, nodeDir: i.nodeDir, self: u.user === me };
}

/** Todas las copias de la app (en modo cluster hay una por instancia); otra con el mismo nombre no cuenta. */
export function appIds(apps: Pm2App[], app: Pm2App): number[] {
  const key = appKey(app);
  return apps.filter((a) => appKey(a) === key && a.id !== null).map((a) => a.id!);
}

const ANSI_RE = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*[A-Za-z]`, "g");

/** Quita los colores de la terminal (pm2 los pone en sus registros). */
export function stripAnsi(s: string): string {
  return s.replace(ANSI_RE, "");
}
