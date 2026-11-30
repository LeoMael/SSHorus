import { call } from "./core";
import type { ServerProfile, SessionInfo } from "./types";

/** Resultado correcto de «Probar conexión». */
export interface ConnectionTest {
  /**
   * null = se comprobó todo. Si no: lo que no se pudo probar (contraseña o frase sin escribir, o el
   * servidor pide un código 2FA); la red y la huella sí se comprobaron.
   */
  skipped: "password" | "passphrase" | "otp" | null;
  elapsedMs: number;
}

/** Lo que escribió el usuario para entrar en un servidor intermedio. */
export interface HopSecret {
  password?: string;
  passphrase?: string;
  /** Código de un solo uso (2FA). */
  otp?: string;
  /** Guardarlo si la conexión sale bien. */
  save?: boolean;
}

/** Por id del servidor intermedio. */
export type HopSecrets = Record<string, HopSecret>;

export const ssh = {
  /** Errores esperados: NeedsOtp (pedir código 2FA y reintentar con otp + la misma contraseña), NeedsPassword, NeedsPassphrase, AuthFailed, HostKeyUnknown, HostKeyChanged, Network. Con servidores intermedios, `hop` dice en cuál falló. */
  connect: (
    profileId: string,
    opts: { password?: string; passphrase?: string; otp?: string; saveSecret?: boolean; hops?: HopSecrets } = {},
  ) =>
    call<SessionInfo>("ssh_connect", {
      profileId,
      password: opts.password ?? null,
      passphrase: opts.passphrase ?? null,
      otp: opts.otp ?? null,
      saveSecret: opts.saveSecret ?? null,
      hops: opts.hops ?? null,
    }),
  trustHost: (host: string, port: number, keyOpenssh: string) =>
    call<void>("ssh_trust_host", { host, port, keyOpenssh }),
  /**
   * «Probar conexión» del editor de servidor: conecta y autentica con los datos del formulario (sin
   * guardar nada) y desconecta. Máx. 10 s por cada servidor de la cadena. Errores: los de `connect` (sin NeedsPassword/NeedsOtp:
   * van en `skipped`) y Canceled.
   */
  testConnection: (
    testId: string,
    profile: ServerProfile,
    opts: { password?: string; passphrase?: string; useSavedSecret?: boolean; hops?: HopSecrets } = {},
  ) =>
    call<ConnectionTest>("ssh_test_connection", {
      testId,
      profile,
      password: opts.password ?? null,
      passphrase: opts.passphrase ?? null,
      useSavedSecret: opts.useSavedSecret ?? null,
      hops: opts.hops ?? null,
    }),
  cancelTest: (testId: string) => call<void>("ssh_cancel_test", { testId }),
  disconnect: (sessionId: string) => call<void>("ssh_disconnect", { sessionId }),
  listSessions: () => call<SessionInfo[]>("ssh_list_sessions"),
  /**
   * Se va a reiniciar el servidor de esa sesión: al caerse, todas sus sesiones (y las que pasan por él)
   * esperan hasta `waitSecs` (máx. 900) a que vuelva, aunque la reconexión automática esté desactivada.
   * 0 = ya no. Devuelve cuántas sesiones quedaron avisadas.
   */
  expectReboot: (sessionId: string, waitSecs: number) => call<number>("ssh_expect_reboot", { sessionId, waitSecs }),
};
