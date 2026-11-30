// La frase que dice qué tramo pesa más. Pura.
import type { FrameSummary } from "./frames";
import type { GroupSnapshot } from "./groups";
import type { SegmentId } from "./segments";

/** Con menos muestras completas no se concluye nada. */
export const MIN_SAMPLES = 20;
/** Sin fotogramas medidos se supone una pantalla de 60 Hz. */
const DEFAULT_FRAME_MS = 16.7;
/** Desde aquí, la espera para enviar o el envío al motor merecen mención. */
const SEND_SLOW_MS = 10;
/** Desde aquí, p95 de la tecla: el hilo principal iba ocupado. */
const KEY_SLOW_MS = 30;

/** "0,4 ms", "12 ms", "1.250 ms". */
export function ms(v: number): string {
  return `${v.toLocaleString("es", { maximumFractionDigits: v < 10 ? 1 : 0 })} ms`;
}

type PathSegment = Extract<SegmentId, "key" | "reply" | "parse" | "render" | "frame">;

const CULPRIT: Record<PathSegment, (g: GroupSnapshot) => string> = {
  key: () => "la espera de la tecla antes de llegar a la terminal (hilo principal ocupado o método de entrada)",
  reply: (g) =>
    g.context.local
      ? "la respuesta: aquí no hay red, así que es el programa local y el paso por el motor en los dos sentidos"
      : "la respuesta: red, servidor y paso por el motor, que aquí no se pueden separar (compárala con una terminal de «Este equipo»)",
  parse: () => "el procesado de la salida en xterm.js",
  render: () => "la espera del fotograma y el dibujado de xterm.js",
  frame: () => "llegar a la pantalla después de dibujar (fotogramas que se retrasan)",
};

/** Peso de cada tramo del camino (mediana). Los 2 fotogramas del final son del método: solo cuenta lo que sobra. */
export function weights(g: GroupSnapshot, frames: FrameSummary | null): { id: PathSegment; ms: number }[] {
  const frame = frames?.median ?? DEFAULT_FRAME_MS;
  return (Object.keys(CULPRIT) as PathSegment[])
    .map((id) => {
      const m = g.segments[id]?.median ?? 0;
      return { id, ms: id === "frame" ? Math.max(0, m - 2 * frame) : m };
    })
    .sort((a, b) => b.ms - a.ms);
}

export function verdict(g: GroupSnapshot, frames: FrameSummary | null): string {
  const total = g.segments.total;
  if (!total || total.n < MIN_SAMPLES)
    return `Faltan muestras: ${total?.n ?? 0} de ${MIN_SAMPLES}. Escribe esperando a ver cada letra antes de la siguiente.`;
  const top = weights(g, frames)[0];
  const out = [`Lo que más pesa es ${CULPRIT[top.id](g)}: ${ms(top.ms)} de mediana, de un total de ${ms(total.median)}.`];
  if (top.id === "frame") out[0] += " Ya se descontaron los 2 fotogramas que añade el método.";
  const { key, queue, ipc, window } = g.segments;
  if (window && top.id === "reply") out.push(`El resto, lo que pone la ventana, es ${ms(window.median)}; unos 2 fotogramas son del método.`);
  if (queue && queue.p95 >= SEND_SLOW_MS) out.push(`Las teclas esperan al envío anterior: p95 ${ms(queue.p95)}.`);
  if (ipc && ipc.median >= SEND_SLOW_MS) out.push(`El envío al motor es lento: ${ms(ipc.median)} de mediana.`);
  if (key && top.id !== "key" && key.p95 >= KEY_SLOW_MS) out.push(`Algunas teclas esperan al hilo principal: p95 ${ms(key.p95)}.`);
  return out.join(" ");
}
