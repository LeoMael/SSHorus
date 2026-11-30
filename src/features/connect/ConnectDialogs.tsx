// Diálogos del flujo de conexión (contraseña, frase, código 2FA, huella) + editores de servidor/proyecto.
// DUEÑO: agente Almacenamiento/Sidebar. App monta <ConnectDialogHost /> una vez.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { create } from "zustand";
import { KeyRound, Lock, ShieldCheck } from "lucide-react";
import { Modal } from "../../components/ui/Modal";
import type { HopRef, HostKeyInfo, ServerProfile } from "../../api/types";
import { viaSuffix } from "../../lib/jumps";
import { useProfiles } from "../../stores/profiles";
import { HostKeyDialog } from "./HostKeyDialog";
import "./ConnectDialogs.css";

export interface SecretAnswer {
  value: string;
  remember: boolean;
}

type Pending =
  | {
      kind: "secret";
      type: "password" | "passphrase";
      seq: number;
      profile: ServerProfile;
      error: string | null;
      note: string | null;
      resolve: (v: SecretAnswer | null) => void;
    }
  | {
      kind: "otp";
      seq: number;
      profile: ServerProfile;
      prompt: string | null;
      error: string | null;
      note: string | null;
      resolve: (code: string | null) => void;
    }
  | { kind: "hostkey"; changed: boolean; seq: number; hostKey: HostKeyInfo; hop: HopRef | null; resolve: (trust: boolean) => void };

/** Cola de diálogos: si varias conexiones preguntan a la vez, se muestran de uno en uno. */
const useConnectDialogs = create<{ queue: Pending[] }>(() => ({ queue: [] }));

/** Recuerda la última elección de «Recordar en el llavero» durante la sesión. */
let lastRemember = true;

let seq = 0;
type NoSeq<T> = T extends unknown ? Omit<T, "seq"> : never;

function ask(np: NoSeq<Pending>) {
  const p = { ...np, seq: ++seq } as Pending;
  useConnectDialogs.setState((s) => ({ queue: [...s.queue, p] }));
}

function finish(p: Pending) {
  useConnectDialogs.setState((s) => ({ queue: s.queue.filter((x) => x.seq !== p.seq) }));
}

/** Pide la contraseña. `note`: para qué se entra en él (servidor intermedio). null = cancelado. */
export function askPassword(profile: ServerProfile, error: string | null = null, note: string | null = null): Promise<SecretAnswer | null> {
  return new Promise((resolve) => ask({ kind: "secret", type: "password", profile, error, note, resolve }));
}

/** Pide la frase de la llave privada. null = cancelado. */
export function askPassphrase(profile: ServerProfile, error: string | null = null, note: string | null = null): Promise<SecretAnswer | null> {
  return new Promise((resolve) => ask({ kind: "secret", type: "passphrase", profile, error, note, resolve }));
}

/** Pide el código de verificación (2FA). `prompt` = pregunta del servidor. null = cancelado. */
export function askOtp(
  profile: ServerProfile,
  prompt: string | null,
  error: string | null = null,
  note: string | null = null,
): Promise<string | null> {
  return new Promise((resolve) => ask({ kind: "otp", profile, prompt, error, note, resolve }));
}

/** Pregunta si confiar en la huella del servidor (nueva o cambiada). `hop`: de qué salto es. */
export function confirmHostKey(hostKey: HostKeyInfo, changed: boolean, hop: HopRef | null = null): Promise<boolean> {
  return new Promise((resolve) => ask({ kind: "hostkey", changed, hostKey, hop, resolve }));
}

export function ConnectDialogHost() {
  const pending = useConnectDialogs((s) => s.queue[0] ?? null);
  const loaded = useProfiles((s) => s.loaded);
  const load = useProfiles((s) => s.load);

  useEffect(() => {
    if (!loaded) void load();
  }, [loaded, load]);

  let dialog = null;
  if (pending?.kind === "secret") {
    const p = pending;
    dialog = (
      <SecretDialog
        key={p.seq}
        kind={p.type}
        profile={p.profile}
        error={p.error}
        note={p.note}
        onDone={(v) => {
          finish(p);
          p.resolve(v);
        }}
      />
    );
  } else if (pending?.kind === "otp") {
    const p = pending;
    dialog = (
      <OtpDialog
        key={p.seq}
        profile={p.profile}
        prompt={p.prompt}
        error={p.error}
        note={p.note}
        onDone={(v) => {
          finish(p);
          p.resolve(v);
        }}
      />
    );
  } else if (pending) {
    const p = pending;
    dialog = (
      <HostKeyDialog
        key={p.seq}
        hostKey={p.hostKey}
        hop={p.hop}
        changed={p.changed}
        onDone={(v) => {
          finish(p);
          p.resolve(v);
        }}
      />
    );
  }

  // App lo monta justo después de los editores (EditorsHost): la huella de «Probar conexión» se ve encima
  // del editor de servidor.
  return dialog;
}

/** A qué servidor se entra (y, si es un intermedio, para qué). */
function Target({ profile, icon, note }: { profile: ServerProfile; icon: ReactNode; note: string | null }) {
  return (
    <>
      <div className="cd-target">
        {icon}
        <div className="cd-target-text">
          <strong>{profile.name}</strong>
          <span className="mono">
            {profile.username}@{profile.host}
            {profile.port !== 22 ? `:${profile.port}` : ""}
            {viaSuffix(profile, useProfiles.getState().servers)}
          </span>
        </div>
      </div>
      {note && <div className="dialog-message">{note}</div>}
    </>
  );
}

function SecretDialog({
  kind,
  profile,
  error,
  note,
  onDone,
}: {
  kind: "password" | "passphrase";
  profile: ServerProfile;
  error: string | null;
  note: string | null;
  onDone: (v: SecretAnswer | null) => void;
}) {
  const [value, setValue] = useState("");
  const [remember, setRemember] = useState(lastRemember);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => ref.current?.focus(), []);

  const isPw = kind === "password";
  const submit = () => {
    if (isPw && value === "") return;
    lastRemember = remember;
    onDone({ value, remember });
  };

  return (
    <Modal
      open
      title={isPw ? "Contraseña" : "Frase de la llave"}
      onClose={() => onDone(null)}
      width={420}
      className="cd-prompt"
      footer={
        <>
          <button className="btn" onClick={() => onDone(null)}>
            Cancelar
          </button>
          <button className="btn btn-primary" onClick={submit} disabled={isPw && value === ""}>
            Conectar
          </button>
        </>
      }
    >
      <Target profile={profile} icon={isPw ? <Lock size={16} /> : <KeyRound size={16} />} note={note} />
      {!isPw && profile.keyPath && (
        <div className="dialog-message">
          La llave <span className="mono cd-inline">{profile.keyPath}</span> está protegida con una frase.
        </div>
      )}
      <label className="field">
        <span>{isPw ? "Contraseña" : "Frase"}</span>
        <input
          ref={ref}
          className="input"
          type="password"
          value={value}
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && submit()}
        />
      </label>
      {error && <div className="field-error">{error}</div>}
      <label className="checkbox">
        <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
        Recordar en el llavero del sistema
      </label>
    </Modal>
  );
}

/** Pregunta del servidor, o null si viene vacía. */
function cleanPrompt(prompt: string | null): string | null {
  const t = (prompt ?? "").trim();
  return t === "" ? null : t;
}

function OtpDialog({
  profile,
  prompt,
  error,
  note,
  onDone,
}: {
  profile: ServerProfile;
  prompt: string | null;
  error: string | null;
  note: string | null;
  onDone: (code: string | null) => void;
}) {
  const [value, setValue] = useState("");
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => ref.current?.focus(), []);
  const question = cleanPrompt(prompt);
  const code = value.trim();
  const submit = () => {
    if (code !== "") onDone(code);
  };

  return (
    <Modal
      open
      title="Código de verificación"
      onClose={() => onDone(null)}
      width={420}
      className="cd-prompt"
      footer={
        <>
          <button className="btn" onClick={() => onDone(null)}>
            Cancelar
          </button>
          <button className="btn btn-primary" onClick={submit} disabled={code === ""}>
            Verificar
          </button>
        </>
      }
    >
      <Target profile={profile} icon={<ShieldCheck size={16} />} note={note} />
      <div className="dialog-message">
        El servidor pide un segundo factor. Escribe el código de tu aplicación de autenticación.
      </div>
      <label className="field">
        <span>{question ?? "Código"}</span>
        <input
          ref={ref}
          className="input mono cd-otp"
          type="text"
          inputMode="numeric"
          autoComplete="one-time-code"
          spellCheck={false}
          maxLength={64}
          value={value}
          aria-invalid={error ? true : undefined}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && submit()}
        />
      </label>
      {error && <div className="field-error">{error}</div>}
    </Modal>
  );
}
