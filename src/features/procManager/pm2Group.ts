// Apps de pm2 agrupadas por nombre (en modo cluster cada copia sale aparte en `pm2 jlist`, con el mismo
// nombre): una fila por app, con la suma de CPU, memoria y reinicios. Funciones puras.
import type { Pm2App, Pm2Status } from "./types";

export interface Pm2AppGroup {
  name: string;
  /** Números de pm2 de todas sus copias (con ellos van los comandos). */
  ids: number[];
  instances: number;
  /** El peor estado de sus copias (si una está caída, la app sale caída). */
  status: Pm2Status;
  rawStatus: string;
  restarts: number;
  unstable: number;
  cpu: number | null;
  memory: number | null;
  ports: number[];
  cwd: string | null;
  mode: Pm2App["mode"];
  script: string | null;
}

/** De peor a mejor: el primero que tenga alguna copia es el estado de la app. */
const ORDER: Pm2Status[] = ["errored", "launching", "stopping", "stopped", "other", "online", "saved"];

const sum = (xs: (number | null)[]): number | null => (xs.some((x) => x !== null) ? xs.reduce<number>((a, x) => a + (x ?? 0), 0) : null);

export function groupApps(apps: Pm2App[]): Pm2AppGroup[] {
  const by = new Map<string, Pm2App[]>();
  for (const a of apps) by.set(a.name, [...(by.get(a.name) ?? []), a]);
  return [...by.entries()].map(([name, list]) => {
    const worst = ORDER.find((s) => list.some((a) => a.status === s)) ?? "other";
    return {
      name,
      ids: list.flatMap((a) => (a.id !== null ? [a.id] : [])),
      instances: list.length,
      status: worst,
      rawStatus: [...new Set(list.map((a) => a.rawStatus))].join(", "),
      restarts: list.reduce((n, a) => n + a.restarts, 0),
      unstable: list.reduce((n, a) => n + a.unstable, 0),
      cpu: sum(list.map((a) => a.cpu)),
      memory: sum(list.map((a) => a.memory)),
      ports: [...new Set(list.flatMap((a) => a.ports))].sort((x, y) => x - y),
      cwd: list[0].cwd,
      mode: list[0].mode,
      script: list[0].script,
    };
  });
}
