// Empareja las marcas de tiempo de una terminal (tecla, texto, envío, salida, dibujado) y decide qué
// muestras valen. Puro: recibe los tiempos, no mira el reloj. No guarda qué se escribió.
import type { LatencySink } from "./segments";

/** Con salida en los últimos ms antes de la tecla, la siguiente salida puede no ser su eco. */
export const NOISE_MS = 50;
/** Sin salida en este tiempo, la tecla no tiene eco (contraseña, programa ocupado…). */
export const REPLY_TIMEOUT_MS = 2000;
/** Tras pisarse dos teclas no se sabe de cuál es cada eco: se vuelve a medir tras esta calma. */
export const QUIET_MS = 500;
/** Un dibujado más tardío no es de esta muestra (ventana oculta, salida que no cambia nada). */
export const DRAW_TIMEOUT_MS = 1000;
/** Antigüedad máxima de la tecla al llegar su texto. */
const KEY_MAX_AGE_MS = 2000;
/** Dos teclas sin texto entre ellas, tan juntas: no se sabe de cuál es el texto que llegue. */
const KEY_AMBIGUOUS_MS = 100;
/** Los relojes del evento y de `performance.now()` se redondean: se tolera este desfase. */
const CLOCK_SLACK_MS = 2;
/** Un envío más tardío es de una shell que se reabrió. */
const SEND_MAX_AGE_MS = 10_000;
const UNSENT_MAX = 64;

interface Waiting {
  key: number | null;
  data: number;
  /** Su respuesta se puede medir. */
  clean: boolean;
}

/** Una muestra con respuesta, camino de la pantalla. */
export interface Drawing {
  key: number | null;
  data: number;
  output: number;
  parsed: number;
  rendered: number;
}

export class LatencyTracker {
  private key: number | null = null;
  private keyAmbiguous = false;
  private unsent: number[] = [];
  private waiting: Waiting | null = null;
  private overlap = false;
  private lastInput = -Infinity;
  private lastOutput = -Infinity;
  private toRender: Drawing[] = [];

  constructor(private readonly sink: LatencySink) {}

  /** Tecla pulsada (hora del evento del teclado). */
  keyDown(at: number): void {
    this.keyAmbiguous = this.key !== null && at - this.key < KEY_AMBIGUOUS_MS;
    this.key = at;
  }

  /** xterm.js entregó el texto de una tecla (va a enviarse). */
  typed(now: number): void {
    const key = this.takeKey(now);
    if (key !== null) this.sink.add("key", Math.max(0, now - key));
    if (this.unsent.length < UNSENT_MAX) this.unsent.push(now);

    this.settle(now);
    const noisy = now - this.lastOutput < NOISE_MS;
    const clean = !this.overlap && !noisy;
    if (!clean) this.sink.discard(this.overlap ? "overlap" : "noise");
    this.waiting = { key, data: now, clean };
    this.lastInput = now;
  }

  /** Texto que no es una tecla (pegado, respuesta automática de la terminal): ensucia lo que venga. */
  otherInput(now: number): void {
    this.settle(now);
    if (this.waiting?.clean) this.sink.discard("overlap");
    this.waiting = null;
    this.overlap = true;
    this.lastInput = now;
  }

  /** Empieza un envío. Devuelve su marca (null si no lleva teclas medidas). */
  sendStart(now: number): number | null {
    let any = false;
    for (const at of this.unsent) {
      if (now - at > SEND_MAX_AGE_MS) continue;
      any = true;
      this.sink.add("queue", Math.max(0, now - at));
    }
    this.unsent.length = 0;
    return any ? now : null;
  }

  sendEnd(start: number | null, now: number): void {
    if (start !== null) this.sink.add("ipc", now - start);
  }

  /** Llegó salida. Devuelve la muestra a seguir hasta la pantalla, si es la respuesta a una tecla. */
  output(now: number): Drawing | null {
    this.lastOutput = now;
    const w = this.waiting;
    this.waiting = null;
    if (!w?.clean) return null;
    if (now - w.data > REPLY_TIMEOUT_MS) {
      this.sink.discard("noReply");
      return null;
    }
    this.sink.add("reply", now - w.data);
    return { key: w.key, data: w.data, output: now, parsed: 0, rendered: 0 };
  }

  /** xterm.js terminó de procesar esa salida. */
  parsed(d: Drawing, now: number): void {
    d.parsed = now;
    this.sink.add("parse", now - d.output);
    this.toRender.push(d);
  }

  /** ¿Hay muestras esperando a que xterm.js dibuje? */
  awaitsRender(): boolean {
    return this.toRender.length > 0;
  }

  /** xterm.js dibujó. Devuelve las muestras dibujadas (esperan a `painted`). */
  rendered(now: number): Drawing[] {
    const list = this.toRender;
    this.toRender = [];
    return list.filter((d) => {
      if (now - d.parsed > DRAW_TIMEOUT_MS) {
        this.sink.discard("noDraw");
        return false;
      }
      d.rendered = now;
      this.sink.add("render", now - d.parsed);
      return true;
    });
  }

  /** Segundo fotograma tras dibujar: fin de la muestra. */
  painted(d: Drawing, now: number): void {
    if (now - d.rendered > DRAW_TIMEOUT_MS) {
      this.sink.discard("noDraw");
      return;
    }
    this.sink.add("frame", now - d.rendered);
    // Sin la hora de la tecla no hay total (p. ej. letras con acento escritas en dos pasos).
    if (d.key === null) return;
    const total = Math.max(0, now - d.key);
    this.sink.add("total", total);
    this.sink.add("window", Math.max(0, total - (d.output - d.data)));
  }

  /** La shell cambió (reconexión, salida): lo que estaba a medias ya no vale. */
  reset(): void {
    this.key = null;
    this.unsent.length = 0;
    this.waiting = null;
    this.toRender = [];
    this.overlap = false;
  }

  private takeKey(now: number): number | null {
    const key = this.key;
    const ambiguous = this.keyAmbiguous;
    this.key = null;
    this.keyAmbiguous = false;
    if (key === null || ambiguous) return null;
    const age = now - key;
    return age < -CLOCK_SLACK_MS || age > KEY_MAX_AGE_MS ? null : key;
  }

  /** Pone al día `overlap` y cierra la tecla anterior si aún no tuvo respuesta. */
  private settle(now: number): void {
    if (this.overlap && now - Math.max(this.lastInput, this.lastOutput) >= QUIET_MS) this.overlap = false;
    const w = this.waiting;
    if (!w) return;
    const timedOut = now - w.data > REPLY_TIMEOUT_MS;
    if (w.clean) this.sink.discard(timedOut ? "noReply" : "overlap");
    if (!timedOut) this.overlap = true;
    w.clean = false;
  }
}
