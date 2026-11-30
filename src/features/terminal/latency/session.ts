// Medición en marcha del «Retraso al escribir» y su interruptor. Apagada no hay nada suscrito: las
// terminales solo tienen registrado un aviso de «se encendió» (`watchMeasuring`).
import { FrameStats } from "./frames";
import { LatencyGroups } from "./groups";
import type { LatencySnapshot } from "./report";

/** Tras cada dibujado se miden estos fotogramas seguidos. No hay un bucle fijo: mantendría despierto el
 *  ritmo de la ventana y cambiaría la espera que se quiere medir. */
const FRAMES_PER_BURST = 20;

/** Resolución de `performance.now()` (WebKit la redondea). Se espera activamente unos pocos ms, una vez. */
function clockResolution(): number | null {
  const start = performance.now();
  let prev = start;
  let best = Infinity;
  for (let changes = 0; changes < 5; ) {
    const now = performance.now();
    if (now - start > 20) break;
    if (now === prev) continue;
    best = Math.min(best, now - prev);
    prev = now;
    changes++;
  }
  return Number.isFinite(best) ? best : null;
}

export class LatencySession {
  readonly groups = new LatencyGroups();
  private readonly frames = new FrameStats();
  private readonly startedAt = performance.now();
  private readonly observer: PerformanceObserver | null;
  private longTasks: LatencySnapshot["longTasks"] = null;
  private framesLeft = 0;
  private raf = 0;
  private prevFrame = 0;
  private terminals = 0;

  constructor(private readonly clockMs: number | null) {
    this.observer = this.watchLongTasks();
  }

  nextTerminal(): number {
    return ++this.terminals;
  }

  /** Mide el ritmo de fotogramas durante un momento (alarga la ráfaga si ya está en marcha). */
  burst(): void {
    this.framesLeft = FRAMES_PER_BURST;
    if (this.raf) return;
    this.prevFrame = 0;
    this.raf = requestAnimationFrame(this.onFrame);
  }

  snapshot(): LatencySnapshot {
    return {
      groups: this.groups.snapshot(),
      frames: this.frames.summary(),
      longTasks: this.longTasks && { ...this.longTasks },
      clockMs: this.clockMs,
      seconds: (performance.now() - this.startedAt) / 1000,
    };
  }

  stop(): void {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.observer?.disconnect();
  }

  private readonly onFrame = (now: number) => {
    if (this.prevFrame) this.frames.add(now - this.prevFrame);
    this.prevFrame = now;
    this.raf = --this.framesLeft > 0 ? requestAnimationFrame(this.onFrame) : 0;
  };

  private watchLongTasks(): PerformanceObserver | null {
    try {
      if (!PerformanceObserver.supportedEntryTypes.includes("longtask")) return null;
      const stats = { n: 0, max: 0, total: 0 };
      const observer = new PerformanceObserver((list) => {
        for (const e of list.getEntries()) {
          stats.n++;
          stats.total += e.duration;
          stats.max = Math.max(stats.max, e.duration);
        }
      });
      observer.observe({ type: "longtask" });
      this.longTasks = stats;
      return observer;
    } catch {
      return null;
    }
  }
}

type Watcher = (session: LatencySession | null) => void;

let current: LatencySession | null = null;
const watchers = new Set<Watcher>();

function start(next: LatencySession | null) {
  current?.stop();
  current = next;
  for (const w of watchers) w(next);
}

export function latencySession(): LatencySession | null {
  return current;
}

/** Enciende (o empieza de cero si ya lo estaba) o apaga la medición. */
export function setLatencyMeasuring(on: boolean): void {
  if (on) start(new LatencySession(clockResolution()));
  else if (current) start(null);
}

/** Avisa al encender, apagar y empezar de cero (y ahora, si ya está en marcha). */
export function watchMeasuring(fn: Watcher): () => void {
  watchers.add(fn);
  if (current) fn(current);
  return () => {
    watchers.delete(fn);
  };
}
