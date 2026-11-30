// Comprobación en el servidor, justo antes de parar, reiniciar o quitar apps de pm2: los números (`pm_id`)
// cambian si pm2 se reinicia (`pm2 resurrect` los vuelve a repartir), así que cada uno debe seguir siendo la
// misma app (nombre, namespace, script y carpeta). Si alguno no casa, no se hace nada. Funciones puras.
import { shQuote, shQuoteMinimal as q } from "../../lib/remote";
import type { Pm2App, Pm2Target } from "./types";

/** Lo que identifica a una app de pm2: el nombre solo no basta (puede haber dos iguales). */
export type Pm2Identity = Pick<Pm2App, "name" | "namespace" | "script" | "cwd">;

/** La app que debe seguir teniendo ese número. */
export interface Pm2Expect extends Pm2Identity {
  id: number;
}

/** pm2 pone «default» si no se indica; las versiones viejas no tienen namespace. */
const ns = (a: Pm2Identity): string => a.namespace ?? "default";

/** Clave de la app: la misma para todas sus copias (modo cluster) y distinta para otra que se llame igual. */
export function appKey(a: Pm2Identity): string {
  return JSON.stringify([a.name, ns(a), a.script, a.cwd]);
}

export function expectApps(a: Pm2Identity, ids: number[]): Pm2Expect[] {
  return ids.map((id) => ({ id, name: a.name, namespace: ns(a), script: a.script, cwd: a.cwd }));
}

/**
 * Lee la salida de `pm2 jlist` (o dump.pm2) y deja la lista en `l`; si no se entiende, ejecuta `bad`.
 * Delante puede haber avisos de pm2.
 */
export const READ_LIST_JS = (bad: string): string =>
  [
    'let s="";process.stdin.setEncoding("utf8");process.stdin.on("data",d=>s+=d).on("end",()=>{',
    "const d=(x,y)=>x===undefined||x===null?y:x;let l;",
    'try{l=JSON.parse(s)}catch(e){const t=s.split("\\n").reverse().find(x=>/^\\[(\\{|\\])/.test(x.trim()));',
    `try{l=JSON.parse(t)}catch(e2){${bad};return}}`,
  ].join("");

/** Sale con 0 si cada app esperada (SSHORUS_WANT) está una sola vez con ese número y es la misma; si no, 3 (o 4 si no se entiende). */
export const CHECK_JS = [
  READ_LIST_JS("process.exitCode=4"),
  "if(!Array.isArray(l)){process.exitCode=4;return}",
  'const n=x=>typeof x==="string"&&x?x:null,w=JSON.parse(process.env.SSHORUS_WANT);',
  "const same=(a,x)=>{const e=a.pm2_env||a;return n(d(a.name,e.name))===x.name&&(n(e.namespace)||'default')===x.namespace",
  "&&n(e.pm_exec_path)===x.script&&n(e.pm_cwd)===x.cwd};",
  "process.exitCode=w.length&&w.every(x=>{const m=l.filter(a=>d(a.pm_id,(a.pm2_env||a).pm_id)===x.id);return m.length===1&&same(m[0],x)})?0:3})",
].join("");

export const PM2_CHANGED = "Las apps de pm2 cambiaron desde que se leyeron (ya no son las mismas con esos números): no se ha tocado nada. Vuelve a leer y repítelo.";
const NOT_RUNNING = "pm2 ya no está en marcha para este usuario: no se ha tocado nada. Vuelve a leer.";
const UNKNOWN = "No se pudo comprobar en el servidor que sean las mismas apps de pm2: no se ha tocado nada. Vuelve a leer y repítelo.";

/**
 * Líneas de sh, ya como el dueño, que acaban el script con error si alguna app no es la que se leyó. Los
 * datos van como JSON entre comillas en una variable de entorno, nunca dentro del código.
 */
export function pm2GuardScript(t: Pm2Target, expect: Pm2Expect[]): string {
  const path = t.nodeDir ? `PATH=${q(t.nodeDir)}:$PATH; ` : "";
  return [
    `( HOME=${q(t.home)}; PM2_HOME=${q(t.pm2Home)}; ${path}export HOME PM2_HOME PATH`,
    // Sin su daemon en marcha, `pm2 jlist` lo arrancaría.
    'D=$(cat "$PM2_HOME/pm2.pid" 2>/dev/null); case "$D" in ""|*[!0-9]*) exit 5;; esac',
    'grep -q "God Daemon" "/proc/$D/cmdline" 2>/dev/null || exit 5',
    "N=$(command -v node 2>/dev/null || command -v bun 2>/dev/null) || exit 4",
    'T=; command -v timeout >/dev/null 2>&1 && T="timeout 20"',
    `$T ${q(t.pm2)} jlist 2>/dev/null </dev/null | SSHORUS_WANT=${shQuote(JSON.stringify(expect))} "$N" -e ${shQuote(CHECK_JS)} >/dev/null 2>&1`,
    `) || { case $? in 3) echo ${shQuote(PM2_CHANGED)};; 5) echo ${shQuote(NOT_RUNNING)};; *) echo ${shQuote(UNKNOWN)};; esac >&2; exit 3; }`,
  ].join("\n");
}
