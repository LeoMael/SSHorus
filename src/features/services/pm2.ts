// Servicios → «Apps de pm2»: lo leído de pm2 por sesión y los cambios (arrancar, parar, reiniciar, quitar,
// guardar la lista, volver a arrancar pm2 con lo guardado), listos para el diálogo de cambios de
// Administración, como el dueño de las apps. Los comandos van por número de app, nunca por nombre, y antes
// se comprueba en el servidor que cada número sigue siendo la misma app (la lista leída puede ser vieja).
import { sessionCache } from "../admin";
import { expectApps, pm2Lines, pm2Target, readPm2, type Pm2AppGroup, type Pm2Expect, type Pm2Read, type Pm2User } from "../procManager";
import type { Elevation } from "../privileges";
import type { ConfigChange } from "../serverConfig";

export const pm2Apps = sessionCache<Pm2Read>();

/** `me`: el usuario conectado. */
export function loadPm2(sessionId: string, el: Elevation | null, me: string | null): Promise<void> {
  return pm2Apps.load(sessionId, () => readPm2(sessionId, { elevation: el, me }));
}

export type Pm2Action = "start" | "stop" | "restart" | "delete";

interface Pm2ActionRow {
  label: string;
  explain: string;
  cmds: (ids: string[]) => string[][];
  danger: boolean;
}

export const PM2_ACTIONS: Record<Pm2Action, Pm2ActionRow> = {
  start: { label: "Arrancar", explain: "La pone en marcha ahora.", cmds: (ids) => [["start", ...ids]], danger: false },
  stop: {
    label: "Parar",
    explain: "La detiene ahora. Si está en la lista guardada (pm2 save), vuelve a arrancar al reiniciar el servidor.",
    cmds: (ids) => [["stop", ...ids]],
    danger: false,
  },
  restart: { label: "Reiniciar", explain: "La para y la vuelve a arrancar (p. ej. para que use el código nuevo).", cmds: (ids) => [["restart", ...ids]], danger: false },
  delete: {
    label: "Quitar de pm2",
    explain: "La para, la borra de la lista de pm2 y guarda la lista: ya no vuelve al reiniciar el servidor. Para recuperarla hay que añadirla otra vez (pm2 start).",
    cmds: (ids) => [["delete", ...ids], ["save", "--force"]],
    danger: true,
  },
};

/** Acciones que tienen sentido para la app en su estado (en el orden de los botones). */
export function pm2ActionsFor(g: Pm2AppGroup, saved: boolean): Pm2Action[] {
  if (saved || !g.ids.length) return [];
  if (g.status === "online" || g.status === "launching") return ["stop", "restart", "delete"];
  return g.status === "errored" ? ["restart", "stop", "delete"] : ["start", "delete"];
}

export interface Pm2Change {
  change: ConfigChange;
  /** Elevación con la que se ejecuta: sin sudo si las apps son tuyas. */
  asMe: boolean;
}

function change(u: Pm2User, me: string | null, id: string, label: string, title: string, explain: string, cmds: string[][], danger = false, expect: Pm2Expect[] = []): Pm2Change | null {
  const t = pm2Target(u, me);
  if (!t) return null;
  const line = pm2Lines(t, cmds, expect);
  const note = expect.length ? "Antes se comprueba en el servidor que siga siendo la misma app; si no, no se toca nada." : null;
  const who = t.self ? "" : ` (de ${u.user})`;
  return {
    change: { id: `pm2:${u.user}:${u.pm2Home}:${id}`, label, title: `${title}${who}`, explain, steps: [line.script], show: [line.exact], danger, note, guardCheck: null, timeoutSecs: 120 },
    asMe: !line.root,
  };
}

export function pm2AppChange(u: Pm2User, me: string | null, g: Pm2AppGroup, a: Pm2Action): Pm2Change | null {
  const row = PM2_ACTIONS[a];
  const copies = g.instances > 1 ? ` Afecta a sus ${g.instances} copias (modo cluster).` : "";
  const where = g.cwd ? ` Es la de la carpeta ${g.cwd}.` : "";
  return change(u, me, `${a}:${g.ids.join(",")}`, row.label, `${row.label} ${g.name} en pm2`, row.explain + copies + where, row.cmds(g.ids.map(String)), row.danger, expectApps(g, g.ids));
}

/** `pm2 save`: lo que está en marcha pasa a ser la lista que vuelve al reiniciar. */
export function pm2SaveChange(u: Pm2User, me: string | null): Pm2Change | null {
  return change(u, me, "save", "Guardar la lista", "Guardar la lista de pm2", "Guarda las apps tal y como están ahora como la lista que pm2 vuelve a arrancar al reiniciar el servidor (si tiene «pm2 startup»).", [["save", "--force"]]);
}

/** `pm2 resurrect`: arranca pm2 con las apps de la lista guardada (p. ej. tras un reinicio sin `pm2 startup`). */
export function pm2ResurrectChange(u: Pm2User, me: string | null): Pm2Change | null {
  return change(u, me, "resurrect", "Arrancar pm2", "Arrancar pm2 con su lista guardada", "Arranca pm2 y las apps de su lista guardada (pm2 resurrect), como tras un reinicio.", [["resurrect"]]);
}
