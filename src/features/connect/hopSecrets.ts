// Lo que se escribió para cada servidor intermedio durante un intento de conexión: cada secreto es de SU
// salto y los códigos 2FA se gastan al usarlos. Sin diálogos, para poder probarlo (hopSecrets.test.ts).
import type { HopSecret, HopSecrets } from "../../api/ssh";
import type { HopRef } from "../../api/types";

interface Entry {
  index: number;
  secret: HopSecret;
}

export class HopSecretBox {
  private byId = new Map<string, Entry>();
  private declined = new Set<string>();

  /** El usuario no quiso dar el dato de ese salto: con la caja compartida no se vuelve a preguntar. */
  decline(id: string): void {
    this.declined.add(id);
  }

  isDeclined(id: string): boolean {
    return this.declined.has(id);
  }

  /** La conexión salió bien: los códigos ya se usaron (las contraseñas valen para la siguiente). */
  succeeded(): void {
    for (const e of this.byId.values()) e.secret = { ...e.secret, otp: undefined };
  }

  /** Lo escrito para ese salto hasta ahora. */
  get(id: string): HopSecret {
    return this.byId.get(id)?.secret ?? {};
  }

  set(hop: HopRef, patch: HopSecret): void {
    this.byId.set(hop.profileId, { index: hop.index, secret: { ...this.get(hop.profileId), ...patch } });
  }

  /** Lo que se manda en el próximo intento (undefined = nada). */
  all(): HopSecrets | undefined {
    if (this.byId.size === 0) return undefined;
    return Object.fromEntries([...this.byId].map(([id, e]) => [id, { ...e.secret }]));
  }

  /**
   * Un intento falló en `hop`: los códigos de ese salto y de los de antes ya se usaron (no valen otra vez);
   * los de más adelante ni se llegaron a mandar. Devuelve si el salto que falló llevaba código.
   */
  failedAt(hop: HopRef): boolean {
    if (!hop.opened) return false; // faltaba algo antes de abrir nada: no se mandó ninguno
    const sentCode = this.get(hop.profileId).otp !== undefined;
    for (const e of this.byId.values()) {
      if (e.index <= hop.index) e.secret = { ...e.secret, otp: undefined };
    }
    return sentCode;
  }
}
