// Importar de ~/.ssh/config: qué se puede marcar, qué se añade por hacer falta (el servidor por el que otro
// pasa) y en qué orden se guarda. Funciones puras.
import type { SshImportCandidate } from "../../api/profiles";
import type { ServerProfile } from "../../api/types";

/** Nuevo, con su camino claro y sin otro igual guardado como directo (sería el mismo, importado antes de que
 *  SSHorus leyera ProxyJump): se marca solo. Los demás, solo si el usuario quiere. */
export function onByDefault(c: SshImportCandidate): boolean {
  return c.existingId === null && c.jump?.kind !== "unresolved" && c.savedDirect === null;
}

/** Los marcados y los candidatos por los que pasan (posiciones). */
export function withHops(candidates: readonly SshImportCandidate[], chosen: ReadonlySet<number>): Set<number> {
  const out = new Set<number>();
  for (let i of chosen) {
    while (candidates[i] && !out.has(i)) {
      out.add(i);
      const jump = candidates[i].jump;
      if (jump?.kind !== "candidate") break;
      i = jump.index;
    }
  }
  return out;
}

/** Lista para guardar: cada intermedio antes que los que pasan por él. `jumpOf[i]` = posición del suyo. */
export function importOrder(
  candidates: readonly SshImportCandidate[],
  chosen: ReadonlySet<number>,
): { servers: ServerProfile[]; jumpOf: (number | null)[] } {
  const servers: ServerProfile[] = [];
  const jumpOf: (number | null)[] = [];
  const at = new Map<number, number>();
  const add = (i: number): number | null => {
    const done = at.get(i);
    if (done !== undefined) return done;
    const c = candidates[i];
    if (!c) return null;
    const hop = c.jump?.kind === "candidate" ? add(c.jump.index) : null;
    at.set(i, servers.length);
    servers.push(c.server);
    jumpOf.push(hop);
    return servers.length - 1;
  };
  for (const i of [...withHops(candidates, chosen)].sort((a, b) => a - b)) add(i);
  return { servers, jumpOf };
}
