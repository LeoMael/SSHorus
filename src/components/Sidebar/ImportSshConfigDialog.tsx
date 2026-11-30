// Importar servidores de ~/.ssh/config. DUEÑO: agente Almacenamiento/Sidebar.
import { useEffect, useState } from "react";
import { FileSearch, KeyRound } from "lucide-react";
import { Modal } from "../ui/Modal";
import { sshAliases, type SshImportCandidate } from "../../api/profiles";
import { errorMessage } from "../../api/core";
import type { ServerProfile } from "../../api/types";
import { importOrder, onByDefault, withHops } from "../../features/profiles/importPlan";
import { useProfiles } from "../../stores/profiles";
import { toast } from "../../stores/toasts";
import { SSH_CONFIG_LABEL } from "../../lib/platform";
import "./ImportSshConfigDialog.css";

function userHostPort(s: ServerProfile) {
  return `${s.username}@${s.host}:${s.port}`;
}

type State =
  | { phase: "loading" }
  | { phase: "error"; message: string }
  | { phase: "ready"; candidates: SshImportCandidate[] };

export function ImportSshConfigDialog({ onClose }: { onClose: () => void }) {
  const [state, setState] = useState<State>({ phase: "loading" });
  /** Índices marcados (al leer, todo lo nuevo con su camino claro; lo que ya existe no se puede marcar). */
  const [on, setOn] = useState<Set<number>>(new Set());
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let alive = true;
    sshAliases
      .importPreview()
      .then((candidates) => {
        if (!alive) return;
        setOn(new Set(candidates.flatMap((c, i) => (onByDefault(c) ? [i] : []))));
        setState({ phase: "ready", candidates });
      })
      .catch((e) => alive && setState({ phase: "error", message: errorMessage(e) }));
    return () => {
      alive = false;
    };
  }, []);

  const candidates = state.phase === "ready" ? state.candidates : [];
  const isNew = (c: SshImportCandidate) => c.existingId === null;
  const fresh = candidates.flatMap((c, i) => (isNew(c) ? [i] : []));
  const unresolved = fresh.filter((i) => candidates[i].jump?.kind === "unresolved").length;
  const existingCount = candidates.length - fresh.length;
  // Los marcados y los servidores por los que pasan.
  const chosen = withHops(candidates, on);
  const safe = fresh.filter((i) => onByDefault(candidates[i]));
  const allOn = safe.every((i) => chosen.has(i));

  const toggle = (i: number) =>
    setOn((prev) => {
      const next = new Set(prev);
      if (next.has(i)) next.delete(i);
      else next.add(i);
      return next;
    });

  const toggleAll = () => setOn(allOn ? new Set() : new Set(safe));

  const submit = async () => {
    if (chosen.size === 0 || saving) return;
    setSaving(true);
    const { servers, jumpOf } = importOrder(candidates, on);
    const n = await useProfiles.getState().importServers(servers, jumpOf);
    setSaving(false);
    if (n > 0) toast.success(n === 1 ? "1 servidor importado" : `${n} servidores importados`);
    onClose();
  };

  return (
    <Modal
      open
      title={`Importar de ${SSH_CONFIG_LABEL}`}
      onClose={() => !saving && onClose()}
      width={520}
      footer={
        <>
          <button className="btn" onClick={onClose} disabled={saving}>
            {state.phase === "ready" && fresh.length > 0 ? "Cancelar" : "Cerrar"}
          </button>
          {state.phase === "ready" && fresh.length > 0 && (
            <button className="btn btn-primary" onClick={() => void submit()} disabled={chosen.size === 0 || saving}>
              {saving ? <span className="spinner sb-spinner" /> : null}
              Importar {chosen.size}
            </button>
          )}
        </>
      }
    >
      {state.phase === "loading" && (
        <div className="sb-imp-status">
          <span className="spinner sb-spinner" /> Leyendo {SSH_CONFIG_LABEL}…
        </div>
      )}
      {state.phase === "error" && <div className="field-error sb-imp-error">{state.message}</div>}
      {state.phase === "ready" && fresh.length === 0 && (
        <div className="empty-state sb-imp-empty">
          <FileSearch size={26} strokeWidth={1.5} />
          <div>No hay servidores nuevos en {SSH_CONFIG_LABEL}</div>
          {existingCount > 0 && (
            <div className="faint">
              {existingCount === 1 ? "El que hay ya está en SSHorus." : `Los ${existingCount} que hay ya están en SSHorus.`}
            </div>
          )}
        </div>
      )}
      {state.phase === "ready" && fresh.length > 0 && (
        <>
          <div className="dialog-message">
            Se encontraron {fresh.length === 1 ? "1 servidor" : `${fresh.length} servidores`} que aún no están en
            SSHorus
            {existingCount > 0 && ` (y ${existingCount === 1 ? "1 que ya está" : `${existingCount} que ya están`}, marcados abajo)`}.
            Las contraseñas se pedirán al conectar.
          </div>
          {unresolved > 0 && (
            <div className="field-error">
              {unresolved === 1 ? "Uno pasa" : `${unresolved} pasan`} por otro servidor (ProxyJump) que no está guardado ni en el
              archivo: {unresolved === 1 ? "queda sin marcar" : "quedan sin marcar"}, porque importado así conectaría directo.
            </div>
          )}
          <label className="checkbox sb-imp-all">
            <input
              type="checkbox"
              checked={allOn}
              ref={(el) => {
                if (el) el.indeterminate = !allOn && chosen.size > 0;
              }}
              onChange={toggleAll}
            />
            Seleccionar todos
          </label>
          <div className="sb-imp-list" role="group" aria-label="Servidores encontrados">
            {candidates.map((c, i) => {
              const s = c.server;
              const exists = !isNew(c);
              const jump = c.jump;
              const title = exists
                ? `Ya está en SSHorus como «${c.existingName ?? s.name}»`
                : c.aliasUsedBy
                  ? `SSHorus ya exporta «${c.aliasUsedBy}» con el alias «${s.name}»: al exportar se te propondrá otro alias`
                  : jump?.kind === "unresolved"
                    ? `No se sabe por qué servidor pasa (ProxyJump ${jump.spec}): ${jump.reason}. Si lo importas, conectará directo hasta que elijas «Pasar por»`
                    : (s.keyPath ?? undefined);
              const needed = !exists && !on.has(i) && chosen.has(i);
              return (
                <label key={`${s.name}-${i}`} className={`sb-imp-row${exists ? " ssh-imp-exists" : ""}`} title={title}>
                  <input
                    type="checkbox"
                    checked={!exists && chosen.has(i)}
                    disabled={exists || needed}
                    title={needed ? "Hace falta: otro de los marcados pasa por él" : undefined}
                    onChange={() => toggle(i)}
                  />
                  <span className="sb-imp-name">{s.name}</span>
                  <span className="sb-imp-sub mono">
                    {userHostPort(s)}
                    {jump && jump.kind !== "unresolved" && ` · vía ${jump.name}`}
                  </span>
                  {s.auth === "key" && <KeyRound size={13} className="sb-imp-key" aria-label="Con llave" />}
                  {c.savedDirect !== null && (
                    <span className="ssh-imp-badge warn" title={`«${c.savedDirect}» tiene la misma dirección y usuario, pero entra directo. Si es el mismo, edítalo y pon «Pasar por» en vez de importarlo`}>
                      Guardado como directo
                    </span>
                  )}
                  {!exists && jump?.kind === "unresolved" && <span className="ssh-imp-badge warn">ProxyJump sin resolver</span>}
                  {exists ? (
                    <span className="ssh-imp-badge">Ya en SSHorus</span>
                  ) : (
                    c.aliasUsedBy && <span className="ssh-imp-badge warn">Alias en uso</span>
                  )}
                </label>
              );
            })}
          </div>
        </>
      )}
    </Modal>
  );
}
