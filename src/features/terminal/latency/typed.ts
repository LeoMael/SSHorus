// ¿Lo que entrega xterm.js es una tecla? También entrega pegados y respuestas automáticas (posición del
// cursor, foco, ratón). Solo mira la forma del texto; no se guarda.

/** Flechas, Inicio, Fin, F1–F4, Supr, AvPág… (con o sin modificadores). */
const SPECIAL = /^\x1b(?:O[A-Z]|\[[0-9;]*[A-DFHPQSZ~])$/;
/** Principio y fin del «pegado entre corchetes». */
const PASTE_MARK = /^\x1b\[20[01]~/;

export function looksTyped(data: string): boolean {
  const chars = data.codePointAt(0)! > 0xffff ? data.length - 1 : data.length;
  if (chars <= 1) return data.length > 0;
  if (data[0] !== "\x1b") return false;
  // Alt+letra: ESC y un carácter.
  if (data.length === 2) return true;
  return SPECIAL.test(data) && !PASTE_MARK.test(data);
}

const SILENT = new Set(["Shift", "Control", "Alt", "AltGraph", "Meta", "CapsLock", "NumLock", "ScrollLock", "Dead", "Compose", "Fn"]);

/** Teclas que no escriben nada por sí solas: no son el principio de una muestra. */
export function isSilentKey(key: string): boolean {
  return SILENT.has(key);
}
