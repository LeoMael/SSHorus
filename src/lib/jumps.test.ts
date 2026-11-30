// Servidores intermedios (funciones puras). Ejecutar: npm test -- lib/jumps
import { dependents, jumpCandidates, jumpChain, jumpIssue, machineRoute, MAX_JUMPS, sameAddress, viaLabel, viaSuffix } from "./jumps";

let passed = 0;
function eq(got: unknown, want: unknown, what: string) {
  if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`${what}: esperaba ${JSON.stringify(want)}, llegó ${JSON.stringify(got)}`);
  passed++;
}

const srv = (id: string, jumpId: string | null = null, host = `${id}.lan`, port = 22) => ({ id, name: id.toUpperCase(), host, port, jumpId });
const ids = (l: readonly { id: string }[]) => l.map((s) => s.id);

const a = srv("a");
const b = srv("b", "a");
const c = srv("c", "b");
const all = [a, b, c];

eq(jumpChain(a, all), { hops: [], problem: null }, "directo");
eq(ids(jumpChain(c, all).hops), ["a", "b"], "del primero al más cercano");
eq(viaLabel(a, all), null, "directo: sin «vía»");
eq(viaLabel(c, all), "A → B", "vía");
eq(viaSuffix(b, all), " · vía A", "sufijo");
eq(viaSuffix({ id: "x" }, all), "", "perfil antiguo sin el campo");

const loop = [srv("x", "y"), srv("y", "x")];
eq(jumpChain(loop[0], loop).problem, "loop", "círculo");
eq(viaLabel(loop[0], loop), "unos saltos que no valen", "un círculo no parece directo");
eq(jumpChain(srv("z", "z"), [srv("z", "z")]).problem, "loop", "él mismo");
eq(viaLabel(srv("z", "nadie"), all), "un servidor borrado", "borrado: no parece directo");

const long = Array.from({ length: MAX_JUMPS + 2 }, (_, i) => srv(`s${i}`, i > 0 ? `s${i - 1}` : null));
eq(jumpChain(long[MAX_JUMPS], long).problem, null, "justo el tope");
eq(jumpChain(long[MAX_JUMPS + 1], long).problem, "too-many", "uno más del tope");

eq(machineRoute(srv("p", null, " Host.LAN ", 0), all), "host.lan:22", "ruta directa");
eq(machineRoute(c, all), "c.lan:22<b.lan:22<a.lan:22", "ruta con saltos");
const viaA = srv("i1", "a", "10.0.0.5");
const viaB = srv("i2", "b", "10.0.0.5");
eq(machineRoute(viaA, all) === machineRoute(viaB, all), false, "mismo host por saltos distintos: otra máquina");
const a2 = { ...srv("a2"), host: "A.lan" };
eq(machineRoute(viaA, all), machineRoute(srv("i3", "a2", "10.0.0.5"), [...all, a2]), "dos cuentas del mismo bastión: la misma máquina");
eq(machineRoute(srv("i4", "nadie", "10.0.0.5"), all) === machineRoute(srv("i5", null, "10.0.0.5"), all), false, "intermedio borrado: no se mezcla con el directo");

eq(ids(jumpCandidates("a", all)), [], "nada que pase por él");
eq(ids(jumpCandidates("c", all)), ["a", "b"], "los de delante");
eq(ids(jumpCandidates("", all)), ["a", "b", "c"], "nuevo: cualquiera");
eq(ids(jumpCandidates("", loop)), [], "cadenas en círculo no");
eq(ids(jumpCandidates("", long)), ids(long.slice(0, MAX_JUMPS)), "los que ya están en el tope no");
eq(ids(jumpCandidates("b", [...all, long[0], ...long.slice(1, MAX_JUMPS)])).includes(`s${MAX_JUMPS - 1}`), false, "cuenta también los que van detrás");

// Qué se dice al elegir
eq(jumpIssue("c", "b", all), null, "bien");
eq(jumpIssue("c", null, all), null, "directo");
{
  const broken = [srv("x", "y"), srv("y", "borrado")];
  const i = jumpIssue("x", "y", broken);
  eq([i?.blocks, i?.message.includes("«Y»"), i?.message.includes("círculo")], [false, true, false], "el borrado está en Y: se dice y deja guardar");
  eq(jumpIssue("x", "borrado", broken)?.blocks, false, "el suyo se borró: deja guardar");
  const loopIssue = jumpIssue("a", "c", all);
  eq([loopIssue?.blocks, loopIssue?.message.includes("círculo (C → B")], [true, true], "círculo de verdad");
  eq(jumpIssue("n", `s${MAX_JUMPS}`, long)?.message.includes("más de 5"), true, "demasiados");
  const tail = [...long.slice(0, MAX_JUMPS), srv("extra")];
  eq(jumpIssue("s0", "extra", tail), null, "uno delante: los cuatro de detrás caben");
  const full = [...long.slice(0, MAX_JUMPS + 1), srv("extra")];
  eq(jumpIssue("s0", "extra", full)?.message.includes(`«S${MAX_JUMPS}»`), true, "el más lejano se pasaría: se dice cuál");
}

eq(ids(dependents("a", all)), ["b", "c"], "directos e indirectos");
eq(ids(dependents("c", all)), [], "ninguno");

eq(ids(sameAddress("10.0.0.5", 22, [...all, viaA, viaB])), ["i1", "i2"], "misma dirección por caminos distintos");
eq(sameAddress("10.0.0.5", 22, [...all, viaA, { ...viaA, id: "i6" }]), [], "por el mismo camino no hay choque");

console.log(`lib/jumps: ${passed} comprobaciones correctas`);
