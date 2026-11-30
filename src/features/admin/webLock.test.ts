// Prueba del cerrojo de la configuración web con el flock del sistema (util-linux) y con uno como el de
// busybox (Alpine), que no tiene `-w`: en los dos espera a la otra tarea y, si no acaba, lo dice.
import { WEB_LOCK, webLockSteps } from "./webTrafficSetup";

const nodeModule = (name: string) => import(/* @vite-ignore */ name);
const { spawnSync } = await nodeModule("node:child_process");
const fs = await nodeModule("node:fs");
const { tmpdir } = await nodeModule("node:os");
const env = (globalThis as unknown as { process: { env: Record<string, string> } }).process.env;

let n = 0;
function eq(got: unknown, want: unknown, what: string) {
  if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`${what}: esperaba ${JSON.stringify(want)}, llegó ${JSON.stringify(got)}`);
  n++;
}

const real = (spawnSync("sh", ["-c", "command -v flock"], { encoding: "utf8" }).stdout as string).trim();
const tmp = fs.mkdtempSync(`${tmpdir()}/sshorus-lock-`);
try {
  fs.mkdirSync(`${tmp}/bin`);
  const busybox = [
    "#!/bin/sh",
    'case "$1" in --help) echo "Usage: flock [-sxun] FD | { FILE [-c] PROG ARGS }" >&2; exit 1;; -w) echo "flock: unrecognized option: w" >&2; exit 1;; esac',
    `exec ${real} "$@"`,
  ].join("\n");
  fs.writeFileSync(`${tmp}/bin/flock`, `${busybox}\n`, { mode: 0o755 });
  const lock = `${tmp}/web.lock`;
  const script = (secs: number) => `falla() { echo "$1"; exit 1; }\n${webLockSteps("falla busy", secs).join("\n").replaceAll(WEB_LOCK, lock)}\necho dentro`;
  const run = (path: string, secs: number, heldFor: number) => {
    if (heldFor) {
      spawnSync("sh", ["-c", `(${real} 9; sleep ${heldFor}) 9>${lock} >/dev/null 2>&1 &`]);
      spawnSync("sleep", ["0.2"]);
    }
    return (spawnSync("sh", ["-c", script(secs)], { encoding: "utf8", env: { ...env, PATH: path } }).stdout as string).trim();
  };
  for (const [what, path] of [["util-linux", env.PATH], ["busybox", `${tmp}/bin:${env.PATH}`]]) {
    eq(run(path, 5, 0), "dentro", `${what}: libre`);
    eq(run(path, 5, 1.2), "dentro", `${what}: espera a la otra tarea`);
    eq(run(path, 1, 4), "busy", `${what}: sigue ocupado`);
    spawnSync("sleep", ["3"]);
  }
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log(`${n} comprobaciones`);
