// «Cerrar puerto» de una app de pm2: cuál es (por su PID, por su número de pm2 o, en modo cluster, por
// sus puertos), por qué `kill` no sirve y los comandos de pm2 como su dueño. Funciones puras.
import type { ListenPort } from "../admin/ports";
import { appIds, pm2Lines, pm2Target, type Launcher, type Pm2User } from "../procManager";
import type { CloseStep, PortOpener } from "./types";

type Pm2Opener = Extract<PortOpener, { kind: "pm2" }>;

/** La app de pm2 que abre el puerto, con lo leído de pm2 de su dueño. */
export function pm2Opener(p: ListenPort, l: Extract<Launcher, { kind: "pm2" }>, users: Pm2User[], me: string | null): Pm2Opener {
  const u = users.find((x) => x.user === p.user) ?? null;
  const apps = u?.apps ?? [];
  const pid = p.procs[0]?.pid ?? null;
  let app =
    (l.pmId !== null ? apps.find((a) => a.id === l.pmId) : undefined) ??
    (pid !== null && !l.cluster ? apps.find((a) => a.pid === pid) : undefined) ??
    null;
  let candidates: string[] = [];
  if (!app) {
    // En modo cluster el puerto lo tiene el daemon: se sabe por los puertos (o porque solo hay una app así).
    const pool = apps.filter((a) => a.status === "online" && (!l.cluster || a.mode === "cluster"));
    const byPort = [...new Set(pool.filter((a) => a.ports.includes(p.port)).map((a) => a.name))];
    const names = l.cluster ? [...new Set(pool.map((a) => a.name))] : [];
    const pick = byPort.length === 1 ? byPort[0] : names.length === 1 ? names[0] : null;
    app = pick ? (pool.find((a) => a.name === pick) ?? null) : null;
    if (!app) candidates = byPort.length ? byPort : names;
  }
  const who = p.user ? ` de ${p.user}` : "";
  return {
    kind: "pm2",
    user: p.user,
    launcher: l,
    procs: p.procs,
    app,
    ids: app ? appIds(apps, app.name) : [],
    candidates,
    target: u ? pm2Target(u, me) : null,
    readError: u ? u.error : `No se pudieron leer las apps de pm2${who}.`,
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
  if (!o.target || !o.ids.length) return null;
  const l = pm2Lines(o.target, cmds);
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
