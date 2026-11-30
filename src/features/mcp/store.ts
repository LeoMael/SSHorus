// Estado del servidor MCP en la interfaz: estado del servidor, permisos pendientes y actividad.
// El estado de verdad vive en el motor (src-tauri/src/mcp); aquí se refleja con sus eventos.
import { create } from "zustand";
import { listen } from "@tauri-apps/api/event";
import {
  EV_MCP_ACTIVITY,
  EV_MCP_AUTO,
  EV_MCP_APPROVAL,
  EV_MCP_APPROVAL_DONE,
  EV_MCP_STATUS,
  EV_MCP_PAIR_DONE,
  EV_MCP_PAIR_REQUEST,
  EV_MCP_PAIRED,
  EV_MCP_UI_REQUEST,
  mcp,
  type AuditEntry,
  type McpApprovalRequest,
  type McpAutoState,
  type McpPairedClient,
  type McpPairPrompt,
  type McpStatus,
  type McpUiRequest,
} from "../../api/mcp";
import { toast } from "../../stores/toasts";
import { currentAuto } from "./pairing";
import { handleUiRequest } from "./uiBridge";

/** Acciones que se guardan en la lista (las mismas que el motor). */
const KEEP = 300;

interface McpUiState {
  status: McpStatus | null;
  /** Peticiones de permiso pendientes, la más antigua primero. */
  approvals: McpApprovalRequest[];
  /** Actividad del asistente, la más reciente primero. */
  activity: AuditEntry[];
  activityOpen: boolean;
  /** Servidores con «Aceptar automáticamente» activo o guardado (también donde hoy nadie puede usarlo: `usable`). */
  auto: McpAutoState[];
  /** `auto` ya llegó del motor (antes, vacío no dice nada). */
  autoKnown: boolean;
  /** Asistentes que piden emparejarse, el más antiguo primero. */
  pairRequests: McpPairPrompt[];
  /** Asistentes emparejados. */
  paired: McpPairedClient[];
}

export const useMcp = create<McpUiState>(() => ({
  status: null,
  approvals: [],
  activity: [],
  activityOpen: false,
  auto: [],
  autoKnown: false,
  pairRequests: [],
  paired: [],
}));

export async function refreshPaired() {
  try {
    useMcp.setState({ paired: await mcp.pairedClients() });
  } catch {
    /* el motor aún arranca: llegará el evento */
  }
}

/** Quita una petición de emparejado de la cola (respondida o vencida). */
export function dropPairRequest(id: string) {
  useMcp.setState((s) => ({ pairRequests: s.pairRequests.filter((p) => p.id !== id) }));
}

export async function refreshAuto() {
  try {
    useMcp.setState({ auto: await mcp.autoList(), autoKnown: true });
  } catch {
    /* el motor aún arranca */
  }
}

/** Modos automáticos que siguen vigentes ahora (los temporales caducan solos en el motor) y alguien puede usar. */
export function activeAuto(list: McpAutoState[], now = Date.now()): McpAutoState[] {
  return currentAuto(list, now).filter((a) => a.usable);
}

/** Acciones peligrosas aceptadas solas que ya se avisaron (aviso breve, una vez por acción). */
const warned = new Set<string>();

function warnAutoDanger(e: AuditEntry) {
  if (!e.auto || !e.autoDanger || warned.has(e.id)) return;
  warned.add(e.id);
  if (warned.size > 500) warned.clear();
  toast.info(
    "Aceptado automáticamente (peligroso)",
    `${e.serverName ?? "Servidor"}: ${e.detail.length > 120 ? `${e.detail.slice(0, 120)}…` : e.detail}`,
  );
}

export function openActivity() {
  useMcp.setState({ activityOpen: true });
  void refreshActivity();
}

export function closeActivity() {
  useMcp.setState({ activityOpen: false });
}

export async function refreshStatus() {
  try {
    useMcp.setState({ status: await mcp.status() });
  } catch {
    /* el motor aún arranca: llegará el evento */
  }
}

export async function refreshActivity() {
  try {
    useMcp.setState({ activity: await mcp.activity() });
  } catch {
    /* sin datos: la lista se queda como está */
  }
}

function upsertActivity(e: AuditEntry) {
  useMcp.setState((s) => {
    const i = s.activity.findIndex((x) => x.id === e.id);
    if (i >= 0) {
      const next = s.activity.slice();
      next[i] = e;
      return { activity: next };
    }
    return { activity: [e, ...s.activity].slice(0, KEEP) };
  });
}

let started = false;

/** Una vez, en la ventana principal: escucha al motor (permisos, actividad y peticiones). */
export function initMcp() {
  if (started) return;
  started = true;
  void listen<McpApprovalRequest>(EV_MCP_APPROVAL, (e) => {
    useMcp.setState((s) =>
      s.approvals.some((a) => a.id === e.payload.id) ? s : { approvals: [...s.approvals, e.payload] },
    );
  });
  void listen<string>(EV_MCP_APPROVAL_DONE, (e) => {
    useMcp.setState((s) => ({ approvals: s.approvals.filter((a) => a.id !== e.payload) }));
  });
  void listen<AuditEntry>(EV_MCP_ACTIVITY, (e) => {
    warnAutoDanger(e.payload);
    upsertActivity(e.payload);
  });
  void listen<McpAutoState[]>(EV_MCP_AUTO, (e) => useMcp.setState({ auto: e.payload, autoKnown: true }));
  void refreshAuto();
  void listen<McpStatus>(EV_MCP_STATUS, (e) => useMcp.setState({ status: e.payload }));
  void listen<McpUiRequest>(EV_MCP_UI_REQUEST, (e) => void handleUiRequest(e.payload));
  void listen<McpPairPrompt>(EV_MCP_PAIR_REQUEST, (e) => {
    useMcp.setState((s) =>
      s.pairRequests.some((p) => p.id === e.payload.id)
        ? s
        : { pairRequests: [...s.pairRequests, e.payload], auto: e.payload.auto, autoKnown: true },
    );
  });
  void listen<string>(EV_MCP_PAIR_DONE, (e) => dropPairRequest(e.payload));
  void listen<McpPairedClient[]>(EV_MCP_PAIRED, (e) => useMcp.setState({ paired: e.payload }));
  void refreshPaired();
  void mcp
    .pairPending()
    .then((pairRequests) => useMcp.setState({ pairRequests }))
    .catch(() => {});
  void refreshStatus();
  void refreshActivity();
  void mcp
    .pendingApprovals()
    .then((approvals) => useMcp.setState({ approvals }))
    .catch(() => {});
}
