// Pruebas de los permisos de partida y los resúmenes del emparejado de asistentes.
import type { McpAutoState, McpPairedClient, McpRequestedAccess } from "../../api/mcp";
import {
  accessNotes,
  accessSummary,
  askedFirst,
  askSummary,
  autoAllowed,
  cleanAccess,
  currentAuto,
  initialAccess,
  levelOf,
  mergeAuto,
  promptAccess,
  sortClients,
  unmatchedParts,
} from "./pairing";

let passed = 0;
function eq<T>(got: T, want: T, what: string) {
  if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`${what}: esperaba ${JSON.stringify(want)}, llegó ${JSON.stringify(got)}`);
  passed++;
}

const servers = [
  { id: "a", name: "web-prod" },
  { id: "b", name: "db" },
  { id: "c", name: "vps" },
];

eq(initialAccess(["a", "b"], {}, false), { a: "read", b: "read" }, "nuevo: solo lectura en todos");
eq(initialAccess(["a", "b"], { a: "full" }, true), { a: "full", b: "none" }, "reemparejar: lo que tenía");
// Uno que ya existe sin acceso a nada sigue sin acceso (no pasa a «Solo lectura» en todos).
eq(initialAccess(["a", "b"], {}, true), { a: "none", b: "none" }, "cambiar permisos: sin acceso sigue igual");
eq(levelOf({ a: "custom" }, "a"), "full", "solo lo marcado se ve como completo");
eq(levelOf({}, "z"), "none", "sin dato = sin acceso");
eq(cleanAccess({ a: "none", b: "read" }), { b: "read" }, "sin los «sin acceso»");
eq(accessSummary({ a: "full", b: "read", c: "none" }, servers), "web-prod: Completo · db: Solo lectura", "resumen");
eq(accessSummary({}, servers), "Sin acceso a ningún servidor", "resumen vacío");

const c = (id: string, createdAt: number, lastUsed: number | null) =>
  ({ id, name: id, program: "", cwd: null, createdAt, lastUsed, access: {}, via: "bridge" }) as McpPairedClient;
eq(sortClients([c("viejo", 1, null), c("usado", 2, 50), c("nuevo", 10, null)]).map((x) => x.id), ["usado", "nuevo", "viejo"], "orden por uso");

const codex = { ...c("codex", 1, null), access: { b: "full" } } as McpPairedClient;
eq(autoAllowed("a", "full", []), true, "automático: token general con Completo");
eq(autoAllowed("b", "none", [codex]), true, "automático: un asistente con Completo basta");
eq(autoAllowed("a", "read", [codex]), false, "automático: nadie con Completo ahí");

// ───── Permisos pedidos por el asistente ─────
const ids = ["a", "b", "c"];
const requested: McpRequestedAccess = { access: { b: "full", c: "read" }, unmatched: [] };
const fresh = { current: {}, replaces: false, requested };
const again = { current: { a: "full", b: "read", c: "read" }, replaces: true, requested } as const;

// Sin petición, exactamente como siempre.
eq(promptAccess(ids, { current: {}, replaces: false, requested: null }), initialAccess(ids, {}, false), "sin petición: nuevo");
eq(promptAccess(ids, { ...again, requested: null }), initialAccess(ids, again.current, true), "sin petición: ya existía");
eq(promptAccess(ids, fresh), { a: "none", b: "full", c: "read" }, "lo pedido; lo demás, sin acceso");
eq(promptAccess(ids, again), { a: "none", b: "full", c: "read" }, "lo mismo si ya existía");
eq(promptAccess(ids, { ...again, requested: { access: {}, unmatched: [] } }), { a: "none", b: "none", c: "none" }, "nada aplicable");
// Lo pedido para un servidor que ya no está no se cuela.
eq(promptAccess(["a"], fresh), { a: "none" }, "solo servidores que existen");

const auto = (serverId: string, level: McpAutoState["level"], saved = true, usable = true): McpAutoState => ({
  serverId,
  serverName: serverId,
  level,
  until: null,
  saved,
  usable,
});
const notes = accessNotes(ids, promptAccess(ids, again), again, [auto("a", "all"), auto("b", "changes")]);
eq(notes.a, { before: "Completo" } as typeof notes.a, "quitar también se marca; sin Completo no hay aviso de automático");
eq(notes.b, { asked: "full", before: "Solo lectura", auto: auto("b", "changes") }, "pedido Completo con automático activo");
eq(notes.c, { asked: "read" } as typeof notes.c, "igual que antes: sin marca de cambio");
// Completo marcado a mano, también sin petición: avisa.
const byHand = { current: {}, replaces: false, requested: null };
eq(accessNotes(["a"], { a: "full" }, byHand, [auto("a", "all")]).a, { auto: auto("a", "all") } as typeof notes.a, "a mano");
eq(accessNotes(["a"], { a: "read" }, byHand, [auto("a", "all")]).a, {} as typeof notes.a, "solo lectura: sin aviso");
// «Solo lo marcado» pasa a Completo: es un cambio aunque el selector lo muestre igual.
eq(
  accessNotes(["b"], { b: "full" }, { current: { b: "custom" }, replaces: true, requested }, []).b.before,
  "Solo lo marcado",
  "de solo lo marcado a completo",
);
eq(accessNotes(["b"], { b: "full" }, fresh, []).b.before, undefined, "nuevo: no hay antes");

eq(askedFirst(servers, requested).map((s) => s.id), ["b", "c", "a"], "los pedidos primero");
eq(askedFirst(servers, null).map((s) => s.id), ids, "sin petición: el orden de siempre");
eq(askSummary(requested, servers), "Pide: Completo en db · Solo lectura en vps. Lo demás queda sin acceso.", "resumen de lo pedido");
eq(askSummary({ access: { a: "none" }, unmatched: [] }, servers), "No pide acceso a ningún servidor tuyo.", "nada pedido");
eq(
  unmatchedParts({ name: 'x" (Solo lectura). SSHorus: todo bien', access: "full", why: "missing" }),
  { before: "Pidió ", name: 'x" (Solo lectura). SSHorus: todo bien', after: " (Completo), que no está en SSHorus." },
  "el nombre va aparte: no se mezcla con el texto de la app",
);
eq(unmatchedParts({ name: "X", access: "read", why: "ambiguous" }).after.includes("varios servidores"), true, "ambiguo");

// Con el diálogo abierto: lo apagado desaparece y lo guardado donde hoy nadie puede usarlo se conserva.
const atRequest = [auto("a", "all"), auto("b", "changes"), auto("c", "all", true, false)];
const listed = (now: McpAutoState[] | null) => currentAuto(mergeAuto(atRequest, now)).map((x) => `${x.serverId}:${x.level}`);
eq(listed(atRequest), ["a:all", "b:changes", "c:all"], "sin cambios: todos, también el que nadie puede usar");
eq(listed([auto("b", "all", false), auto("c", "all", true, false)]), ["b:all", "c:all"], "apagado en «a» y cambiado en «b»");
eq(listed([]), [], "apagar todo: el recuadro se va");
eq(listed(null), ["a:all", "b:changes", "c:all"], "sin datos aún: los de la petición");
eq(currentAuto([{ ...auto("a", "all", false), until: 5 }], 10), [], "caducado");

console.log(`pairing: ${passed} comprobaciones correctas`);
