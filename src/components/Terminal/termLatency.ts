// Pone las marcas del «Retraso al escribir» (Ajustes → Avanzado → Diagnóstico) en una terminal, solo
// mientras se mide. Las muestras y lo que se descarta: features/terminal/latency.
import type { IDisposable, Terminal } from "@xterm/xterm";
import {
  LatencyTracker,
  isSilentKey,
  looksTyped,
  watchMeasuring,
  type LatencyGroup,
  type LatencySession,
} from "../../features/terminal/latency";

export interface LatencyInfo {
  local: boolean;
  tmux: boolean;
  webgl: boolean;
}

export class TermLatency {
  private group: LatencyGroup | null = null;
  private number = 0;
  private readonly tracker = new LatencyTracker({
    add: (segment, ms) => this.group?.add(segment, ms),
    discard: (reason) => this.group?.discard(reason),
  });
  private readonly sub: IDisposable;
  private readonly element: HTMLElement | undefined;
  private ime = false;
  private awaitsOutput = false;

  constructor(
    private readonly term: Terminal,
    private readonly info: () => LatencyInfo,
    private readonly session: LatencySession,
  ) {
    this.element = term.element;
    // Captura en el contenedor: antes que el manejador de xterm.js, que está en su cuadro de texto.
    this.element?.addEventListener("keydown", this.onKeyDown, { capture: true, passive: true });
    this.sub = term.onRender(() => this.rendered());
  }

  /** Texto que entrega xterm.js y que se va a enviar. */
  input(data: string): void {
    const now = performance.now();
    if (!looksTyped(data)) {
      this.tracker.otherInput(now);
      return;
    }
    this.pickGroup();
    this.tracker.typed(now);
    this.awaitsOutput = true;
  }

  /** Empieza un envío al motor; su marca se devuelve en `sendEnd`. */
  sendStart(): number | null {
    return this.tracker.sendStart(performance.now());
  }

  sendEnd(start: number | null | undefined): void {
    this.tracker.sendEnd(start ?? null, performance.now());
  }

  /** Llegó salida. Devuelve qué hacer cuando xterm.js la procese, si hay que seguirla. */
  output(): (() => void) | undefined {
    const d = this.tracker.output(performance.now());
    const reply = this.awaitsOutput;
    this.awaitsOutput = false;
    if (d) return () => this.tracker.parsed(d, performance.now());
    // Muestra descartada: el ritmo de fotogramas sí vale.
    if (reply) this.session.burst();
    return undefined;
  }

  reset(): void {
    this.tracker.reset();
  }

  dispose(): void {
    this.element?.removeEventListener("keydown", this.onKeyDown, true);
    this.sub.dispose();
  }

  private readonly onKeyDown = (ev: KeyboardEvent) => {
    if (isSilentKey(ev.key)) return;
    this.tracker.keyDown(ev.timeStamp);
    this.ime = ev.isComposing || ev.keyCode === 229;
  };

  private rendered() {
    if (!this.tracker.awaitsRender()) return;
    const list = this.tracker.rendered(performance.now());
    if (list.length === 0) return;
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        const now = performance.now();
        for (const d of list) this.tracker.painted(d, now);
        this.session.burst();
      }),
    );
  }

  private pickGroup() {
    if (this.number === 0) this.number = this.session.nextTerminal();
    const { cols, rows } = this.term;
    this.group = this.session.groups.forContext({ terminal: this.number, ...this.info(), dpr: window.devicePixelRatio, cols, rows });
    this.group.keys++;
    if (this.ime) this.group.ime++;
    this.ime = false;
  }
}

/** Entrega a la terminal su medidor al encender la medición y null al apagarla. Devuelve cómo soltarlo. */
export function watchTermLatency(term: Terminal, info: () => LatencyInfo, set: (l: TermLatency | null) => void): () => void {
  let cur: TermLatency | null = null;
  const replace = (session: LatencySession | null) => {
    cur?.dispose();
    cur = session && new TermLatency(term, info, session);
    set(cur);
  };
  const stop = watchMeasuring(replace);
  return () => {
    stop();
    replace(null);
  };
}
