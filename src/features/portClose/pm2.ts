// «Cerrar puerto» de una app de pm2: cuál es (por su daemon y su PID, su número y nombre o, en modo
// cluster, sus puertos), por qué `kill` no sirve y los comandos de pm2 como su dueño. Si no se puede
// asegurar cuál es, no se ofrece parar nada. Funciones puras.
import type { ListenPort } from "../admin/ports";
import { appIds, appKey, expectApps, pm2Lines, pm2Target, type Launcher, type Pm2App, type Pm2User } from "../procManager";
import type { CloseStep, PortOpener } from "./types";

type Pm2Opener = Extract<PortOpener, { kind: "pm2" }>;
type Pm2Launcher = Extract<Launcher, { kind: "pm2" }>;

const STALE = "El pm2 que abrió este puerto ya no es el mismo (se reinició desde que se leyeron los puertos): vuelve a leer los puertos.";
const UNSURE =
  "No se puede asegurar qué app de pm2 abre este puerto (la lista de puertos puede ser de antes de reiniciarla): vuelve a leer los puertos o párala desde Administración → Servicios → Apps de pm2.";

/** El pm2 que lanzó el programa: el mismo daemon y la misma carpeta (no basta con su usuario: puede tener varios, o ser el de root). */
function pm2Of(l: Pm2Launcher, users: Pm2User[]): Pm2User | null {
  return users.find((u) => (u.install ? u.install.daemon : u.daemon) === l.daemon && (l.home === null || l.home === u.pm2Home)) ?? null;
}

/** Modo fork: la app cuyo proceso es el que escucha o, si escucha un hijo suyo (npm start), la de su número y nombre. */
function forkApp(p: ListenPort, l: Pm2Launcher, u: Pm2User): Pm2App | null {
  const sameName = (a: Pm2App) => l.app === null || a.name === l.app;
  const byPid = u.apps.find((a) => a.pid !== null && p.procs.some((x) => x.pid === a.pid));
  if (byPid) return sameName(byPid) && (l.pmId === null || l.pmId === byPid.id) ? byPid : null;
  // El entorno del proceso lo controla su usuario: no vale para elegir entre las apps del pm2 de otro.
  if (l.pmId === null || l.app === null || u.user !== p.user) return null;
  return u.apps.find((a) => a.id === l.pmId && a.name === l.app) ?? null;
}

/**
 * Modo cluster: el puerto lo tiene el daemon. Vale si solo hay una app así, o si todas dicen su puerto (PORT)
 * y es uno que el daemon escucha, cada una el suyo.
 */
function clusterApp(p: ListenPort, pool: Pm2App[]): Pm2App | null {
  const listening = pool.filter((a) => a.ports.includes(p.port));
  const keys = new Set(listening.map(appKey));
  if (keys.size !== 1) return null;
  const all = new Map(pool.map((a) => [appKey(a), a.envPort]));
  if (all.size === 1) return listening[0];
  const sure = pool.every((a) => a.envPort !== null && a.ports.includes(a.envPort)) && new Set(all.values()).size === all.size;
  return sure ? listening[0] : null;
}

/** La app de pm2 que abre el puerto, con lo leído del pm2 que la lanzó. */
export function pm2Opener(p: ListenPort, l: Pm2Launcher, users: Pm2User[], me: string | null): Pm2Opener {
  const u = pm2Of(l, users);
  const pool = u && l.cluster ? u.apps.filter((a) => a.mode === "cluster" && a.pid !== null) : [];
  const app = !u ? null : l.cluster ? clusterApp(p, pool) : forkApp(p, l, u);
  const candidates = !app && new Set(pool.map(appKey)).size > 1 ? [...new Set(pool.map((a) => a.name))] : [];
  const who = p.user ? ` de ${p.user}` : "";
  // Sin ese daemon: o no se pudo leer ningún pm2, o la lista de puertos es de antes de reiniciarlo.
  const missing = users.some((x) => x.install) ? STALE : (users.find((x) => x.user === p.user)?.error ?? `No se pudieron leer las apps de pm2${who}.`);
  return {
    kind: "pm2",
    user: u?.user ?? p.user,
    launcher: l,
    procs: p.procs,
    app,
    ids: app && u ? appIds(u.apps, app) : [],
    candidates,
    target: u ? pm2Target(u, me) : null,
    readError: u ? (u.error ?? (app ? null : UNSURE)) : missing,
  };
}

export function pm2AppName(o: Pm2Opener): string | null {
  return o.app?.name ?? o.launcher.app;
}

/** Qué la abre y por qué no vale terminarla con kill, en una o dos frases. */
export function pm2Explain(o: Pm2Opener, unit: string | null): string {
  const name = pm2AppName(o);
  const who = o.user ? ` de ${o.user}` : "";
  const what = name ? `la app «${name}» de pm2${who}` : `una app de pm2${who}`;
  const cluster = o.launcher.cluster ? " (en modo cluster: el puerto lo tiene el propio pm2)" : "";
  const svc = unit && /^pm2-.+\.service$/.test(unit) ? ` No pares el servicio «${unit.replace(/\.service$/, "")}»: pararía todas las apps de pm2${who}.` : "";
  return `Lo escucha ${what}${cluster}. Terminar el programa con kill no sirve: pm2 lo vuelve a arrancar enseguida. Se cierra en el cortafuegos o parando la app en pm2.${svc}`;
}

/** Por qué no se puede parar con pm2 (null = sí se puede). */
export function pm2Blocked(o: Pm2Opener): string | null {
  if (!o.target) return o.readError ?? "No se encontró el programa pm2 de este usuario.";
  if (o.ids.length) return null;
  if (o.candidates.length) {
    return `No se sabe cuál de estas apps de pm2 (${o.candidates.join(", ")}) abre este puerto: párala desde Administración → Servicios → Apps de pm2.`;
  }
  return o.readError ?? "No se encontró la app en la lista de pm2.";
}

function step(o: Pm2Opener, cmds: string[][]): CloseStep | null {
  if (!o.target || !o.app || !o.ids.length) return null;
  const l = pm2Lines(o.target, cmds, expectApps(o.app, o.ids));
  return { kind: "shell", show: l.show, script: l.script, root: l.root };
}

/** `pm2 stop` de todas sus copias: deja de escuchar, pero vuelve al reiniciar si está en la lista guardada. */
export function pm2StopStep(o: Pm2Opener): CloseStep | null {
  return step(o, [["stop", ...o.ids.map(String)]]);
}

/** `pm2 delete` + `pm2 save --force` (también si era la última app): ya no vuelve al reiniciar. */
export function pm2DeleteStep(o: Pm2Opener): CloseStep | null {
  return step(o, [["delete", ...o.ids.map(String)], ["save", "--force"]]);
}
