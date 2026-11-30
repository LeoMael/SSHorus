// Apps de pm2 agrupadas por app (en modo cluster cada copia sale aparte en `pm2 jlist`, con el mismo nombre,
// namespace, script y carpeta): una fila por app, con la suma de CPU, memoria y reinicios. El nombre solo no
// basta: dos apps «api» con otra carpeta son apps distintas. Funciones puras.
import { appKey } from "./pm2Guard";
import type { Pm2App, Pm2Status } from "./types";

export interface Pm2AppGroup {
  /** `appKey` de la app. */
  key: string;
  name: string;
  namespace: string | null;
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
  for (const a of apps) by.set(appKey(a), [...(by.get(appKey(a)) ?? []), a]);
  return [...by.entries()].map(([key, list]) => {
    const worst = ORDER.find((s) => list.some((a) => a.status === s)) ?? "other";
    return {
      key,
      name: list[0].name,
      namespace: list[0].namespace,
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
