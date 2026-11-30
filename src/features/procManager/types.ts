// Apps de pm2 (gestor de procesos de Node) de cada usuario del servidor: tipos.

export type Pm2Status = "online" | "stopped" | "errored" | "launching" | "stopping" | "saved" | "other";

export interface Pm2App {
  /** Número de pm2 (`pm_id`): con él van los comandos. null en la lista guardada (dump.pm2). */
  id: number | null;
  name: string;
  /** PID del proceso (null o 0 si está parada). */
  pid: number | null;
  status: Pm2Status;
  rawStatus: string;
  restarts: number;
  /** Reinicios por caídas al poco de arrancar. */
  unstable: number;
  /** Cuándo arrancó (ms desde epoch). */
  uptime: number | null;
  cpu: number | null;
  /** Bytes. */
  memory: number | null;
  cwd: string | null;
  mode: "fork" | "cluster" | null;
  script: string | null;
  namespace: string | null;
  /** Puertos TCP en escucha de su proceso (en modo cluster, los del daemon si se sabe que son suyos). */
  ports: number[];
  /** Variable PORT de su entorno (pista; no tiene por qué ser lo que escucha). */
  envPort: number | null;
}

/** Arranque con el servidor (`pm2 startup` crea el servicio de systemd `pm2-<usuario>`). */
export type Pm2Startup = "enabled" | "disabled" | "missing" | "unknown";

export interface Pm2Install {
  /** Ruta del programa pm2 (null = no se encontró aunque haya daemon o carpeta ~/.pm2). */
  pm2: string | null;
  /** Carpeta de `node` (pm2 la necesita en el PATH). */
  nodeDir: string | null;
  /** PM2_HOME (~/.pm2). */
  home: string;
  /** PID del «God Daemon» (null = pm2 no está en marcha para este usuario). */
  daemon: number | null;
  /** Hay lista guardada (`pm2 save` → dump.pm2): es lo que vuelve al reiniciar. */
  dump: boolean;
  startup: Pm2Startup;
}

export interface Pm2User {
  user: string;
  uid: number;
  home: string;
  /** PM2_HOME: un usuario puede tener varios pm2 en marcha, uno por carpeta. */
  pm2Home: string;
  /** PID del «God Daemon» que se encontró al buscar (aunque luego no se pudiera leer). */
  daemon: number | null;
  /** null = no se pudo leer (ver `error`). */
  install: Pm2Install | null;
  /** Las apps en marcha (o, con pm2 parado, las de la lista guardada: `saved`). */
  apps: Pm2App[];
  saved: boolean;
  error: string | null;
}

export interface Pm2Read {
  me: string | null;
  users: Pm2User[];
  /** Se buscó con sudo (se ven los de todos los usuarios). */
  elevated: boolean;
}

/** Con quién y cómo se ejecuta pm2 para un usuario (rutas ya validadas). */
export interface Pm2Target {
  user: string;
  uid: number;
  home: string;
  pm2Home: string;
  pm2: string;
  nodeDir: string | null;
  /** Es el usuario conectado: sin sudo. */
  self: boolean;
}
