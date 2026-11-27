// Qué auditorías a mano están en marcha (Administración → Auditoría), por sesión. Aparte de run.ts para que
// el planificador de la auditoría programada lo pueda mirar sin cargar todo lo de auditar al arrancar.
import { create } from "zustand";

interface AuditRunState {
  /** Paso en curso por sesión (no está = no se audita). */
  running: Record<string, string>;
  set: (sessionId: string, step: string | null) => void;
}

export const useAuditRun = create<AuditRunState>((set) => ({
  running: {},
  set: (sessionId, step) =>
    set((s) => {
      const running = { ...s.running };
      if (step === null) delete running[sessionId];
      else running[sessionId] = step;
      return { running };
    }),
}));
