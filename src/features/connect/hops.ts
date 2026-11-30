// Diálogos de los servidores intermedios al conectar o probar: contraseña, frase, código 2FA y huella de
// CADA salto, diciendo de cuál es. Lo usan connect.ts, multirun/connect.ts y serverTest.ts.
import { ssh, type HopSecrets } from "../../api/ssh";
import { errorMessage, type ApiError } from "../../api/core";
import type { HopRef, ServerProfile } from "../../api/types";
import { jumpChain } from "../../lib/jumps";
import { useProfiles } from "../../stores/profiles";
import { askOtp, askPassphrase, askPassword, confirmHostKey } from "./ConnectDialogs";
import { HopSecretBox } from "./hopSecrets";

/** Qué hacer con un error: repetir, el usuario canceló, no tiene arreglo, o null = no es de un intermedio. */
export type HopStep = { kind: "retry" } | { kind: "cancel" } | { kind: "fail"; message: string } | null;

const RETRY: HopStep = { kind: "retry" };
const CANCEL: HopStep = { kind: "cancel" };

export class HopDialogs {
  private prompts = new Map<string, string>();
  private readonly target: ServerProfile;
  private readonly box: HopSecretBox;

  /**
   * `target`: el servidor al que se conecta (puede estar sin guardar). `shared`: la misma caja para varios
   * destinos seguidos que pasan por los mismos intermedios (así no se pide una vez por cada uno).
   */
  constructor(target: ServerProfile, shared?: HopSecretBox) {
    this.target = target;
    this.box = shared ?? new HopSecretBox();
  }

  /** El intento salió bien. */
  succeeded(): void {
    this.box.succeeded();
  }

  /** Vueltas máximas: las de una conexión directa por cada servidor de la cadena. */
  steps(direct: number): number {
    return direct * (1 + jumpChain(this.target, useProfiles.getState().servers).hops.length);
  }

  secrets(): HopSecrets | undefined {
    return this.box.all();
  }

  /** Tras un intento fallido: si el error es de un intermedio, pregunta lo que haga falta para repetir. */
  async answer(e: ApiError): Promise<HopStep> {
    const hop = e.hop;
    if (!hop) return null;
    const sentCode = this.box.failedAt(hop);
    if (hop.dest) return null;
    if (this.box.isDeclined(hop.profileId)) return CANCEL;
    const step = await this.ask(e, hop, sentCode);
    if (step?.kind === "cancel") this.box.decline(hop.profileId);
    return step;
  }

  private async ask(e: ApiError, hop: HopRef, sentCode: boolean): Promise<HopStep> {
    const profile = useProfiles.getState().getServer(hop.profileId);
    if (!profile) return { kind: "fail", message: e.message };
    const note = `Servidor intermedio para llegar a «${this.target.name || this.target.host}».`;
    const typed = this.box.get(hop.profileId);
    switch (e.kind) {
      case "NeedsOtp":
        return this.otp(hop, profile, e.detail, sentCode, note);
      case "NeedsPassword":
        return this.password(hop, profile, typed.password !== undefined, note);
      case "AuthFailed":
        if (sentCode) return this.otp(hop, profile, null, true, note);
        if (profile.auth === "password" || typed.password !== undefined) return this.password(hop, profile, true, note);
        return { kind: "fail", message: e.message };
      case "NeedsPassphrase": {
        const r = await askPassphrase(profile, typed.passphrase !== undefined ? "Frase incorrecta" : null, note);
        if (!r) return CANCEL;
        this.box.set(hop, { passphrase: r.value, save: r.remember });
        return RETRY;
      }
      case "HostKeyUnknown":
      case "HostKeyChanged":
        return this.hostKey(e, hop);
      case "Canceled":
        return CANCEL;
      default:
        return { kind: "fail", message: e.message };
    }
  }

  private async password(hop: HopRef, profile: ServerProfile, wrong: boolean, note: string): Promise<HopStep> {
    const r = await askPassword(profile, wrong ? "Contraseña incorrecta" : null, note);
    if (!r) return CANCEL;
    this.box.set(hop, { password: r.value, save: r.remember });
    return RETRY;
  }

  private async otp(hop: HopRef, profile: ServerProfile, prompt: string | null, wrong: boolean, note: string): Promise<HopStep> {
    if (prompt) this.prompts.set(hop.profileId, prompt);
    const code = await askOtp(profile, this.prompts.get(hop.profileId) ?? null, wrong ? "Código incorrecto" : null, note);
    if (code === null) return CANCEL;
    this.box.set(hop, { otp: code });
    return RETRY;
  }

  private async hostKey(e: ApiError, hop: HopRef): Promise<HopStep> {
    if (!e.hostKey) return { kind: "fail", message: e.message };
    if (!(await confirmHostKey(e.hostKey, e.kind === "HostKeyChanged", hop))) return CANCEL;
    try {
      await ssh.trustHost(e.hostKey.host, e.hostKey.port, e.hostKey.keyOpenssh);
    } catch (err) {
      return { kind: "fail", message: `No se pudo guardar la huella del servidor: ${errorMessage(err)}` };
    }
    return RETRY;
  }
}
