// Números del «Retraso al escribir»: buffer acotado de duraciones y su resumen. Puro.

/** Percentil `p` (0–100) de una lista ya ordenada. */
export function percentile(sorted: ArrayLike<number>, p: number): number {
  if (!sorted.length) return 0;
  const i = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[i];
}

export interface Summary {
  n: number;
  median: number;
  p95: number;
  max: number;
}

/** Últimas `size` duraciones. La memoria se reserva al crearlo: añadir no genera basura. */
export class Ring {
  private readonly values: Float64Array;
  private next = 0;
  private count = 0;

  constructor(size: number) {
    this.values = new Float64Array(size);
  }

  push(v: number): void {
    this.values[this.next] = v;
    this.next = (this.next + 1) % this.values.length;
    if (this.count < this.values.length) this.count++;
  }

  summary(): Summary | null {
    if (this.count === 0) return null;
    const s = this.values.slice(0, this.count).sort();
    return { n: this.count, median: percentile(s, 50), p95: percentile(s, 95), max: s[s.length - 1] };
  }
}
