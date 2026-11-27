// Pruebas de Servicios → «Apps de pm2»: qué acciones salen según el estado, los cambios como el dueño
// (sin sudo si son tuyas), quitar con confirmación escrita y guardar la lista o volver a arrancar pm2.
import { DISCOVER, USER_ANA, USER_CAROL } from "../procManager/fixtures";
import { groupApps } from "../procManager/pm2Group";
import { parseDiscovery, parsePm2User } from "../procManager/pm2Parse";
import { pm2ActionsFor, pm2AppChange, pm2ResurrectChange, pm2SaveChange } from "./pm2";

const nodeModule = (name: string) => import(/* @vite-ignore */ name);
const { spawnSync } = await nodeModule("node:child_process");

let n = 0;
function eq(got: unknown, want: unknown, what: string) {
  if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`${what}: esperaba ${JSON.stringify(want)}, llegó ${JSON.stringify(got)}`);
  n++;
}
const ok = (c: boolean, what: string) => eq(c, true, what);

const found = parseDiscovery(DISCOVER);
const ana = parsePm2User(USER_ANA, found.users.find((u) => u.name === "ana")!);
const carol = parsePm2User(USER_CAROL, found.users.find((u) => u.name === "carol")!);
const [worker, api, cron] = groupApps(ana.apps);

eq(pm2ActionsFor(api, false), ["stop", "restart", "delete"], "en marcha: parar, reiniciar, quitar");
eq(pm2ActionsFor(cron, false), ["restart", "stop", "delete"], "caída: reiniciar primero");
eq(pm2ActionsFor({ ...api, status: "stopped" }, false), ["start", "delete"], "parada: arrancar");
eq(pm2ActionsFor(groupApps(carol.apps)[0], true), [], "lista guardada: sin acciones por app");

{
  const c = pm2AppChange(ana, "ana", worker, "restart")!;
  eq([c.asMe, c.change.steps.length, c.change.danger], [true, 1, false], "tuya: sin sudo");
  ok(c.change.steps[0].endsWith("pm2 restart 1 2"), "por número, todas las copias");
  ok(c.change.explain.includes("sus 2 copias"), "se avisa de las copias");
  eq(c.change.title, "Reiniciar worker en pm2", "título");
  const del = pm2AppChange(ana, "root", api, "delete")!;
  eq([del.asMe, del.change.danger], [false, true], "de otro usuario: con sudo y confirmación escrita");
  ok(del.change.steps[0].includes("runuser -u ana") && del.change.steps[0].includes("pm2 delete 3 && "), "como ana: quitar y guardar");
  ok(del.change.title.endsWith("(de ana)"), "título con el dueño");
  eq(spawnSync("sh", ["-n", "-c", del.change.steps[0]]).status, 0, "sintaxis del cambio");
  ok(pm2SaveChange(ana, "ana")!.change.steps[0].endsWith("pm2 save --force"), "guardar la lista");
  ok(pm2ResurrectChange(carol, "carol")!.change.steps[0].endsWith("/usr/local/bin/pm2 resurrect"), "volver a arrancar con lo guardado");
  eq(pm2SaveChange({ ...ana, install: null }, "ana"), null, "sin pm2 leído: sin cambio");
}

console.log(`${n} comprobaciones`);
