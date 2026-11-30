// Servicios → «Apps de pm2»: las apps de Node que lleva pm2, por usuario (con sudo, las de todos; sin él,
// las tuyas), con sus acciones, su registro y el aviso si pm2 no arranca con el servidor. Cada cambio
// enseña antes su comando exacto y va como tarea, como el resto de Servicios.
import { useCallback, useState, type ReactNode } from "react";
import { AlertTriangle, Boxes, RefreshCw } from "lucide-react";
import { groupApps, type Pm2AppGroup, type Pm2User } from "../../../features/procManager";
import { loadPm2, pm2Apps, SERVICES_JOB, type Pm2Change } from "../../../features/services";
import { ConfigChangeDialog } from "../config/ConfigChangeDialog";
import { useAdmin } from "../context";
import { useTabRead } from "../useTabRead";
import { Pm2LogsDialog } from "./Pm2LogsDialog";
import { Pm2UserBlock } from "./Pm2UserBlock";
import "./Pm2.css";

export function Pm2Pane({ scopeSelect }: { scopeSelect: ReactNode }) {
  const { sessionId, elevation, disabled, info, me: adminMe } = useAdmin();
  const me = info?.user ?? adminMe;
  const entry = pm2Apps.useEntry(sessionId);
  const [change, setChange] = useState<Pm2Change | null>(null);
  const [logs, setLogs] = useState<{ user: Pm2User; app: Pm2AppGroup } | null>(null);
  const data = entry.data;
  const load = useCallback(() => void loadPm2(sessionId, elevation, me), [sessionId, elevation, me]);
  useTabRead({ sessionId, jobKind: SERVICES_JOB, hasData: !!data, elevatedData: !!data?.elevated, disabled, elevation, load });

  const apps = data?.users.reduce((n, u) => n + groupApps(u.apps).length, 0) ?? 0;

  return (
    <>
      <div className="adm-toolbar">
        {scopeSelect}
        <span className="adm-spacer" />
        <button className="btn btn-sm" onClick={load} disabled={disabled || entry.loading} title="Vuelve a leer pm2 (solo lee: no arranca pm2 si está parado)">
          {entry.loading ? <span className="spinner adm-spinner-btn" /> : <RefreshCw size={13} />} Volver a leer
        </button>
      </div>
      {entry.error && (
        <div className="adm-banner adm-banner-warn" role="alert">
          <AlertTriangle size={14} />
          <span className="adm-banner-text">{entry.error}</span>
        </div>
      )}
      {!data ? (
        <div className="empty-state">
          {entry.loading ? <span className="spinner" /> : <Boxes size={22} />}
          <div>{entry.loading ? "Buscando pm2…" : "Apps de pm2"}</div>
        </div>
      ) : data.users.length === 0 ? (
        <div className="empty-state">
          <Boxes size={22} />
          <div>
            Ningún usuario usa pm2 en este servidor{data.elevated ? "" : " (sin sudo solo se ven los tuyos y los que estén en marcha)"}.
          </div>
        </div>
      ) : (
        <div className="pm2-list">
          {data.users.map((u) => (
            <Pm2UserBlock key={`${u.user}:${u.pm2Home}`} u={u} me={data.me} disabled={disabled} onChange={setChange} onLogs={(app) => setLogs({ user: u, app })} />
          ))}
        </div>
      )}
      {data && (
        <div className="adm-statusbar">
          pm2 · {apps} apps · {new Set(data.users.map((u) => u.user)).size} usuarios
          {entry.loading && <RefreshCw size={11} className="adm-spin" />}
        </div>
      )}
      {change && <ConfigChangeDialog change={change.change} asMe={change.asMe} kind={SERVICES_JOB} area="Servicios" onClose={() => setChange(null)} />}
      {logs && <Pm2LogsDialog user={logs.user} app={logs.app} me={data?.me ?? null} onClose={() => setLogs(null)} />}
    </>
  );
}
