// La credencial guardada de una base. Con SSHorus bloqueado no se puede leer: no es lo mismo que «no hay
// ninguna», y se dice así cuando ninguna otra forma de entrar sirve.
import { isApiError } from "../../api/core";
import { dbCreds, type DbCredential } from "../../api/db";

export const LOCKED_DB_NOTE = "SSHorus está bloqueado: la contraseña guardada de esta base no se puede usar hasta desbloquearlo.";

export interface SavedCredential {
  saved: DbCredential | null;
  /** Había que mirar en la bóveda y está bloqueada. */
  locked: boolean;
}

export async function savedCredential(profileId: string, target: string): Promise<SavedCredential> {
  try {
    return { saved: await dbCreds.get(profileId, target), locked: false };
  } catch (e) {
    return { saved: null, locked: isApiError(e, "Locked") };
  }
}

/** El motivo de no poder entrar, con el aviso del bloqueo delante si hace falta. */
export function withLockNote(message: string, locked: boolean): string {
  return locked ? `${LOCKED_DB_NOTE} ${message}` : message;
}
