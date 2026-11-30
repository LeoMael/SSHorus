// Muestras separadas por terminal y por cómo se dibuja: mezclar SSH y local, o WebGL y DOM, no diría nada.
// Puro. La terminal es un número, nunca el nombre del servidor.
import { DISCARDS, SEGMENTS, type DiscardReason, type LatencySink, type SegmentId } from "./segments";
import { Ring, type Summary } from "./stats";

export interface LatencyContext {
  /** Número de la terminal (1, 2…) en el orden en que se escribió en ellas. */
  terminal: number;
  local: boolean;
  /** Persistente (tmux abierto por SSHorus; uno abierto a mano no se ve). */
  tmux: boolean;
  webgl: boolean;
  dpr: number;
  cols: number;
  rows: number;
}

export interface GroupSnapshot {
  context: LatencyContext;
  segments: Record<SegmentId, Summary | null>;
  discards: Record<DiscardReason, number>;
  keys: number;
  /** Teclas que pasaron por el método de entrada (IBus, Fcitx…). */
  ime: number;
}

const KEEP = 400;
const MAX_GROUPS = 8;

const table = <K extends string, V>(items: readonly { id: K }[], make: () => V) =>
  Object.fromEntries(items.map((i) => [i.id, make()])) as Record<K, V>;

function same(a: LatencyContext, b: LatencyContext): boolean {
  return a.terminal === b.terminal && a.local === b.local && a.tmux === b.tmux && a.webgl === b.webgl && a.dpr === b.dpr && a.cols === b.cols && a.rows === b.rows;
}

export class LatencyGroup implements LatencySink {
  keys = 0;
  ime = 0;
  private readonly rings = table(SEGMENTS, () => new Ring(KEEP));
  private readonly discards = table(DISCARDS, () => 0);

  constructor(readonly context: LatencyContext) {}

  add(segment: SegmentId, ms: number): void {
    this.rings[segment].push(ms);
  }

  discard(reason: DiscardReason): void {
    this.discards[reason]++;
  }

  snapshot(): GroupSnapshot {
    const segments = table<SegmentId, Summary | null>(SEGMENTS, () => null);
    for (const s of SEGMENTS) segments[s.id] = this.rings[s.id].summary();
    return { context: { ...this.context }, segments, discards: { ...this.discards }, keys: this.keys, ime: this.ime };
  }
}

export class LatencyGroups {
  /** El usado más recientemente, al final. */
  private list: LatencyGroup[] = [];

  forContext(c: LatencyContext): LatencyGroup {
    const last = this.list[this.list.length - 1];
    if (last && same(last.context, c)) return last;
    const i = this.list.findIndex((g) => same(g.context, c));
    const group = i >= 0 ? this.list.splice(i, 1)[0] : new LatencyGroup({ ...c });
    this.list.push(group);
    if (this.list.length > MAX_GROUPS) this.list.shift();
    return group;
  }

  /** El último en el que se escribió, primero. */
  snapshot(): GroupSnapshot[] {
    return this.list.map((g) => g.snapshot()).reverse();
  }
}
