// Pruebas de la comprobación en el servidor antes de actuar sobre apps de pm2: se ejecuta de verdad con un
// pm2 de mentira (su `jlist` y un registro de lo que se le pide) y un daemon de mentira.
import { JLIST } from "./fixtures";
import { appKey, expectApps, pm2GuardScript, type Pm2Expect } from "./pm2Guard";
import { pm2Lines } from "./pm2Script";
import type { Pm2Target } from "./types";

const nodeModule = (name: string) => import(/* @vite-ignore */ name);
const { spawn, spawnSync } = await nodeModule("node:child_process");
const { mkdtempSync, writeFileSync, readFileSync, rmSync, existsSync } = await nodeModule("node:fs");
const { tmpdir } = await nodeModule("node:os");
const { dirname, join } = await nodeModule("node:path");
const proc = (globalThis as unknown as { process: { execPath: string } }).process;

let n = 0;
function eq(got: unknown, want: unknown, what: string) {
  if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`${what}: esperaba ${JSON.stringify(want)}, llegó ${JSON.stringify(got)}`);
  n++;
}
const ok = (c: boolean, what: string) => eq(c, true, what);

interface Raw {
  pm_id: number;
  name: string;
  pm2_env: { namespace?: string; pm_exec_path: string; pm_cwd: string };
}
const raw = (id: number, name: string, dir: string, namespace: string | undefined = "default"): Raw => ({
  pm_id: id,
  name,
  pm2_env: { namespace, pm_exec_path: `${dir}/server.js`, pm_cwd: dir },
});
const want = (name: string, dir: string, ids: number[], namespace: string | null = "default"): Pm2Expect[] => expectApps({ name, namespace, script: `${dir}/server.js`, cwd: dir }, ids);

const dir = mkdtempSync(join(tmpdir(), "sshorus-pm2-"));
// El daemon de mentira: un proceso cuya línea de comandos dice «God Daemon».
const daemon = spawn(proc.execPath, ["-e", "setInterval(()=>{},1000)"], { argv0: `PM2 v5.4.3: God Daemon (${dir})`, stdio: "ignore" });
try {
  const log = join(dir, "log");
  const list = join(dir, "list");
  const pm2 = join(dir, "pm2");
  writeFileSync(pm2, `#!/bin/sh\nif [ "$1" = jlist ]; then cat '${list}'; else echo "$*" >>'${log}'; fi\n`, { mode: 0o755 });
  writeFileSync(join(dir, "pm2.pid"), String(daemon.pid));
  const t: Pm2Target = { user: "ana", uid: 1000, home: dir, pm2Home: dir, pm2, nodeDir: dirname(proc.execPath), self: true };

  /** Ejecuta `pm2 delete` + `save` con esa lista en el servidor: qué se le pidió a pm2 y el resultado. */
  const run = (apps: Raw[] | string, expect: Pm2Expect[], target = t) => {
    writeFileSync(list, typeof apps === "string" ? apps : `>>>> In-memory PM2 is out-of-date\n${JSON.stringify(apps)}\n`);
    rmSync(log, { force: true });
    const r = spawnSync("sh", ["-c", `set -e\n${pm2Lines(target, [["delete", ...expect.map((e) => String(e.id))], ["save", "--force"]], expect).script}`], { encoding: "utf8" });
    return { done: existsSync(log) ? (readFileSync(log, "utf8") as string).trim().split("\n") : [], status: r.status as number, err: r.stderr as string };
  };

  const prod = raw(0, "api", "/srv/prod");
  const staging = raw(5, "api", "/srv/staging");
  eq(run([prod, staging], want("api", "/srv/staging", [5])), { done: ["delete 5", "save --force"], status: 0, err: "" }, "la misma app: se hace");

  const refused = (apps: Raw[] | string, expect: Pm2Expect[], what: string, text = "Vuelve a leer") => {
    const r = run(apps, expect);
    eq([r.done, r.status], [[], 3], `${what}: no se toca nada`);
    ok(r.err.includes(text), `${what}: se pide volver a leer`);
  };
  // Tras un reinicio, `pm2 resurrect` las renumera.
  refused([raw(0, "worker", "/srv/worker"), raw(1, "api", "/srv/prod")], want("api", "/srv/prod", [0]), "renumeradas");
  refused([prod, raw(5, "api", "/srv/otra")], want("api", "/srv/staging", [5]), "mismo nombre y número, otra carpeta");
  refused([prod, raw(5, "api", "/srv/staging", "pruebas")], want("api", "/srv/staging", [5]), "otro namespace");
  refused([prod], want("api", "/srv/staging", [5]), "ya no existe");
  refused([raw(1, "w", "/srv/w"), raw(2, "otra", "/srv/w")], want("w", "/srv/w", [1, 2]), "una de varias copias ya no es la misma");
  refused("[PM2] error raro", want("api", "/srv/prod", [0]), "salida que no se entiende");
  eq(run([{ ...prod, pm2_env: { pm_exec_path: "/srv/prod/server.js", pm_cwd: "/srv/prod" } }], want("api", "/srv/prod", [0], null)).status, 0, "pm2 viejo sin namespace: vale");

  // Los nombres van como datos: espacios, comillas, saltos de línea y órdenes de shell.
  for (const name of ["mi api", "l'api \"x\"", "a\nb\n@@end", "$(touch /tmp/no)`id`;\\", "ñandú 🚀"]) {
    eq(run([raw(7, name, "/srv/a b'c")], want(name, "/srv/a b'c", [7])).done, ["delete 7", "save --force"], `nombre raro ${JSON.stringify(name)}`);
    refused([raw(7, `${name}x`, "/srv/a b'c")], want(name, "/srv/a b'c", [7]), `nombre parecido a ${JSON.stringify(name)}`);
  }

  // Con la salida real de pm2 (con avisos delante).
  eq(run(JLIST, expectApps({ name: "api-web", namespace: "default", script: "/home/ana/apps/web/app/server.js", cwd: "/home/ana/apps/web" }, [3])).status, 0, "pm2 jlist real");

  // Sin su daemon no se ejecuta pm2 (lo arrancaría).
  writeFileSync(join(dir, "pm2.pid"), "999999999");
  refused([prod], want("api", "/srv/prod", [0]), "daemon parado", "ya no está en marcha");

  // Como otro usuario, la comprobación va dentro de lo que se ejecuta como él.
  const other = pm2Lines({ ...t, self: false }, [["stop", "0"]], want("l'api", "/srv/prod", [0]));
  eq(spawnSync("sh", ["-n", "-c", other.script]).status, 0, "sintaxis como otro usuario");
  ok(other.script.startsWith("if command -v runuser") && other.script.includes("SSHORUS_WANT=") && !other.exact.includes("SSHORUS_WANT="), "comprobación dentro de runuser");
  eq(spawnSync("dash", ["-n", "-c", pm2GuardScript(t, want("a", "/b", [1]))]).status ?? 0, 0, "sintaxis de dash");
  ok(appKey({ name: "a", namespace: null, script: null, cwd: null }) === appKey({ name: "a", namespace: "default", script: null, cwd: null }), "sin namespace es «default»");
} finally {
  daemon.kill();
  rmSync(dir, { recursive: true, force: true });
}

console.log(`${n} comprobaciones`);
