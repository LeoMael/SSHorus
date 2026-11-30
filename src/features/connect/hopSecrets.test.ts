// Secretos de los servidores intermedios. Ejecutar: npm test -- hopSecrets
import type { HopRef } from "../../api/types";
import { HopSecretBox } from "./hopSecrets";

let passed = 0;
function eq(got: unknown, want: unknown, what: string) {
  if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`${what}: esperaba ${JSON.stringify(want)}, llegó ${JSON.stringify(got)}`);
  passed++;
}

const hop = (profileId: string, index: number, dest = false): HopRef => ({ profileId, name: profileId, host: profileId, port: 22, index, dest, opened: true });
const a = hop("a", 0);
const b = hop("b", 1);
const dest = hop("destino", 2, true);

const box = new HopSecretBox();
eq(box.all(), undefined, "sin nada escrito");
box.set(a, { password: "pa", save: true });
box.set(a, { otp: "111" });
box.set(b, { otp: "222" });
eq(box.all(), { a: { password: "pa", save: true, otp: "111" }, b: { otp: "222" } }, "cada uno lo suyo");

eq(box.failedAt(a), true, "falló el primero, y llevaba código");
eq(box.get("a").otp, undefined, "su código ya se usó");
eq(box.get("a").password, "pa", "la contraseña se conserva");
eq(box.get("b").otp, "222", "el del siguiente no se llegó a mandar");
eq(box.failedAt(a), false, "sin código esta vez");

box.set(a, { otp: "333" });
eq(box.failedAt(dest), false, "el destino no es un salto de la caja");
eq([box.get("a").otp, box.get("b").otp], [undefined, undefined], "si falla el destino, se gastaron todos");

// Faltaba un dato antes de abrir nada: los códigos no se mandaron.
box.set(a, { otp: "444" });
eq(box.failedAt({ ...b, opened: false }), false, "no se abrió nada");
eq(box.get("a").otp, "444", "el código sigue valiendo");

// Varias pruebas seguidas con la misma caja («Añadir a SSHorus» con varios usuarios).
box.succeeded();
eq([box.get("a").otp, box.get("a").password], [undefined, "pa"], "el código se usó; la contraseña sirve para la siguiente");
eq(box.isDeclined("b"), false, "no se ha rechazado");
box.decline("b");
eq([box.isDeclined("b"), box.isDeclined("a")], [true, false], "el que se canceló no se vuelve a preguntar");

console.log(`hopSecrets: ${passed} comprobaciones correctas`);
