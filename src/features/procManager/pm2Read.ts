// Leer pm2 en el servidor: quién lo usa y, para cada usuario, sus apps, leídas como él (con sudo,
// `runuser`); sin sudo, solo las del usuario conectado. El pm2 de root solo con sudo (o conectado como root).
import { errorMessage } from "../../api/core";
import { splitSections } from "../../lib/remote";
import { failureText, readElevated, runScript, type Elevation } from "../privileges";
import { connectedUser, parseDiscovery, parsePm2User, stripAnsi, type Pm2Candidate } from "./pm2Parse";
import { asUserScript, PM2_DISCOVER_SCRIPT, pm2Lines, pm2LogsArgs, pm2UserScript } from "./pm2Script";
import type { Pm2Read, Pm2Target, Pm2User } from "./types";

const NONE: Elevation = { kind: "none" };
const hasSudo = (el: Elevation | null): el is Elevation => !!el && el.kind !== "none";

export interface Pm2ReadOpts {
  /** null = sin sudo. */
  elevation: Elevation | null;
  /** Usuario conectado (el que detecta la interfaz): con sudo, `id -un` en el script diría root. */
  me: string | null;
  /** Solo los pm2 con estos daemons (los que lanzaron los puertos que se miran). */
  daemons?: number[];
}

function needSudo(c: Pm2Candidate, error: string): Pm2User {
  return { user: c.name, uid: c.uid, home: c.home, pm2Home: c.pm2Home, daemon: c.daemon, install: null, apps: [], saved: false, error };
}

async function readUser(sessionId: string, c: Pm2Candidate, me: string | null, el: Elevation | null): Promise<Pm2User> {
  const mine = c.name === me;
  if (!mine && !hasSudo(el)) {
    return needSudo(c, c.name === "root" ? "pm2 de root: hace falta sudo para verlo" : `Hace falta sudo para ver las apps de pm2 de ${c.name}`);
  }
  try {
    const inner = pm2UserScript(c.home, c.pm2Home);
    const script = mine || c.name === "root" ? inner : asUserScript(c.name, inner);
    const r = await runScript(sessionId, script, mine ? NONE : el!, "", 40);
    if (!splitSections(r.stdout).has("end")) return needSudo(c, failureText(r));
    return parsePm2User(r.stdout, c);
  } catch (e) {
    return needSudo(c, errorMessage(e));
  }
}

/** Quién usa pm2 (cada carpeta de pm2 aparte) y las apps de cada uno (cada usuario aparte: si uno falla, los demás siguen). */
export async function readPm2(sessionId: string, o: Pm2ReadOpts): Promise<Pm2Read> {
  const d = await readElevated(sessionId, PM2_DISCOVER_SCRIPT, o.elevation, 20);
  const found = parseDiscovery(d.result.stdout);
  const me = connectedUser(o.me, d.elevated, found.me);
  const el = d.elevated ? o.elevation : null;
  const list = o.daemons ? found.users.filter((u) => u.daemon !== null && o.daemons!.includes(u.daemon)) : found.users;
  const users = await Promise.all(list.map((c) => readUser(sessionId, c, me, el)));
  return { me, users, elevated: d.elevated };
}

/** Las últimas líneas del registro de una app, como su dueño. */
export async function readPm2Logs(sessionId: string, el: Elevation | null, t: Pm2Target, id: number, lines = 200): Promise<string> {
  const line = pm2Lines(t, [pm2LogsArgs(id, lines)]);
  if (line.root && !hasSudo(el)) throw new Error("Hace falta sudo para leer el registro de las apps de otro usuario");
  const r = await runScript(sessionId, `${line.script} 2>&1`, line.root ? el! : NONE, "", 40);
  if (r.timedOut) throw new Error(failureText(r));
  return stripAnsi(r.stdout).trimEnd();
}
