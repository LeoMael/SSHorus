// Las apps de pm2 de un usuario: si su pm2 está en marcha y arranca con el servidor (y, si no, el comando
// que imprime `pm2 startup`, para copiarlo: no se ejecuta solo), y una fila por app con sus acciones.
import { useMemo } from "react";
import { AlertTriangle, Copy, ScrollText } from "lucide-react";
import { groupApps, pm2Target, startupCommand, type Pm2AppGroup, type Pm2Status, type Pm2User } from "../../../features/procManager";
import { PM2_ACTIONS, pm2ActionsFor, pm2AppChange, pm2ResurrectChange, pm2SaveChange, type Pm2Change } from "../../../features/services";
import { clipboard } from "../../../lib/clipboard";
import { formatBytes } from "../../../lib/format";
import { toast } from "../../../stores/toasts";

const STATUS: Record<Pm2Status, { text: string; cls: string }> = {
  online: { text: "En marcha", cls: "adm-tag-green" },
  stopped: { text: "Parada", cls: "svc-tag-off" },
  errored: { text: "Caída", cls: "adm-tag-red" },
  launching: { text: "Arrancando", cls: "adm-tag-yellow" },
  stopping: { text: "Parándose", cls: "adm-tag-yellow" },
  saved: { text: "Guardada", cls: "svc-tag-off" },
  other: { text: "—", cls: "svc-tag-off" },
};

function copy(text: string) {
  clipboard.write(text).then(
    () => toast.success("Comando copiado"),
    (e) => toast.error("No se pudo copiar", String(e)),
  );
}

/** Aviso de que pm2 no arranca con el servidor, con el comando de `pm2 startup` para copiarlo. */
function StartupWarning({ u, me }: { u: Pm2User; me: string | null }) {
  const t = pm2Target(u, me);
  const cmd = t ? startupCommand(t) : null;
  return (
    <div className="adm-banner adm-banner-warn pm2-startup">
      <AlertTriangle size={14} />
      <div className="adm-banner-text">
        pm2 de {u.user} no arranca con el servidor: si se reinicia, sus apps no vuelven solas. Para que vuelvan, ejecuta en la terminal el
        comando que imprime «pm2 startup» (necesita sudo) y después «pm2 save» (botón «Guardar la lista»):
        {cmd && (
          <div className="pm2-cmd">
            <pre className="adm-cmd">{cmd}</pre>
            <button className="icon-btn" onClick={() => copy(cmd)} title="Copiar el comando" aria-label="Copiar el comando de pm2 startup">
              <Copy size={13} />
            </button>
          </div>
        )}
      </div>
    </div>
  );
}

export function Pm2UserBlock(p: {
  u: Pm2User;
  me: string | null;
  disabled: boolean;
  onChange: (c: Pm2Change) => void;
  onLogs: (g: Pm2AppGroup) => void;
}) {
  const { u, me, disabled } = p;
  const groups = useMemo(() => groupApps(u.apps), [u.apps]);
  const i = u.install;
  const canRun = !!pm2Target(u, me) && !disabled;
  const act = (c: Pm2Change | null) => c && p.onChange(c);
  const running = !!i?.daemon;

  return (
    <section className="pm2-user" aria-label={`Apps de pm2 de ${u.user}`}>
      <header className="pm2-head">
        <strong>pm2 de {u.user}</strong>
        {u.user === me && <span className="adm-you">tú</span>}
        {u.pm2Home !== `${u.home.replace(/\/$/, "")}/.pm2` && <span className="faint mono" title="Carpeta de este pm2 (PM2_HOME)">{u.pm2Home}</span>}
        {i && <span className={`adm-tag ${running ? "adm-tag-green" : "svc-tag-off"}`}>{running ? "En marcha" : "Parado"}</span>}
        {i?.startup === "enabled" && (
          <span className="adm-tag adm-tag-accent" title="Tiene «pm2 startup»: arranca con el servidor y vuelve a arrancar la lista guardada">
            Arranca con el servidor
          </span>
        )}
        <span className="adm-spacer" />
        {running && (
          <button className="btn btn-sm" disabled={!canRun} onClick={() => act(pm2SaveChange(u, me))} title="pm2 save: lo que está en marcha es lo que vuelve al reiniciar">
            Guardar la lista
          </button>
        )}
        {!running && i?.dump && (
          <button className="btn btn-sm" disabled={!canRun} onClick={() => act(pm2ResurrectChange(u, me))} title="pm2 resurrect">
            Arrancar pm2 con lo guardado
          </button>
        )}
      </header>
      {u.error && <div className="adm-error pm2-err" role="alert">{u.error}</div>}
      {i && (i.startup === "missing" || i.startup === "disabled") && (running || i.dump) && <StartupWarning u={u} me={me} />}
      {!running && u.saved && <div className="faint pm2-note">pm2 no está en marcha: esta es su lista guardada (lo que vuelve con «pm2 resurrect» o al reiniciar si tiene «pm2 startup»).</div>}
      {i && !groups.length && !u.error && <div className="faint pm2-note">{running ? "pm2 está en marcha, pero sin apps." : "Sin apps en marcha ni guardadas."}</div>}
      {groups.length > 0 && (
        <table className="pm2-table">
          <thead>
            <tr>
              <th>App</th>
              <th>Estado</th>
              <th className="adm-right">Reinicios</th>
              <th className="adm-right">CPU</th>
              <th className="adm-right">Memoria</th>
              <th>Puerto</th>
              <th>Carpeta</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {groups.map((g) => (
              <tr key={g.key}>
                <td title={g.script ?? ""}>
                  <span className="adm-name">{g.name}</span>
                  {g.namespace && g.namespace !== "default" && <span className="faint"> · {g.namespace}</span>}
                  {g.instances > 1 && <span className="faint"> ×{g.instances}</span>}
                </td>
                <td>
                  <span className={`adm-tag ${STATUS[g.status].cls}`} title={g.rawStatus}>
                    {STATUS[g.status].text}
                  </span>
                </td>
                <td className="adm-right" title={g.unstable ? `${g.unstable} al poco de arrancar (se cae enseguida)` : ""}>
                  {g.restarts}
                </td>
                <td className="adm-right">{g.cpu === null ? "—" : `${Math.round(g.cpu)} %`}</td>
                <td className="adm-right">{g.memory === null ? "—" : formatBytes(g.memory)}</td>
                <td className="mono">{g.ports.length ? g.ports.join(", ") : <span className="faint">—</span>}</td>
                <td className="mono pm2-cwd" title={g.cwd ?? ""}>
                  {g.cwd ?? "—"}
                </td>
                <td className="pm2-acts">
                  {pm2ActionsFor(g, u.saved).map((a) => (
                    <button key={a} className={`btn btn-sm adm-row-btn${a === "delete" ? " pm2-danger" : ""}`} disabled={!canRun} onClick={() => act(pm2AppChange(u, me, g, a))}>
                      {PM2_ACTIONS[a].label}
                    </button>
                  ))}
                  {running && g.ids.length > 0 && (
                    <button className="icon-btn adm-row-btn" disabled={!canRun} onClick={() => p.onLogs(g)} title="Ver su registro" aria-label={`Ver el registro de ${g.name}`}>
                      <ScrollText size={12} />
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
