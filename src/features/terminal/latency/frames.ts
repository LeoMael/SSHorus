// Ritmo de fotogramas: intervalos entre requestAnimationFrame seguidos. Puro.
import { Ring, type Summary } from "./stats";

/** Más que esto no es un fotograma lento: la ventana estuvo oculta o minimizada. */
const HIDDEN_MS = 1000;
const SLOW_MS = 33;
const KEEP = 1200;

export interface FrameSummary extends Summary {
  /** Intervalos medidos desde que se empezó (n son solo los guardados). */
  total: number;
  /** De ellos, los de más de 33 ms. */
  slow: number;
}

export class FrameStats {
  private readonly ring = new Ring(KEEP);
  private total = 0;
  private slow = 0;

  add(ms: number): void {
    if (!(ms > 0) || ms >= HIDDEN_MS) return;
    this.ring.push(ms);
    this.total++;
    if (ms > SLOW_MS) this.slow++;
  }

  summary(): FrameSummary | null {
    const s = this.ring.summary();
    return s && { ...s, total: this.total, slow: this.slow };
  }
}
