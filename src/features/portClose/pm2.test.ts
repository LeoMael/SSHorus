// Pruebas de «Cerrar puerto» con gestores de procesos: una app de pm2 (fork, cluster, de otro usuario,
// sin leer pm2), que nunca se ofrezca `kill` para pm2, y screen/tmux/nohup explicados al terminar el programa.
import { parsePorts } from "../admin/ports";
import { DISCOVER, PORTS_PM2, USER_ANA } from "../procManager/fixtures";
import { parseDiscovery, parsePm2User } from "../procManager/pm2Parse";
import type { Pm2User } from "../procManager/types";
import { findOpener } from "./opener";
import { closeOptions } from "./options";
import type { CloseOption, CloseStep } from "./types";

const nodeModule = (name: string) => import(/* @vite-ignore */ name);
const { spawnSync } = await nodeModule("node:child_process");

let n = 0;
function eq(got: unknown, want: unknown, what: string) {
  if (JSON.stringify(got) !== JSON.stringify(want)) throw new Error(`${what}: esperaba ${JSON.stringify(want)}, llegó ${JSON.stringify(got)}`);
  n++;
}
const ok = (c: boolean, what: string) => eq(c, true, what);

const ports = parsePorts(PORTS_PM2).ports;
const at = (port: number) => ports.find((p) => p.port === port)!;
const found = parseDiscovery(DISCOVER);
const ana = parsePm2User(USER_ANA, found.users.find((u) => u.name === "ana")!);
const SSH = [22];

function plan(port: number, pm2: Pm2User[], me = "ana") {
  const p = at(port);
  const opener = findOpener(p, [], SSH, pm2, me);
  return { opener, ...closeOptions({ port: p, opener, firewall: null, firewallError: "sin cortafuegos en la prueba", sshPorts: SSH, me }) };
}
const ids = (opts: CloseOption[]) => opts.map((o) => `${o.id}${o.action ? "" : "×"}`);
const steps = (o: CloseOption | undefined): CloseStep[] => (o?.action?.kind === "run" ? o.action.steps : []);
const get = (opts: CloseOption[], id: string) => opts.find((o) => o.id === id);

// ───────── pm2 en modo fork, tuya ─────────
{
  const p = plan(3917, [ana]);
  eq(p.opener.kind, "pm2", "lo abre pm2");
  ok(p.explain.includes("la app «api-web» de pm2 de ana") && p.explain.includes("kill no sirve"), "explica por qué kill no");
  eq(ids(p.options), ["firewall×", "pm2-stop", "pm2-delete"], "cortafuegos, parar y quitar; nunca kill");
  const stop = steps(get(p.options, "pm2-stop"));
  eq(stop.map((s) => [s.show, s.kind === "shell" && s.root]), [["pm2 stop 3", false]], "parar como tú, por número");
  eq(steps(get(p.options, "pm2-delete"))[0].show, "pm2 delete 3 && pm2 save --force", "quitar y guardar la lista");
  ok(get(p.options, "pm2-stop")!.recommended, "recomendado: parar (el cortafuegos no se pudo leer)");
}

// ───────── pm2 en modo cluster (el puerto lo tiene el daemon) ─────────
{
  const p = plan(3918, [ana]);
  ok(p.explain.includes("«worker»") && p.explain.includes("modo cluster"), "cluster: qué app es");
  eq(steps(get(p.options, "pm2-stop"))[0].show, "pm2 stop 1 2", "todas sus copias");
  // Dos apps en cluster y ninguna con ese puerto: no se adivina.
  const two: Pm2User = { ...ana, apps: ana.apps.map((a) => (a.id === 2 ? { ...a, name: "otra", ports: [] } : { ...a, ports: a.id === 1 ? [] : a.ports })) };
  const q = plan(3918, [two]);
  ok(get(q.options, "pm2-stop")!.blocked!.includes("worker, otra"), "varias apps en cluster: se dice cuáles podrían ser");
}

// ───────── pm2 de otro usuario y sin leer pm2 ─────────
{
  const bobAt = { ...found.users.find((u) => u.name === "bob")!, pm2Home: "/home/bob/.pm2" };
  const bob: Pm2User = parsePm2User(USER_ANA.replace(/ana/g, "bob").replace("daemon=93938", "daemon=4090"), bobAt);
  const withPid = { ...bob, apps: bob.apps.map((a) => (a.id === 3 ? { ...a, pid: 4100 } : a)) };
  const p = plan(4000, [withPid]);
  ok(p.explain.includes("No pares el servicio «pm2-bob»"), "pm2 startup: no parar el servicio de todas");
  const s = steps(get(p.options, "pm2-stop"))[0];
  eq([s.show, s.kind === "shell" && s.root], ["runuser -u bob -- sh -c 'pm2 stop 3'", true], "como bob, con sudo");
  eq(spawnSync("sh", ["-n", "-c", s.kind === "shell" ? s.script : ""]).status, 0, "sintaxis del comando como bob");
  const none = plan(4000, []);
  eq(ids(none.options), ["firewall×", "pm2-stop×", "pm2-delete×"], "sin leer pm2: no se ofrece parar");
  ok(get(none.options, "pm2-stop")!.blocked!.includes("de bob"), "y se dice por qué");
  const noSudo = plan(4000, [{ user: "bob", uid: 1001, home: "/home/bob", pm2Home: "/home/bob/.pm2", daemon: 4090, install: null, apps: [], saved: false, error: "Hace falta sudo para ver las apps de pm2 de bob" }]);
  ok(get(noSudo.options, "pm2-stop")!.blocked!.includes("sudo"), "sin sudo: lo pide");
}

// ───────── No se elige otra app: daemon, PID y nombre deben casar ─────────
{
  const blocked = (users: Pm2User[], port = 3917) => get(plan(port, users).options, "pm2-stop")!.blocked;
  const stop = (users: Pm2User[], port = 3917) => steps(get(plan(port, users).options, "pm2-stop")).map((s) => s.show);
  const edit = (f: (a: Pm2User["apps"][number]) => Partial<Pm2User["apps"][number]>): Pm2User => ({ ...ana, apps: ana.apps.map((a) => ({ ...a, ...f(a) })) });
  ok(steps(get(plan(3917, [ana]).options, "pm2-stop"))[0].kind === "shell", "el caso bueno");
  // Dos PM2_HOME del mismo usuario: se usa el del daemon que lanzó el puerto, no el primero.
  const other: Pm2User = { ...edit((a) => ({ name: `otra-${a.id}`, pid: 1 })), pm2Home: "/srv/otro", daemon: 777, install: { ...ana.install!, home: "/srv/otro", daemon: 777 } };
  eq(stop([other, ana]), ["pm2 stop 3"], "dos PM2_HOME: el del daemon del puerto");
  ok(blocked([other])!.includes("ya no es el mismo"), "solo el otro pm2: no se ofrece y se dice por qué");
  ok(blocked([{ ...ana, pm2Home: "/srv/otro" }]) !== null, "mismo PID de daemon pero otra carpeta: no");
  // Lista de puertos vieja: el daemon es otro tras reiniciar, aunque el número exista.
  ok(blocked([{ ...ana, daemon: 1200, install: { ...ana.install!, daemon: 1200 } }])!.includes("vuelve a leer los puertos"), "pm2 reiniciado: volver a leer");
  // Mismo daemon, pero el número 3 ya es otra app y otro PID.
  ok(blocked([edit((a) => (a.id === 3 ? { name: "pagos", pid: 555 } : {}))])!.includes("No se puede asegurar"), "el número ya es otra app: no");
  // npm start: escucha un hijo; vale su número y su nombre.
  eq(stop([edit((a) => (a.id === 3 ? { pid: 555 } : {}))]), ["pm2 stop 3"], "escucha un hijo de la app: por número y nombre");
  // El pm2 de root con «uid: ana»: el puerto es de ana y el daemon de root.
  const root: Pm2User = { ...ana, user: "root", uid: 0, home: "/root", pm2Home: "/home/ana/.pm2" };
  eq([plan(3917, [root]).opener.kind === "pm2" && steps(get(plan(3917, [root]).options, "pm2-stop"))[0].show], ["pm2 stop 3 (como root)"], "pm2 de root con uid de ana: se para en el de root");
  ok(blocked([{ ...root, apps: root.apps.map((a) => (a.id === 3 ? { ...a, pid: 555 } : a)) }]) !== null, "pm2 de otro: solo vale el PID, no el entorno");
  // Dos apps «api-web»: solo la del puerto.
  eq(stop([{ ...ana, apps: [...ana.apps, { ...ana.apps[2], id: 9, pid: 8, cwd: "/srv/staging" }] }]), ["pm2 stop 3"], "otra con el mismo nombre no se para");
  // Cluster: el puerto ya no lo escucha esa app, o dos apps sin PORT fiable.
  ok(blocked([edit((a) => (a.mode === "cluster" ? { ports: [4000] } : {}))], 3918) !== null, "cluster con lista vieja: no");
  const guess = edit((a) => (a.id === 2 ? { name: "otra", envPort: null, ports: [] } : {}));
  ok(blocked([guess], 3918)!.includes("worker, otra"), "cluster: PORT de una sola no basta");
  const both = edit((a) => (a.id === 2 ? { name: "otra", envPort: 3920, ports: [3920] } : {}));
  eq(stop([both], 3918), ["pm2 stop 1"], "cluster: cada una con su PORT, la que toca");
  const s = steps(get(plan(3917, [ana]).options, "pm2-delete"))[0];
  ok(s.kind === "shell" && s.script.includes("SSHORUS_WANT=") && !s.show.includes("SSHORUS_WANT"), "se comprueba en el servidor antes de quitar");
}

// ───────── screen, tmux y nohup: terminar el programa ─────────
{
  const t = plan(3931, []);
  eq(t.opener.kind, "process", "tmux: programa suelto");
  ok(t.explain.includes("dentro de una sesión de tmux «labsess» de ana"), "dice en qué sesión de tmux");
  ok(get(t.options, "kill")!.text.includes("La sesión de tmux sigue abierta"), "terminar: la sesión sigue");
  ok(plan(8081, []).explain.includes("sesión de screen «bot»"), "screen");
  ok(get(plan(5000, []).options, "kill")!.text.includes("nada lo vuelve a arrancar"), "nohup: nada lo vuelve a arrancar");
  ok(plan(80, []).explain.startsWith("Lo escucha el servicio «nginx»"), "nginx sigue siendo un servicio");
}

console.log(`${n} comprobaciones`);
