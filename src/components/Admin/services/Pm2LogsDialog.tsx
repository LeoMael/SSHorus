// Registro de una app de pm2: las últimas 200 líneas (`pm2 logs <id> --lines 200 --nostream`), leídas
// como su dueño. Con varias copias (modo cluster) se lee el de la primera.
import { useCallback, useEffect, useState } from "react";
import { Copy, RefreshCw } from "lucide-react";
import { pm2Target, readPm2Logs, type Pm2AppGroup, type Pm2User } from "../../../features/procManager";
import { clipboard } from "../../../lib/clipboard";
import { toast } from "../../../stores/toasts";
import { AdmModal } from "../../ui/AdmModal";
import { useAdmin } from "../context";

export function Pm2LogsDialog({ user, app, me, onClose }: { user: Pm2User; app: Pm2AppGroup; me: string | null; onClose: () => void }) {
  const { sessionId, elevation, disabled } = useAdmin();
  const [text, setText] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const t = pm2Target(user, me);
    if (!t || !app.ids.length) return;
    setLoading(true);
    setError(null);
    try {
      setText(await readPm2Logs(sessionId, elevation, t, app.ids[0]));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [sessionId, elevation, user, app, me]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <AdmModal title={`Registro de ${app.name} (pm2 de ${user.user})`} onClose={onClose} width="min(980px, 94vw)">
      <div className="modal-body svc-logs">
        <div className="svc-logs-bar">
          <button className="btn btn-sm" onClick={() => void load()} disabled={disabled || loading}>
            {loading ? <span className="spinner adm-spinner-btn" /> : <RefreshCw size={13} />} Últimas 200 líneas
          </button>
          <span className="adm-spacer" />
          <button
            className="icon-btn"
            onClick={() => clipboard.write(text).then(() => toast.success("Registro copiado"), (e) => toast.error("No se pudo copiar", String(e)))}
            disabled={!text}
            title="Copiar"
            aria-label="Copiar el registro"
          >
            <Copy size={14} />
          </button>
        </div>
        {error && (
          <div className="adm-error" role="alert">
            <pre>{error}</pre>
          </div>
        )}
        <pre className="svc-logs-text" aria-label="Registro">
          {text || (loading ? "Leyendo…" : "Sin líneas en el registro.")}
        </pre>
      </div>
      <div className="modal-footer">
        <button className="btn" onClick={onClose}>
          Cerrar
        </button>
      </div>
    </AdmModal>
  );
}
