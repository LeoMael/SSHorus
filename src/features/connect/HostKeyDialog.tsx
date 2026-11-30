// Huella del servidor (o de uno de los intermedios): nueva o cambiada.
import { ShieldAlert, ShieldQuestion } from "lucide-react";
import { Modal } from "../../components/ui/Modal";
import type { HopRef, HostKeyInfo } from "../../api/types";
import { sameAddress, viaSuffix } from "../../lib/jumps";
import { useProfiles } from "../../stores/profiles";
import "./ConnectDialogs.css";

export function HostKeyDialog({
  hostKey,
  hop,
  changed,
  onDone,
}: {
  hostKey: HostKeyInfo;
  hop: HopRef | null;
  changed: boolean;
  onDone: (trust: boolean) => void;
}) {
  const where = hostKey.port === 22 ? hostKey.host : `${hostKey.host}:${hostKey.port}`;
  const servers = useProfiles((s) => s.servers);
  // Otros servidores guardados con esta misma dirección por otro camino (otra red): known_hosts no los distingue.
  const clash = changed ? sameAddress(hostKey.host, hostKey.port, servers) : [];
  const details = (
    <dl className="cd-hostkey">
      {hop && (
        <>
          <dt>{hop.dest ? "Destino" : "Intermedio"}</dt>
          <dd>
            «{hop.name}»{hop.dest && " (a través de sus servidores intermedios)"}
          </dd>
        </>
      )}
      <dt>Servidor</dt>
      <dd className="mono">{where}</dd>
      <dt>Algoritmo</dt>
      <dd className="mono">{hostKey.algorithm}</dd>
      <dt>Huella</dt>
      <dd className="mono cd-fingerprint">{hostKey.fingerprint}</dd>
    </dl>
  );

  if (!changed) {
    return (
      <Modal
        open
        title="Servidor desconocido"
        onClose={() => onDone(false)}
        width={500}
        className="cd-prompt"
        footer={
          <>
            <button className="btn" onClick={() => onDone(false)}>
              Cancelar
            </button>
            <button autoFocus className="btn btn-primary" onClick={() => onDone(true)}>
              Confiar y conectar
            </button>
          </>
        }
      >
        <div className="cd-banner cd-banner-info">
          <ShieldQuestion size={20} />
          <div>
            Es la primera vez que te conectas a <strong>{where}</strong>. Comprueba que la huella coincide con la del
            servidor antes de continuar.
          </div>
        </div>
        {details}
        <div className="cd-question">¿Confías en este servidor?</div>
      </Modal>
    );
  }

  return (
    <Modal
      open
      title="¡La huella del servidor cambió!"
      onClose={() => onDone(false)}
      width={520}
      className="cd-prompt"
      footer={
        <>
          <button className="btn btn-danger cd-secondary-danger" onClick={() => onDone(true)}>
            Confiar en la nueva huella
          </button>
          <button autoFocus className="btn btn-primary" onClick={() => onDone(false)}>
            Cancelar
          </button>
        </>
      }
    >
      <div className="cd-banner cd-banner-danger">
        <ShieldAlert size={22} />
        <div>
          <strong>Posible ataque.</strong> La identidad de <strong>{where}</strong> no coincide con la que tenías
          guardada. Alguien podría estar suplantando al servidor para robar tus credenciales. También puede pasar si el
          servidor se reinstaló o cambió sus llaves.
        </div>
      </div>
      {details}
      {clash.length > 0 && (
        <div className="dialog-message">
          Ojo: {clash.map((s) => `«${s.name}»${viaSuffix(s, servers) || " · directo"}`).join(", ")} usan esta misma dirección
          por caminos distintos. Si son máquinas diferentes, cada una tiene su huella y solo se guarda una por dirección: al
          aceptar esta, se volverá a preguntar al entrar en la otra.
        </div>
      )}
      <div className="dialog-message">
        Confírmalo con el administrador del servidor antes de aceptar. Si confías, la huella antigua se reemplazará.
      </div>
    </Modal>
  );
}
