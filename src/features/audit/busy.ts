// ¿Ya se está auditando un servidor? Lo miran la auditoría programada y «Auditar proyecto» para no auditar el
// mismo servidor dos veces a la vez (una tarea pisaría la fila de la otra).
import { useTabs } from "../../stores/tabs";
import { rowBusy } from "./projectAudit";
import { useProjectAudit } from "./projectStore";
import { useAuditRun } from "./runState";

/** En «Auditar proyecto», en la programada o a mano en Administración → Auditoría (en una pestaña suya). */
export function serverAuditBusy(profileId: string): boolean {
  if (rowBusy(useProjectAudit.getState().rows[profileId])) return true;
  const running = useAuditRun.getState().running;
  return useTabs.getState().tabs.some((t) => t.profileId === profileId && t.sessionId in running);
}
