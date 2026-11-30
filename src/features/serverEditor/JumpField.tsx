// «Pasar por»: servidor intermedio (bastión) por el que se llega a este.
import { Waypoints } from "lucide-react";
import type { ServerProfile } from "../../api/types";
import { jumpCandidates, jumpIssue, viaLabel } from "../../lib/jumps";
import { serverAddress } from "../profiles/serverMatches";
import type { ServerFormFields } from "./serverForm";
import type { ClearError, SetFields } from "./useServerForm";

export function JumpField({
  fields,
  set,
  error,
  clearErr,
  servers,
  selfId,
}: {
  fields: ServerFormFields;
  set: SetFields;
  error: string | null;
  clearErr: ClearError;
  servers: readonly ServerProfile[];
  selfId: string;
}) {
  const { jumpId } = fields;
  const options = jumpCandidates(selfId, servers);
  // Sin otros servidores no hay nada que elegir (salvo que ya tuviera uno puesto).
  if (options.length === 0 && !jumpId) return null;
  const via = viaLabel({ id: selfId, jumpId }, servers);
  // No impide guardar (lo que sí lo impide llega en `error` al guardar).
  const issue = jumpIssue(selfId, jumpId, servers);
  const missing = jumpId && !options.some((s) => s.id === jumpId);
  return (
    <label className="field">
      <span>Pasar por (opcional)</span>
      <select
        className="select"
        value={jumpId ?? ""}
        onChange={(e) => {
          set({ jumpId: e.target.value || null });
          clearErr("jump");
        }}
      >
        <option value="">Conexión directa</option>
        {missing && <option value={jumpId}>{servers.find((s) => s.id === jumpId)?.name ?? "(servidor borrado)"}</option>}
        {options.map((s) => (
          <option key={s.id} value={s.id}>
            {s.name} ({serverAddress(s)})
          </option>
        ))}
      </select>
      {error || issue ? (
        <div className="cd-err">{error ?? issue?.message}</div>
      ) : (
        via && (
          <small className="cd-field-hint">
            <Waypoints size={12} /> Se entra por {via} y desde allí a este servidor. El host de arriba es el que ve el intermedio.
          </small>
        )
      )}
    </label>
  );
}
