// Informe en texto plano del «Retraso al escribir». Puro. Sin teclas, texto ni nombres de servidor.
import type { FrameSummary } from "./frames";
import type { GroupSnapshot, LatencyContext } from "./groups";
import { DISCARDS, SEGMENTS } from "./segments";
import { ms, verdict } from "./verdict";

export interface LatencySnapshot {
  groups: GroupSnapshot[];
  frames: FrameSummary | null;
  /** null: el motor de la ventana no informa de tareas largas. */
  longTasks: { n: number; max: number; total: number } | null;
  /** Resolución observada del reloj (null: no se pudo ver). */
  clockMs: number | null;
  seconds: number;
}

export function contextLabel(c: LatencyContext): string {
  return [
    `Terminal ${c.terminal}`,
    c.local ? "este equipo" : "SSH",
    c.local ? null : c.tmux ? "con tmux" : "sin tmux",
    c.webgl ? "WebGL" : "DOM",
    `escala ${c.dpr.toLocaleString("es", { maximumFractionDigits: 2 })}×`,
    `${c.cols}×${c.rows}`,
  ]
    .filter(Boolean)
    .join(" · ");
}

export function discardsLabel(g: GroupSnapshot): string {
  return DISCARDS.filter((d) => g.discards[d.id] > 0)
    .map((d) => `${g.discards[d.id]} ${d.label}`)
    .join(" · ");
}

export function framesLabel(f: FrameSummary | null): string {
  if (!f) return "sin fotogramas medidos todavía";
  const pct = ((f.slow * 100) / f.total).toLocaleString("es", { maximumFractionDigits: 1 });
  return `mediana ${ms(f.median)}, p95 ${ms(f.p95)}, máximo ${ms(f.max)}; ${f.slow} de ${f.total} pasan de 33 ms (${pct} %)`;
}

export function longTasksLabel(l: LatencySnapshot["longTasks"]): string {
  if (!l) return "este motor de ventana no las informa (no significa que no haya)";
  return l.n ? `${l.n}, la mayor de ${ms(l.max)}, ${ms(l.total)} en total` : "ninguna de más de 50 ms";
}

export function clockLabel(clockMs: number | null): string {
  return clockMs === null ? "resolución desconocida" : `resolución observada ${ms(clockMs)}: un tramo menor sale como 0`;
}

const COLS = [34, 6, 12, 12, 12];
const row = (cells: string[]) => cells.map((c, i) => (i === 0 ? c.padEnd(COLS[i]) : c.padStart(COLS[i]))).join("");

function groupLines(g: GroupSnapshot, frames: FrameSummary | null): string[] {
  const out = [contextLabel(g.context), verdict(g, frames), "", row(["Tramo", "n", "mediana", "p95", "máximo"])];
  for (const s of SEGMENTS) {
    const v = g.segments[s.id];
    out.push(row(v ? [s.label, String(v.n), ms(v.median), ms(v.p95), ms(v.max)] : [s.label, "0", "—", "—", "—"]));
  }
  out.push(`Teclas: ${g.keys} (${g.ime} por el método de entrada). Descartadas: ${discardsLabel(g) || "ninguna"}.`);
  return out;
}

/** `system`: líneas de entorno (motor de la ventana, variables, tarjeta gráfica). */
export function latencyReport(s: LatencySnapshot, system: string[]): string {
  return [
    "SSHorus: retraso al escribir",
    ...system,
    `Reloj: ${clockLabel(s.clockMs)}`,
    `Medido durante ${Math.round(s.seconds)} s`,
    `Fotogramas al escribir: ${framesLabel(s.frames)}`,
    `Tareas largas: ${longTasksLabel(s.longTasks)}`,
    ...(s.groups.length ? s.groups.flatMap((g) => ["", ...groupLines(g, s.frames)]) : ["", "Sin teclas medidas."]),
    "",
    "Qué es cada tramo:",
    ...SEGMENTS.map((x) => `- ${x.label}: ${x.note}`),
    "No se mide el compositor, la pantalla ni el teclado. No se guarda qué se escribió.",
    "",
  ].join("\n");
}
