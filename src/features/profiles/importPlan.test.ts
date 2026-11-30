// Importar de ~/.ssh/config con servidores intermedios. Ejecutar: npm test -- importPlan
import type { SshImportCandidate, SshImportJump } from "../../api/profiles";
import { importOrder, onByDefault, withHops } from "./importPlan";

let passed = 0;
function eq(got: unknown, want: unknown, what: string) {
  if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`${what}: esperaba ${JSON.stringify(want)}, llegó ${JSON.stringify(got)}`);
  passed++;
}

const cand = (name: string, jump: SshImportJump | null = null, existingId: string | null = null): SshImportCandidate => ({
  server: { id: "", name, host: name, port: 22, username: "u", auth: "key", keyPath: null, defaultPath: null, color: null },
  existingId,
  existingName: null,
  aliasUsedBy: null,
  jump,
  savedDirect: null,
});
const via = (index: number): SshImportJump => ({ kind: "candidate", index, name: "x" });

// El que pasa por otro sale antes en el archivo.
const list = [cand("c", via(1)), cand("b", via(2)), cand("a"), cand("suelto"), cand("roto", { kind: "unresolved", spec: "z", reason: "?" })];
eq([...withHops(list, new Set([0]))], [0, 1, 2], "se añaden los que hacen falta");
const o = importOrder(list, new Set([0, 3]));
eq(o.servers.map((s) => s.name), ["a", "b", "c", "suelto"], "cada intermedio antes");
eq(o.jumpOf, [null, 0, 1, null], "y quién pasa por quién");
eq(importOrder(list, new Set([3])).servers.map((s) => s.name), ["suelto"], "nada de más");
eq(list.map(onByDefault), [true, true, true, true, false], "sin resolver: desmarcado");
eq(onByDefault({ ...cand("x"), savedDirect: "X" }), false, "quizá es el mismo, guardado como directo: que decida el usuario");
eq(onByDefault(cand("x", null, "id")), false, "el que ya está, no");

console.log(`importPlan: ${passed} comprobaciones correctas`);
