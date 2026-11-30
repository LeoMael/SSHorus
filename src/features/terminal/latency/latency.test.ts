// Pruebas del «Retraso al escribir»: emparejar marcas, descartes, percentiles, grupos, frase e informe.
import { FrameStats } from "./frames";
import { LatencyGroups, type GroupSnapshot, type LatencyContext } from "./groups";
import { contextLabel, framesLabel, latencyReport, longTasksLabel, type LatencySnapshot } from "./report";
import type { DiscardReason, SegmentId } from "./segments";
import { Ring, percentile } from "./stats";
import { LatencyTracker } from "./tracker";
import { isSilentKey, looksTyped } from "./typed";
import { MIN_SAMPLES, verdict, weights } from "./verdict";

let passed = 0;
function eq<T>(got: T, want: T, what: string) {
  const a = JSON.stringify(got);
  const b = JSON.stringify(want);
  if (a !== b) throw new Error(`${what}: ${a} ≠ ${b}`);
  passed++;
}

/** Medidor con lo que fue anotando. */
function make() {
  const got: [SegmentId, number][] = [];
  const bad: DiscardReason[] = [];
  const t = new LatencyTracker({ add: (s, v) => got.push([s, v]), discard: (r) => bad.push(r) });
  return { t, got, bad };
}

// ───────── Percentiles y buffer ─────────
eq(percentile([], 50), 0, "lista vacía");
eq(percentile([7], 95), 7, "un valor");
eq(percentile([1, 2, 3, 4], 50), 2, "mediana (rango más cercano)");
eq(percentile([...Array(100).keys()].map((i) => i + 1), 95), 95, "p95");
const ring = new Ring(3);
eq(ring.summary(), null, "sin datos no hay resumen");
[100, 10, 9, 2].forEach((v) => ring.push(v));
eq(ring.summary(), { n: 3, median: 9, p95: 10, max: 10 }, "guarda solo los últimos y ordena como números");

// ───────── Una muestra completa ─────────
{
  const { t, got, bad } = make();
  t.keyDown(1000);
  t.typed(1003);
  const sent = t.sendStart(1004);
  t.sendEnd(sent, 1006);
  const d = t.output(1040)!;
  t.parsed(d, 1041);
  eq(t.awaitsRender(), true, "espera al dibujado");
  const list = t.rendered(1050);
  eq(list.length, 1, "dibujada");
  eq(t.awaitsRender(), false, "ya no espera");
  t.painted(list[0], 1083);
  eq(
    got,
    [
      ["key", 3],
      ["queue", 1],
      ["ipc", 2],
      ["reply", 37],
      ["parse", 1],
      ["render", 9],
      ["frame", 33],
      ["total", 83],
      ["window", 46],
    ],
    "todos los tramos",
  );
  eq(bad, [], "nada descartado");
  eq(t.output(1200), null, "la salida sin tecla no es una muestra");
}

// ───────── Envío: una espera por tecla, una llamada por lote ─────────
{
  const { t, got } = make();
  t.typed(0);
  t.sendEnd(t.sendStart(0), 30);
  t.typed(10);
  t.typed(20);
  t.sendEnd(t.sendStart(30), 35);
  eq(got, [["queue", 0], ["ipc", 30], ["queue", 20], ["queue", 10], ["ipc", 5]], "lote de dos teclas");
  eq(t.sendStart(40), null, "envío sin teclas (pegado, Biblioteca): no se mide");
  t.sendEnd(null, 50);
  eq(got.length, 5, "sin marca no hay tramo");
}

// ───────── Descartes ─────────
{
  const { t, got, bad } = make();
  t.output(1000);
  t.typed(1049);
  eq(t.output(1080), null, "salida 49 ms antes: descartada");
  eq(bad, ["noise"], "motivo: ruido");
  t.typed(1200);
  eq(t.output(1230) !== null, true, "con calma vuelve a medir");
  eq(got.filter(([s]) => s === "reply"), [["reply", 30]], "solo la limpia");
}
{
  const { t, bad } = make();
  t.typed(0);
  t.typed(100);
  eq(bad, ["overlap", "overlap"], "dos teclas sin respuesta entre medias: ninguna vale");
  eq(t.output(150), null, "eco de una de las dos");
  t.typed(260);
  eq(bad.length, 3, "aún puede llegar el otro eco");
  eq(t.output(300), null, "eco tardío");
  t.typed(900);
  eq(t.output(940) !== null, true, "tras medio segundo de calma, limpia");
}
{
  const { t, bad } = make();
  t.typed(0);
  t.typed(2500);
  eq(bad, ["noReply"], "sin eco (contraseña): no ensucia la siguiente");
  eq(t.output(2540) !== null, true, "la siguiente vale");
  t.typed(3000);
  eq(t.output(5100), null, "respuesta demasiado tardía");
  eq(bad, ["noReply", "noReply"], "motivo: sin respuesta");
}
{
  const { t, bad } = make();
  t.typed(0);
  t.otherInput(10);
  eq(bad, ["overlap"], "un pegado invalida la tecla anterior");
  eq(t.output(30), null, "su salida no cuenta");
  t.typed(100);
  eq(t.output(130), null, "ni la de la tecla siguiente, si va pegada");
}
{
  const { t, got, bad } = make();
  t.typed(0);
  t.parsed(t.output(10)!, 11);
  eq(t.rendered(2000), [], "dibujado que no es suyo");
  t.typed(3000);
  t.parsed(t.output(3010)!, 3011);
  t.painted(t.rendered(3020)[0], 5000);
  eq(bad, ["noDraw", "noDraw"], "ventana oculta");
  eq(got.some(([s]) => s === "frame" || s === "total"), false, "sin final de muestra");
}
{
  const { t, got } = make();
  t.typed(0);
  t.reset();
  eq(t.sendStart(5000), null, "tras reabrir la shell no queda nada a medias");
  eq(t.output(5001), null, "ni tecla esperando");
  eq(got, [], "sin tramos");
}

// ───────── Hora de la tecla ─────────
{
  const { t, got } = make();
  t.keyDown(0);
  t.keyDown(50);
  t.typed(60);
  eq(got, [], "dos teclas seguidas sin texto: no se sabe cuál es");
  t.keyDown(1000);
  t.typed(4000);
  t.keyDown(5010);
  t.typed(5000);
  eq(got, [], "tecla muy vieja o reloj que no cuadra");
  t.keyDown(6001);
  t.typed(6000);
  eq(got, [["key", 0]], "el redondeo del reloj no da negativos");
  t.typed(7000);
  eq(got.length, 1, "una tecla vale para un solo texto");
}
{
  const { t, got } = make();
  t.typed(0);
  t.parsed(t.output(10)!, 11);
  t.painted(t.rendered(20)[0], 50);
  eq(got.map(([s]) => s), ["reply", "parse", "render", "frame"], "sin hora de tecla no hay total");
}

// ───────── ¿Es una tecla? ─────────
for (const d of ["a", "ñ", "😀", "\r", "\x7f", "\x03", "\x1b", "\x1bb", "\x1b[A", "\x1bOA", "\x1b[1;5C", "\x1b[3~", "\x1b[15;2~", "\x1b[Z"])
  eq(looksTyped(d), true, `tecla ${JSON.stringify(d)}`);
for (const d of ["", "ls -la", "\x1b[200~hola\x1b[201~", "\x1b[200~", "\x1b[12;40R", "\x1b[?1;2c", "\x1b[I", "\x1b[O", "\x1b[<0;3;4M", "\x1b]11;rgb:0/0/0\x07"])
  eq(looksTyped(d), false, `no es tecla ${JSON.stringify(d)}`);
eq([isSilentKey("Shift"), isSilentKey("Dead"), isSilentKey("a"), isSilentKey("Enter")], [true, true, false, false], "teclas que no escriben");

// ───────── Fotogramas ─────────
const frames = new FrameStats();
eq(frames.summary(), null, "sin fotogramas");
[16, 17, 33, 34, 50, 0, 1500].forEach((v) => frames.add(v));
eq(frames.summary(), { n: 5, median: 33, p95: 50, max: 50, total: 5, slow: 2 }, "más de 33 ms; ventana oculta fuera");

// ───────── Grupos ─────────
const CTX: LatencyContext = { terminal: 1, local: false, tmux: true, webgl: true, dpr: 1.25, cols: 120, rows: 30 };
{
  const gs = new LatencyGroups();
  gs.forContext(CTX).add("total", 5);
  gs.forContext({ ...CTX }).add("total", 7);
  gs.forContext({ ...CTX, webgl: false }).add("total", 9);
  const s = gs.snapshot();
  eq(s.map((g) => g.segments.total?.n), [1, 2], "WebGL y DOM por separado, el último primero");
  for (let i = 0; i < 20; i++) gs.forContext({ ...CTX, cols: i });
  eq(gs.snapshot().length, 8, "grupos acotados");
}
eq(contextLabel(CTX), "Terminal 1 · SSH · con tmux · WebGL · escala 1,25× · 120×30", "contexto SSH");
eq(contextLabel({ ...CTX, local: true, webgl: false }), "Terminal 1 · este equipo · DOM · escala 1,25× · 120×30", "contexto local");

// ───────── Frase ─────────
function group(medians: Partial<Record<SegmentId, number>>, n = MIN_SAMPLES, local = false): GroupSnapshot {
  const g = new LatencyGroups().forContext({ ...CTX, local });
  for (const [id, v] of Object.entries(medians)) for (let i = 0; i < n; i++) g.add(id as SegmentId, v);
  return g.snapshot();
}
const BASE = { key: 2, queue: 0, ipc: 2, reply: 40, parse: 1, render: 9, frame: 33, window: 45, total: 85 };
const FRAMES = { n: 10, median: 16.5, p95: 17, max: 20, total: 10, slow: 0 };
const has = (text: string, part: string, what: string) => eq(text.includes(part), true, `${what}: «${text}»`);
has(verdict(group(BASE, 3), FRAMES), "Faltan muestras: 3 de 20", "pocas muestras");
has(verdict(group(BASE), FRAMES), "red, servidor y paso por el motor", "pesa la respuesta (SSH)");
has(verdict(group(BASE, 20, true), FRAMES), "aquí no hay red", "pesa la respuesta (local)");
eq(weights(group(BASE), FRAMES).find((w) => w.id === "frame")?.ms, 0, "los 2 fotogramas del método no cuentan");
has(verdict(group({ ...BASE, frame: 150 }), FRAMES), "fotogramas que se retrasan", "pesa llegar a la pantalla");
has(verdict(group({ ...BASE, key: 90 }), FRAMES), "hilo principal ocupado", "pesa la tecla");
has(verdict(group({ ...BASE, render: 70 }), null), "dibujado de xterm.js", "pesa el dibujado");
has(verdict(group({ ...BASE, queue: 25, ipc: 12 }), FRAMES), "esperan al envío anterior: p95 25 ms", "cola de envío");

// ───────── Informe ─────────
const snap: LatencySnapshot = { groups: [group(BASE)], frames: FRAMES, longTasks: null, clockMs: 1, seconds: 61.4 };
const report = latencyReport(snap, ["Variables: WEBKIT_DISABLE_DMABUF_RENDERER=1"]);
for (const part of ["WEBKIT_DISABLE_DMABUF_RENDERER=1", "resolución observada 1 ms", "Medido durante 61 s", "Terminal 1 · SSH", "no las informa", "No se mide el compositor"])
  has(report, part, "informe");
eq(/NaN|undefined|\[object/.test(report), false, "informe sin huecos");
has(latencyReport({ ...snap, groups: [] }, []), "Sin teclas medidas", "informe vacío");
eq(longTasksLabel({ n: 0, max: 0, total: 0 }), "ninguna de más de 50 ms", "sin tareas largas no es lo mismo que no saber");
eq(framesLabel(null), "sin fotogramas medidos todavía", "sin fotogramas");

console.log(`${passed} comprobaciones del retraso al escribir`);
