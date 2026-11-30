// «Retraso al escribir»: interruptor, resumen por terminal e informe. La medición vive en
// features/terminal/latency y sigue al cerrar los Ajustes; aquí solo se lee, 2 veces por segundo.
import { useEffect, useState } from "react";
import { ClipboardCopy, Keyboard, RotateCcw } from "lucide-react";
import { clipboard } from "../../lib/clipboard";
import { toast } from "../../stores/toasts";
import {
  SEGMENTS,
  clockLabel,
  contextLabel,
  discardsLabel,
  framesLabel,
  latencyReport,
  latencySession,
  longTasksLabel,
  ms,
  setLatencyMeasuring,
  verdict,
  type GroupSnapshot,
  type LatencySnapshot,
} from "../../features/terminal/latency";
import { appDiagnostics, rendererInfo } from "./diagnostics";

const REFRESH_MS = 500;

const read = () => latencySession()?.snapshot() ?? null;

/** Entorno de dibujado para el informe: sin servidores ni rutas. */
async function systemLines(): Promise<string[]> {
  const sys = await appDiagnostics().catch(() => null);
  const gpu = rendererInfo();
  const out = [`Tarjeta gráfica: ${gpu.renderer ?? "desconocida"} (${gpu.webgl})`, `Escala de pantalla: ${window.devicePixelRatio}`];
  if (!sys) return out;
  const env = sys.env.filter((e) => e.value !== null).map((e) => `${e.name}=${e.value}`);
  return [
    `Sistema: ${sys.osName ?? sys.os} (${sys.arch})${sys.nvidiaDriver ? ", con driver NVIDIA" : ""}${sys.debugBuild ? ", compilación de DESARROLLO" : ""}`,
    `Motor de la ventana: ${sys.webviewVersion ?? "desconocido"}`,
    `Variables: ${env.length ? env.join(", ") : "ninguna"}`,
    ...out,
  ];
}

export function LatencySection() {
  const [snap, setSnap] = useState<LatencySnapshot | null>(read);
  const on = snap !== null;

  useEffect(() => {
    if (!on) return;
    const id = window.setInterval(() => setSnap(read()), REFRESH_MS);
    return () => window.clearInterval(id);
  }, [on]);

  const measure = (next: boolean) => {
    setLatencyMeasuring(next);
    setSnap(read());
  };

  const copy = async () => {
    const s = read();
    if (!s) return;
    try {
      await clipboard.write(latencyReport(s, await systemLines()));
      toast.success("Informe copiado", "Solo tiempos: no incluye lo que escribiste ni el servidor.");
    } catch (e) {
      toast.error("No se pudo copiar el informe", e);
    }
  };

  return (
    <section className="dg-section">
      <div className="dg-section-head">
        <h4 className="section-label">Retraso al escribir</h4>
        <span className="dg-muted">{on ? "midiendo" : ""}</span>
        {on && (
          <>
            <button className="btn dg-small" onClick={() => measure(true)}>
              <RotateCcw size={13} /> Empezar de cero
            </button>
            <button className="btn dg-small" onClick={() => void copy()} disabled={snap.groups.length === 0}>
              <ClipboardCopy size={13} /> Copiar informe
            </button>
          </>
        )}
        <button className={on ? "btn dg-small" : "btn btn-primary dg-small"} onClick={() => measure(!on)}>
          <Keyboard size={13} /> {on ? "Apagar" : "Medir"}
        </button>
      </div>
      {on ? (
        <Results snap={snap} />
      ) : (
        <p className="dg-muted">
          Mide cuánto tarda cada tecla en verse en la terminal y en qué parte se va el tiempo. Nunca guarda qué escribes.
        </p>
      )}
    </section>
  );
}

function Results({ snap }: { snap: LatencySnapshot }) {
  return (
    <>
      <p className="dg-muted">
        Cierra los Ajustes, escribe en una terminal durante un minuto y vuelve aquí. Espera a ver cada letra antes de la siguiente:
        si se pisan, esa muestra se descarta. Para separar la red, escribe también en una terminal de «Este equipo».
      </p>
      {snap.groups.map((g) => (
        <GroupTable key={JSON.stringify(g.context)} group={g} snap={snap} />
      ))}
      <dl className="dg-kv">
        <dt>Fotogramas al escribir</dt>
        <dd>{framesLabel(snap.frames)}</dd>
        <dt>Tareas largas</dt>
        <dd>{longTasksLabel(snap.longTasks)}</dd>
        <dt>Reloj</dt>
        <dd>{clockLabel(snap.clockMs)}</dd>
      </dl>
      <p className="dg-note">
        «Hasta 2 fotogramas después» es una aproximación a verlo en pantalla: no incluye el compositor ni el monitor. Pasa el ratón por
        cada tramo para ver qué mide. Se guardan las últimas 400 muestras de cada tramo.
      </p>
    </>
  );
}

function GroupTable({ group, snap }: { group: GroupSnapshot; snap: LatencySnapshot }) {
  const discards = discardsLabel(group);
  return (
    <>
      <p className="dg-muted">{contextLabel(group.context)}</p>
      <p className="dg-lat-verdict">{verdict(group, snap.frames)}</p>
      <div className="dg-table-wrap">
        <table className="dg-table">
          <thead>
            <tr>
              <th>Tramo</th>
              <th>n</th>
              <th>Mediana</th>
              <th>p95</th>
              <th>Máx</th>
            </tr>
          </thead>
          <tbody>
            {SEGMENTS.map(({ id, label, note }) => {
              const v = group.segments[id];
              return (
                <tr key={id} title={note}>
                  <td>{label}</td>
                  <td>{v?.n ?? 0}</td>
                  <td>{v ? ms(v.median) : "—"}</td>
                  <td>{v ? ms(v.p95) : "—"}</td>
                  <td>{v ? ms(v.max) : "—"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="dg-note">
        {group.keys} teclas ({group.ime} por el método de entrada). Descartadas: {discards || "ninguna"}.
      </p>
    </>
  );
}
