// Diálogo «Conectar un asistente»: una IA pide usar SSHorus, por el puente (`sshorus-mcp pair`) o por HTTP
// directo con OAuth (desde el navegador). Muestra lo que se sabe de quién lo pide (programa y carpeta, o
// identidad y navegador), deja elegir los permisos por servidor y espera Aceptar o Rechazar.
// Si el asistente pidió permisos (`pair --access`), parte de ellos: son valores de partida, decide el usuario.
// Sin respuesta a tiempo, el motor lo rechaza solo y el diálogo se cierra. Va por encima de Ajustes
// (McpPairing.css): es fácil que la petición llegue con Ajustes abierto.
import { Fragment, useState } from "react";
import { AlertTriangle, Bot, Info } from "lucide-react";
import { Modal } from "../ui/Modal";
import { mcp, type McpPairPrompt } from "../../api/mcp";
import { useProfiles } from "../../stores/profiles";
import { toast } from "../../stores/toasts";
import { dropPairRequest, useMcp } from "../../features/mcp/store";
import {
  accessNotes,
  askedFirst,
  askSummary,
  cleanAccess,
  currentAuto,
  mergeAuto,
  promptAccess,
  unmatchedParts,
  VIA_LABEL,
  VIA_NOTE,
} from "../../features/mcp/pairing";
import { useSecondsLeft } from "../../features/mcp/useSecondsLeft";
import { AccessPicker } from "./AccessPicker";
import "./McpPairing.css";

function PairDialog({ req, total }: { req: McpPairPrompt; total: number }) {
  const servers = useProfiles((s) => s.servers);
  const [access, setAccess] = useState(() => promptAccess(servers.map((s) => s.id), req));
  const [busy, setBusy] = useState(false);
  const left = useSecondsLeft(req.expiresAt);
  const liveAuto = useMcp((s) => (s.autoKnown ? s.auto : null));
  const auto = currentAuto(mergeAuto(req.auto, liveAuto));
  const notes = accessNotes(servers.map((s) => s.id), access, req, auto);
  const unasked = servers.filter((s) => notes[s.id].auto).map((s) => s.name);

  const answer = async (accept: boolean) => {
    setBusy(true);
    try {
      await mcp.pairReply(req.id, accept, accept ? cleanAccess(access) : {});
      if (accept) toast.success(`${req.name} conectado`, "Puedes cambiar sus permisos o revocarlo en Ajustes → Asistentes de IA.");
    } catch (e) {
      toast.error("No se pudo enviar la respuesta", e);
    } finally {
      // El motor avisa con «pair-done»; por si acaso, se quita ya de la cola.
      dropPairRequest(req.id);
      setBusy(false);
    }
  };

  return (
    <Modal
      open
      className="mpair-dialog"
      title={total > 1 ? `Conectar un asistente (1 de ${total})` : "Conectar un asistente"}
      onClose={() => void answer(false)}
      width="min(620px, 94vw)"
      footer={
        <>
          <span className="mcp-countdown" aria-live="polite">
            Se rechazará solo en {left} s
          </span>
          <button className="btn" onClick={() => void answer(false)} disabled={busy} autoFocus>
            Rechazar
          </button>
          <button className="btn btn-primary" onClick={() => void answer(true)} disabled={busy}>
            Aceptar
          </button>
        </>
      }
    >
      <div className="mpair-body">
        <p className="mpair-lead">
          <Bot size={16} /> <strong>{req.name}</strong> quiere usar tus servidores a través de SSHorus.
        </p>
        <dl className="mpair-facts">
          <dt>Por</dt>
          <dd>{VIA_LABEL[req.via]}</dd>
          {req.facts.map((f) => (
            <Fragment key={f.label}>
              <dt>{f.label}</dt>
              <dd className="mono">{f.value}</dd>
            </Fragment>
          ))}
        </dl>
        <p className="mpair-note">
          <Info size={13} /> {VIA_NOTE[req.via]}
        </p>
        {req.replaces && (
          <p className="mcp-warn">Este asistente ya estaba conectado: si aceptas, su conexión anterior deja de valer.</p>
        )}
        <div className="section-label">Permisos de este asistente</div>
        {req.requested && <p className="mpair-muted">{askSummary(req.requested, servers)} Puedes cambiarlo antes de aceptar.</p>}
        {req.requested?.unmatched.map(unmatchedParts).map((u, i) => (
          <p key={i} className="mcp-warn mpair-unmatched">
            {u.before}
            <code>{u.name}</code>
            {u.after}
          </p>
        ))}
        {unasked.length > 0 && (
          <div className="mcp-danger" role="alert">
            <AlertTriangle size={16} />
            <div>
              <strong>Hará cambios sin preguntarte</strong> en {unasked.join(", ")}: ahí está activo «Aceptar automáticamente» y vale
              para quien tenga Completo. Puedes apagarlo en Ajustes → Asistentes de IA.
            </div>
          </div>
        )}
        <AccessPicker servers={askedFirst(servers, req.requested)} access={access} onChange={setAccess} notes={notes} />
        <p className="mpair-muted">
          Nunca verá contraseñas.{" "}
          {unasked.length > 0 ? "Fuera de esos servidores, todo cambio" : "Todo cambio"} te pedirá permiso en SSHorus y queda en
          «Actividad del asistente».
        </p>
      </div>
    </Modal>
  );
}

/** Muestra la petición más antigua; las demás esperan su turno. */
export function PairDialogHost() {
  const requests = useMcp((s) => s.pairRequests);
  const first = requests[0];
  if (!first) return null;
  return <PairDialog key={first.id} req={first} total={requests.length} />;
}
