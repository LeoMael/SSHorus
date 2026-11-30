// Servidores intermedios («Pasar por»): cadena, círculos y texto «vía X». Funciones puras, sin dominio:
// las usan la barra lateral, el panel, los selectores y la importación. El motor (`ssh/jump.rs`) tiene la
// última palabra: comprueba lo mismo al guardar y al conectar.
import type { ServerProfile } from "../api/types";

/** Intermedios como mucho (igual que MAX_JUMPS en el motor). */
export const MAX_JUMPS = 5;

type Server = Pick<ServerProfile, "id" | "name" | "host" | "port" | "jumpId">;

export interface JumpChain {
  /** Del primero al que se entra al más cercano al destino. */
  hops: Server[];
  /** Por qué no se puede usar (null = bien). */
  problem: "missing" | "loop" | "too-many" | null;
}

/** Intermedios de un servidor, en orden. */
export function jumpChain<S extends Server>(s: Pick<S, "id" | "jumpId">, servers: readonly S[]): { hops: S[]; problem: JumpChain["problem"] } {
  const hops: S[] = [];
  const seen = new Set(s.id ? [s.id] : []);
  let next = s.jumpId;
  while (next) {
    if (seen.has(next)) return { hops, problem: "loop" };
    seen.add(next);
    const id = next;
    const hop = servers.find((x) => x.id === id);
    if (!hop) return { hops, problem: "missing" };
    if (hops.length === MAX_JUMPS) return { hops, problem: "too-many" };
    hops.unshift(hop);
    next = hop.jumpId;
  }
  return { hops, problem: null };
}

/** «Bastión» o «A → B»; null = conexión directa. Si la cadena no vale, lo dice (nunca parece directa). */
export function viaLabel(s: Pick<Server, "id" | "jumpId">, servers: readonly Server[]): string | null {
  if (!s.jumpId) return null;
  const { hops, problem } = jumpChain(s, servers);
  if (problem === "missing") return "un servidor borrado";
  if (problem) return "unos saltos que no valen";
  return hops.map((h) => h.name || h.host).join(" → ");
}

/** « · vía X» para añadir a una dirección («» si es directa). */
export function viaSuffix(s: Pick<Server, "id" | "jumpId">, servers: readonly Server[]): string {
  const via = viaLabel(s, servers);
  return via ? ` · vía ${via}` : "";
}

const endpoint = (s: Pick<Server, "host" | "port">) => `${s.host.trim().toLowerCase()}:${s.port || 22}`;

/**
 * Identifica la máquina: «host:puerto» y, con intermedios, los de cada uno. 10.0.0.5 por dos bastiones
 * distintos son dos máquinas; dos cuentas del mismo bastión llevan a la misma.
 */
export function machineRoute(s: Pick<Server, "id" | "host" | "port" | "jumpId">, servers: readonly Server[]): string {
  if (!s.jumpId) return endpoint(s);
  const { hops, problem } = jumpChain(s, servers);
  const path = [...hops].reverse().map((h) => `<${endpoint(h)}`).join("");
  return `${endpoint(s)}${path}${problem ? `<?${s.jumpId}` : ""}`;
}

/** Elección de intermedio que no se puede guardar (el motor también la rechaza) o que se puede, avisando. */
export interface JumpIssue {
  message: string;
  blocks: boolean;
}

/**
 * Qué pasa si `selfId` ("" = nuevo) pasa por `jumpId` (null = nada). Un intermedio borrado, suyo o de más
 * adelante, no impide guardar (igual que `check_save` en el motor): se dice qué servidor hay que arreglar.
 */
export function jumpIssue(selfId: string, jumpId: string | null, servers: readonly Server[]): JumpIssue | null {
  if (!jumpId) return null;
  const self: Server = { id: selfId, name: "", host: "", port: 22, jumpId };
  // Con el cambio ya hecho, para ver también a los que pasan por él.
  const next = selfId ? servers.map((s) => (s.id === selfId ? { ...s, jumpId } : s)) : servers;
  const { hops, problem } = jumpChain(self, next);
  const name = (s: Server) => s.name || s.host;
  if (problem === "missing") {
    const broken = hops[0];
    return {
      blocks: false,
      message: broken
        ? `«${name(broken)}» pasa por un servidor que se borró: no conectará hasta que cambies «Pasar por» en «${name(broken)}».`
        : "El servidor intermedio se borró: no conectará hasta que elijas otro o «Conexión directa».",
    };
  }
  if (problem === "loop") {
    return { blocks: true, message: `No se puede: haría un círculo (${[...hops].reverse().map(name).join(" → ")} → …)` };
  }
  if (problem === "too-many") return { blocks: true, message: `No se puede: harían falta más de ${MAX_JUMPS} servidores intermedios` };
  const far = next.find((s) => s.id !== selfId && jumpChain(s, next).problem === "too-many" && passesThrough(s, selfId, next));
  if (far) return { blocks: true, message: `No se puede: «${name(far)}», que pasa por este, necesitaría más de ${MAX_JUMPS} intermedios` };
  return null;
}

function passesThrough(s: Server, id: string, servers: readonly Server[]): boolean {
  return !!id && jumpChain(s, servers).hops.some((h) => h.id === id);
}

/** Servidores que se pueden elegir en «Pasar por»: ni él mismo, ni los que pasan por él, ni cadenas que no valen. */
export function jumpCandidates<S extends Server>(selfId: string, servers: readonly S[]): S[] {
  return servers.filter((s) => {
    if (s.id === selfId) return false;
    const { hops, problem } = jumpChain(s, servers);
    if (problem || hops.some((h) => h.id === selfId)) return false;
    return hops.length + 1 + longestBehind(selfId, servers) <= MAX_JUMPS;
  });
}

/** Saltos que ya hay desde `id` hasta el servidor más lejano que pasa por él. */
function longestBehind(id: string, servers: readonly Server[]): number {
  if (!id) return 0;
  let max = 0;
  for (const s of servers) {
    const { hops } = jumpChain(s, servers);
    const at = hops.findIndex((h) => h.id === id);
    if (at >= 0) max = Math.max(max, hops.length - at);
  }
  return max;
}

/** Servidores que dejan de poder conectar si se borra `id` (pasan por él, directa o indirectamente). */
export function dependents<S extends Server>(id: string, servers: readonly S[]): S[] {
  return servers.filter((s) => s.id !== id && jumpChain(s, servers).hops.some((h) => h.id === id));
}

/**
 * Servidores con ese host y puerto si los hay por caminos distintos (pueden ser máquinas diferentes, pero
 * known_hosts solo guarda una huella por dirección). Vacío si todos van por el mismo sitio.
 */
export function sameAddress<S extends Server>(host: string, port: number, servers: readonly S[]): S[] {
  const list = servers.filter((s) => endpoint(s) === endpoint({ host, port }));
  return new Set(list.map((s) => machineRoute(s, servers))).size > 1 ? list : [];
}
