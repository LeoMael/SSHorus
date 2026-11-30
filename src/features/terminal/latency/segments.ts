// Tramos del «Retraso al escribir» (Diagnóstico): qué se mide, en orden, y por qué se descarta una muestra.

export const SEGMENTS = [
  { id: "key", label: "Tecla → terminal", note: "Desde el evento del teclado hasta que xterm.js entrega el texto (cola del hilo principal y método de entrada)." },
  { id: "queue", label: "Espera para enviar", note: "Hasta empezar a enviar: espera a que acabe el envío anterior. Va dentro de «Respuesta»." },
  { id: "ipc", label: "Envío al motor", note: "Ida y vuelta de la llamada al motor, una por envío (puede llevar varias teclas). Va dentro de «Respuesta»." },
  { id: "reply", label: "Respuesta (aprox.)", note: "Hasta el primer trozo de salida: envío, red, servidor y entrega a la ventana. Puede no ser el eco de la tecla." },
  { id: "parse", label: "Procesar la salida", note: "xterm.js analiza lo recibido." },
  { id: "render", label: "Esperar y dibujar", note: "Hasta que xterm.js dibuja; incluye esperar al siguiente fotograma." },
  { id: "frame", label: "Hasta 2 fotogramas después", note: "Aproximación a «en pantalla»: por construcción suma unos 2 fotogramas. No incluye el compositor ni la pantalla." },
  { id: "window", label: "Todo menos la respuesta", note: "Total sin el tramo «Respuesta»: lo que pone la ventana." },
  { id: "total", label: "Total: tecla → dibujado", note: "Suma de «Tecla», «Respuesta», «Procesar», «Esperar y dibujar» y los 2 fotogramas." },
] as const;

export type SegmentId = (typeof SEGMENTS)[number]["id"];

export const DISCARDS = [
  { id: "noise", label: "había salida justo antes" },
  { id: "overlap", label: "otra tecla sin esperar la respuesta" },
  { id: "noReply", label: "sin respuesta a tiempo" },
  { id: "noDraw", label: "sin dibujado a tiempo" },
] as const;

export type DiscardReason = (typeof DISCARDS)[number]["id"];

/** Dónde deja el medidor cada duración. Nunca recibe teclas ni texto: solo milisegundos. */
export interface LatencySink {
  add(segment: SegmentId, ms: number): void;
  discard(reason: DiscardReason): void;
}
