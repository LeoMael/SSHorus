// Pruebas de los gestores de procesos: quién lanzó cada programa que escucha (pm2 en fork y en cluster,
// tmux, screen, nohup, suelto, servicio), la proyección de `pm2 jlist` con Node de verdad (sin sacar el
// entorno), la lectura de pm2 por usuario, sus comandos como el dueño y la sintaxis de los scripts.
import { parsePorts, PORTS_SCRIPT } from "../admin/ports";
import { DISCOVER, JLIST, PORTS_PM2, USER_ANA, USER_CAROL } from "./fixtures";
import { launcherLabel, launcherWhere, LAUNCHER_FIELDS, LAUNCHER_SH, parseLauncher, validAppName } from "./launcher";
import { groupApps } from "./pm2Group";
import { appIds, connectedUser, parseDiscovery, parsePm2User, pm2Target, stripAnsi, type Pm2Candidate } from "./pm2Parse";
import { asUserScript, PM2_DISCOVER_SCRIPT, pm2Lines, pm2UserScript, PROJECT_JS, startupCommand } from "./pm2Script";
import type { Pm2Target } from "./types";

const nodeModule = (name: string) => import(/* @vite-ignore */ name);
const { spawnSync } = await nodeModule("node:child_process");

let n = 0;
function eq(got: unknown, want: unknown, what: string) {
  if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`${what}: esperaba ${JSON.stringify(want)}, llegó ${JSON.stringify(got)}`);
  n++;
}
const ok = (c: boolean, what: string) => eq(c, true, what);
const shOk = (script: string, what: string) => eq(spawnSync("sh", ["-n", "-c", script]).status, 0, `${what}: sintaxis de sh`);

// ───────── Quién lanzó cada programa (script de Puertos) ─────────
{
  const ports = parsePorts(PORTS_PM2).ports;
  const at = (port: number) => ports.find((p) => p.port === port)!;
  eq(at(3917).launcher, { kind: "pm2", daemon: 93938, home: "/home/ana/.pm2", app: "api-web", pmId: 3, cluster: false }, "pm2 fork: app y número del entorno");
  eq(at(3918).launcher, { kind: "pm2", daemon: 93938, home: "/home/ana/.pm2", app: null, pmId: null, cluster: true }, "pm2 cluster: el puerto lo tiene el daemon");
  eq(at(4000).launcher, { kind: "pm2", daemon: 4090, home: "/home/bob/.pm2", app: null, pmId: null, cluster: false }, "pm2 de bob sin entorno legible");
  eq(at(4000).unit, "pm2-bob.service", "pm2 startup: el servicio sigue apuntado");
  eq(at(3931).launcher, { kind: "tmux", pid: 100205, session: "labsess" }, "tmux con su sesión");
  eq(at(8081).launcher, { kind: "screen", pid: 2200, session: "bot" }, "screen -dmS");
  eq(at(5000).launcher, { kind: "nohup", sure: true }, "ignora SIGHUP: nohup");
  eq(at(5001).launcher, { kind: "nohup", sure: false }, "huérfano de una sesión: lanzado a mano");
  eq(at(80).launcher, undefined, "nginx (servicio): nadie especial");
  eq(launcherLabel(at(3917).launcher), "pm2: api-web", "etiqueta pm2");
  eq(launcherLabel(at(3918).launcher), "pm2: modo cluster", "etiqueta cluster");
  eq(launcherLabel(at(3931).launcher), "tmux «labsess»", "etiqueta tmux");
  eq(launcherLabel(at(5001).launcher), "lanzado a mano", "etiqueta suelto");
  ok(launcherWhere(at(8081).launcher!, "ana").includes("sesión de screen «bot» de ana"), "dónde corre (screen)");
}
{
  // Casos sueltos de parseLauncher.
  eq(parseLauncher(10, ["1", "systemd", "1", "", "", ""], "nginx.service"), null, "un servicio que ignora SIGHUP no es nohup");
  eq(parseLauncher(10, ["1", "init", "1", "", "", ""], ""), { kind: "nohup", sure: true }, "sin systemd (sin cgroup): nohup");
  eq(parseLauncher(10, ["1", "init", "0", "", "", ""], ""), null, "sin systemd: un huérfano cualquiera no cuenta");
  const odd = parseLauncher(10, ["9", "x", "0", "7", "evil\u0007name", "9 PM2 v5.4.3: God Daemon (/h/.pm2)"], "s");
  eq(odd?.kind === "pm2" ? [odd.app, odd.pmId] : null, [null, 7], "nombre de app raro: no se enseña");
  eq(parseLauncher(10, ["9", "x", "0", "", "", "9 /usr/bin/tmux"], "s.scope"), { kind: "tmux", pid: 9, session: null }, "tmux sin -s");
  eq(parseLauncher(10, ["9", "x", "0", "", "", "9 tmux new -s 'a;b'"], "s.scope"), { kind: "tmux", pid: 9, session: null }, "sesión con caracteres raros: no");
  eq(parseLauncher(10, ["9", "x", "0", "", "", "9 PM2 v5: God Daemon (/h) | raro"], "s"), null, "«|» en el lanzador no se confunde");
  ok(validAppName("api-web") && validAppName("Tienda Ñu 2") && !validAppName(" x") && !validAppName(""), "nombres de app válidos");
}
{
  // El trozo del script se ejecuta de verdad para este mismo proceso de sh (Linux, /proc).
  const r = spawnSync("sh", ["-c", `p=$$; u=x; c=; s=system\n${LAUNCHER_SH.join("\n")}\necho "$p|$u|$c|$s${LAUNCHER_FIELDS}"`], { encoding: "utf8" });
  eq(r.status, 0, "LAUNCHER_SH se ejecuta");
  ok(/^\d+\|x\|\|system\|\d+\|[^|]*\|[01]\|/.test(r.stdout), `LAUNCHER_SH da sus campos (${r.stdout.trim()})`);
  shOk(PORTS_SCRIPT, "script de Puertos");
  // Un antepasado que no es tmux/screen aunque su línea empiece parecido (o los nombre en un argumento).
  const launcherOf = (argv0: string) => {
    const inner = `p=$$; u=x; c=; s=system\n${LAUNCHER_SH.join("\n")}\nprintf '%s' "$l"`;
    return spawnSync("bash", ["-c", `(exec -a "$0" sh -c "$1; :" /dev/null)`, argv0, inner], { encoding: "utf8" }).stdout as string;
  };
  ok(/^\d+ tmux /.test(launcherOf("tmux")), "tmux: sí");
  ok(/^\d+ \/usr\/bin\/screen /.test(launcherOf("/usr/bin/screen")), "/usr/bin/screen: sí");
  eq(["screenshot-api", "tmuxinator", "/opt/screenly"].map((a) => /^\d+ (screenshot-api|tmuxinator|\/opt\/screenly)/.test(launcherOf(a))), [false, false, false], "screenshot-api no es screen");
}

// ───────── Proyección de pm2 jlist (Node de verdad) ─────────
{
  const r = spawnSync("node", ["-e", PROJECT_JS], { input: JLIST, encoding: "utf8" });
  eq(r.status, 0, "PROJECT_JS se ejecuta");
  const lines = r.stdout.trim().split("\n");
  eq(lines.length, 3, "una línea por copia");
  ok(!r.stdout.includes("s3cr3t") && !r.stdout.includes("DB_PASSWORD"), "el entorno de las apps no sale del servidor");
  const u = parsePm2User(`@@info\nrunning=1\ndaemon=93938\npm2=/usr/bin/pm2\nnode=/usr/bin/node\nstartup=enabled\ndump=1\n@@apps\n${r.stdout}@@ss\n@@end\n`, cand("ana"));
  eq(u.apps.map((a) => [a.id, a.name, a.pid, a.status, a.mode, a.envPort, a.memory]), [
    [1, "worker", 93972, "online", "cluster", 3918, 74604544],
    [2, "worker", 93979, "online", "cluster", 3918, 74518528],
    [3, "api-web", 100197, "online", "fork", 3917, 71589888],
  ], "apps proyectadas");
  eq(u.install?.startup, "enabled", "startup enabled");
  const bad = spawnSync("node", ["-e", PROJECT_JS], { input: "[PM2] Spawning PM2 daemon\nno json", encoding: "utf8" });
  eq(bad.stdout.trim(), "@@bad", "salida rara: @@bad");
  eq(parsePm2User("@@info\nrunning=1\npm2=/usr/bin/pm2\nnode=/usr/bin/node\n@@apps\n@@bad\n@@ss\n@@end", cand("ana")).error, "pm2 respondió algo que no se entiende", "@@bad se avisa");
}

function cand(name: string, o: Partial<Pm2Candidate> = {}): Pm2Candidate {
  return { name, uid: 1000, home: `/home/${name}`, pm2Home: `/home/${name}/.pm2`, daemon: null, ...o };
}

// ───────── Quién usa pm2 ─────────
{
  const d = parseDiscovery(DISCOVER);
  eq(d.me, "ana", "usuario conectado");
  eq(d.users.map((u) => [u.name, u.pm2Home, u.daemon]), [
    ["ana", "/home/ana/.pm2", 93938],
    ["bob", "/srv/bob-pm2", 4090],
    ["carol", "/home/carol/.pm2", null],
  ], "con daemon o con ~/.pm2 (el grep no cuenta; PM2_HOME del daemon)");
}

{
  const two = DISCOVER.replace("5120|root", "95000|ana|PM2 v5.4.3: God Daemon (/srv/pm2 raro)\n95001|ana|PM2 v5.4.3: God Daemon (/srv/ana-pm2)\n5120|root");
  eq(parseDiscovery(two).users.filter((u) => u.name === "ana").map((u) => [u.pm2Home, u.daemon]), [["/home/ana/.pm2", 93938], ["/srv/ana-pm2", 95001]], "dos PM2_HOME: los dos (la carpeta rara no se cambia por ~/.pm2)");
}

eq(
  [connectedUser("ana", true, "root"), connectedUser("ana", false, "ana"), connectedUser(null, false, "ana"), connectedUser(null, true, "root"), connectedUser("root", true, "root")],
  ["ana", "ana", "ana", null, "root"],
  "con sudo, root no es el usuario conectado (salvo que se conecte como root)",
);

// ───────── Apps de un usuario ─────────
{
  const ana = parsePm2User(USER_ANA, cand("ana", { daemon: 93938 }));
  eq(ana.error, null, "ana sin error");
  eq(ana.install, { pm2: "/home/ana/.nvm/versions/node/v24.18.0/bin/pm2", nodeDir: "/home/ana/.nvm/versions/node/v24.18.0/bin", home: "/home/ana/.pm2", daemon: 93938, dump: true, startup: "missing" }, "instalación de ana");
  eq(ana.apps.map((a) => [a.id, a.ports]), [[1, [3918]], [2, [3918]], [3, [3917]], [4, []]], "puertos: el del daemon a la única app en cluster");
  eq(ana.apps[3].status, "errored", "app caída");
  eq(appIds(ana.apps, ana.apps[0]), [1, 2], "todas las copias de la app");
  const g = groupApps(ana.apps);
  eq(g.map((x) => [x.name, x.ids, x.instances, x.status, x.restarts]), [
    ["worker", [1, 2], 2, "online", 0],
    ["api-web", [3], 1, "online", 0],
    ["cron-job", [4], 1, "errored", 15],
  ], "agrupadas por app");
  const twins = [{ ...ana.apps[2], id: 0 }, { ...ana.apps[2], id: 5, cwd: "/srv/staging" }, { ...ana.apps[2], id: 6, namespace: "pruebas" }, { ...ana.apps[2], id: 7, script: "/srv/x.js" }];
  eq(groupApps(twins).map((x) => x.ids), [[0], [5], [6], [7]], "mismo nombre con otra carpeta, namespace o script: apps distintas");
  eq(twins.map((a) => appIds(twins, a)), [[0], [5], [6], [7]], "y cada una con sus números");
  eq(Math.round((g[0].memory ?? 0) / 1e6), 149, "memoria sumada de las copias");

  const carol = parsePm2User(USER_CAROL, cand("carol", { uid: 1002 }));
  eq([carol.saved, carol.install?.daemon, carol.install?.startup, carol.apps[0].status, carol.apps[0].id], [true, null, "disabled", "saved", null], "pm2 parado: lista guardada");
  eq(groupApps(carol.apps)[0].ids, [], "lo guardado no tiene número: sin acciones");

  const noPm2 = parsePm2User("@@info\nrunning=1\ndaemon=55\npm2=\nnode=\nstartup=unknown\ndump=\n@@ss\n@@end", cand("eve"));
  ok(!!noPm2.error?.includes("no se encontró el programa pm2"), "daemon sin programa pm2: se avisa");
  eq(pm2Target(noPm2, "eve"), null, "sin pm2 no hay comandos");
  eq(parsePm2User("sudo: algo", cand("eve")).error, "No se pudo leer pm2", "salida cortada");
  eq(parsePm2User("@@info\npm2=/x;rm -rf /\nnode=/usr/bin/node\n@@ss\n@@end", cand("eve")).install?.pm2, null, "ruta de pm2 rara: no se usa");
}

// ───────── Comandos como el dueño ─────────
{
  const t = (o: Partial<Pm2Target> = {}): Pm2Target => ({ user: "ana", uid: 1000, home: "/home/ana", pm2Home: "/home/ana/.pm2", pm2: "/home/ana/.nvm/versions/node/v24.18.0/bin/pm2", nodeDir: "/home/ana/.nvm/versions/node/v24.18.0/bin", self: true, ...o });
  const mine = pm2Lines(t(), [["stop", "1", "2"]]);
  eq(mine.root, false, "las tuyas, sin sudo");
  eq(mine.show, "pm2 stop 1 2", "se enseña corto");
  eq(mine.script, "HOME=/home/ana PM2_HOME=/home/ana/.pm2 PATH=/home/ana/.nvm/versions/node/v24.18.0/bin:$PATH /home/ana/.nvm/versions/node/v24.18.0/bin/pm2 stop 1 2", "con su PM2_HOME y node en el PATH");
  const other = pm2Lines(t({ self: false }), [["delete", "3"], ["save", "--force"]]);
  eq(other.root, true, "las de otro usuario, con sudo");
  ok(other.script.startsWith("if command -v runuser >/dev/null 2>&1; then runuser -u ana -- sh -c 'HOME=/home/ana"), "entra como él con runuser");
  ok(other.script.includes("pm2 delete 3 && HOME=/home/ana PM2_HOME=/home/ana/.pm2"), "borrar y guardar seguidos");
  eq(other.show, "runuser -u ana -- sh -c 'pm2 delete 3 && pm2 save --force'", "se enseña como quién");
  shOk(other.script, "pm2 como otro usuario");
  const root = pm2Lines(t({ user: "root", home: "/root", pm2Home: "/root/.pm2", self: false }), [["restart", "0"]]);
  eq([root.root, root.script.startsWith("HOME=/root ")], [true, true], "el de root: como root, con sudo");
  let threw = false;
  try {
    asUserScript("ana;id", "true");
  } catch {
    threw = true;
  }
  ok(threw, "usuario raro: no se arma el comando");
  eq(startupCommand(t()), "sudo env PATH=$PATH:/home/ana/.nvm/versions/node/v24.18.0/bin /home/ana/.nvm/versions/node/v24.18.0/bin/pm2 startup systemd -u ana --hp /home/ana", "lo que imprime pm2 startup");
  eq(startupCommand(t({ user: "root", home: "/root" })).startsWith("env PATH="), true, "conectado como root: sin sudo");
}

// ───────── Scripts ─────────
{
  shOk(PM2_DISCOVER_SCRIPT, "buscar pm2");
  shOk(pm2UserScript("/home/ana", "/home/ana/.pm2"), "apps de un usuario");
  // Sin pm2 en marcha no se ejecuta pm2 (no arranca su daemon): solo dice qué hay.
  const r = spawnSync("sh", ["-c", pm2UserScript("/nonexistent-sshorus", "/nonexistent-sshorus/.pm2")], { encoding: "utf8" });
  const u = parsePm2User(r.stdout, cand("x", { home: "/nonexistent-sshorus", pm2Home: "/nonexistent-sshorus/.pm2" }));
  eq([u.install?.daemon, u.install?.dump, u.apps.length, u.saved], [null, false, 0, false], "sin daemon ni lista: nada");
  let threw = false;
  try {
    pm2UserScript("/home/a b", "/x");
  } catch {
    threw = true;
  }
  ok(threw, "HOME con espacios: no");
  eq(stripAnsi("\u001b[32mok\u001b[39m [TAILING]"), "ok [TAILING]", "sin colores en el registro");
}

console.log(`${n} comprobaciones`);
