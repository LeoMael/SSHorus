// Permisos por servidor de un asistente emparejado: un selector por servidor y atajos para todos.
// Lo usan el diálogo «Conectar un asistente» (con `notes`: lo pedido, lo que cambia y dónde está activo
// «Aceptar automáticamente») y «Cambiar permisos» en Ajustes.
import { AlertTriangle } from "lucide-react";
import type { McpAccess } from "../../api/mcp";
import { Segmented } from "../ui/Segmented";
import { autoText } from "../../features/mcp/AutoAccept";
import { levelOf, PAIR_LEVELS, type AccessNote, type PairLevel } from "../../features/mcp/pairing";
import "./McpPairing.css";

interface Props {
  servers: { id: string; name: string }[];
  access: Record<string, McpAccess>;
  onChange: (next: Record<string, McpAccess>) => void;
  /** Avisos por servidor (solo en el diálogo). */
  notes?: Record<string, AccessNote>;
}

const levelLabel = (level: PairLevel) => PAIR_LEVELS.find((l) => l.value === level)?.label ?? level;

function Notes({ note }: { note: AccessNote }) {
  if (!note.asked && !note.before && !note.auto) return null;
  return (
    <div className="mpair-row-notes">
      {note.asked && (
        <span className={note.asked === "full" ? "mpair-asked full" : "mpair-asked"}>
          Pedido por el asistente: {levelLabel(note.asked)}
        </span>
      )}
      {note.before && <span className="mpair-before">Cambia: antes tenía {note.before}</span>}
      {note.auto && (
        <span className={note.auto.level === "all" ? "mpair-auto all" : "mpair-auto"}>
          <AlertTriangle size={12} /> Aquí está activo Aceptar automáticamente: {autoText(note.auto)}. Hará cambios sin preguntarte.
        </span>
      )}
    </div>
  );
}

export function AccessPicker({ servers, access, onChange, notes }: Props) {
  if (servers.length === 0) return <p className="mpair-muted">Aún no tienes servidores guardados.</p>;
  const setAll = (level: PairLevel) => onChange(Object.fromEntries(servers.map((s) => [s.id, level])));
  return (
    <div className="mpair-access">
      {servers.length > 1 && (
        <div className="mpair-all">
          <span>Todos:</span>
          {PAIR_LEVELS.map((l) => (
            <button key={l.value} type="button" className="btn btn-sm" onClick={() => setAll(l.value)} title={l.title}>
              {l.label}
            </button>
          ))}
        </div>
      )}
      {servers.map((s) => (
        <div key={s.id}>
          <div className="mpair-access-row">
            <span className="mpair-server">{s.name}</span>
            <Segmented<PairLevel>
              label={`Acceso a ${s.name}`}
              value={levelOf(access, s.id)}
              options={PAIR_LEVELS}
              onChange={(v) => onChange({ ...access, [s.id]: v })}
            />
          </div>
          {notes?.[s.id] && <Notes note={notes[s.id]} />}
        </div>
      ))}
    </div>
  );
}
