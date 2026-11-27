// Salidas reales para las pruebas de pm2 y de quién lanzó un programa (pm2 5.4.3, Node 24, tmux 3.5,
// util-linux), con las rutas cambiadas a /home/ana. Las líneas de @@procs son las del script de Puertos.

/**
 * `pm2 jlist` (recortado: solo algunas claves de pm2_env) con un aviso delante, como el que da pm2 si su
 * daemon es de otra versión, y una contraseña en el entorno que no debe salir del servidor.
 */
export const JLIST = [
  ">>>> In-memory PM2 is out-of-date, do:",
  ">>>> $ pm2 update",
  "In memory PM2 version: 5.3.0",
  "Local PM2 version: 5.4.3",
  '[{"pid":93972,"name":"worker","pm2_env":{"kill_retry_time":100,"username":"ana","treekill":true,"autorestart":true,"autostart":true,"env":{"PORT":"3918","DB_PASSWORD":"s3cr3t-no-debe-salir","PM2_HOME":"/home/ana/.pm2"},"namespace":"default","name":"worker","pm_exec_path":"/home/ana/apps/web/app/server.js","pm_cwd":"/home/ana/apps/web","exec_interpreter":"node","exec_mode":"cluster_mode","instances":2,"pm_out_log_path":"/home/ana/.pm2/logs/worker-out-1.log","pm_err_log_path":"/home/ana/.pm2/logs/worker-error-1.log","pm_pid_path":"/home/ana/.pm2/pids/worker-1.pid","PORT":"3918","PM2_HOME":"/home/ana/.pm2","unique_id":"8cd523ee-b6c5-425a-8a05-be5b09ab07d3","status":"online","pm_uptime":1795794989845,"created_at":1795794989845,"pm_id":1,"restart_time":0,"unstable_restarts":0,"version":"1.0.0","node_version":"24.18.0","DB_PASSWORD":"s3cr3t-no-debe-salir"},"pm_id":1,"monit":{"memory":74604544,"cpu":0.1}},{"pid":93979,"name":"worker","pm2_env":{"kill_retry_time":100,"username":"ana","treekill":true,"autorestart":true,"autostart":true,"env":{"PORT":"3918","DB_PASSWORD":"s3cr3t-no-debe-salir","PM2_HOME":"/home/ana/.pm2"},"namespace":"default","name":"worker","pm_exec_path":"/home/ana/apps/web/app/server.js","pm_cwd":"/home/ana/apps/web","exec_interpreter":"node","exec_mode":"cluster_mode","instances":2,"pm_out_log_path":"/home/ana/.pm2/logs/worker-out-2.log","pm_err_log_path":"/home/ana/.pm2/logs/worker-error-2.log","pm_pid_path":"/home/ana/.pm2/pids/worker-2.pid","PORT":"3918","PM2_HOME":"/home/ana/.pm2","unique_id":"8cd523ee-b6c5-425a-8a05-be5b09ab07d3","status":"online","pm_uptime":1795794989880,"created_at":1795794989880,"pm_id":2,"restart_time":0,"unstable_restarts":0,"version":"1.0.0","node_version":"24.18.0","DB_PASSWORD":"s3cr3t-no-debe-salir"},"pm_id":2,"monit":{"memory":74518528,"cpu":0.1}},{"pid":100197,"name":"api-web","pm2_env":{"kill_retry_time":100,"username":"ana","treekill":true,"autorestart":true,"autostart":true,"env":{"PORT":"3917","DB_PASSWORD":"s3cr3t-no-debe-salir","PM2_HOME":"/home/ana/.pm2"},"namespace":"default","name":"api-web","pm_exec_path":"/home/ana/apps/web/app/server.js","pm_cwd":"/home/ana/apps/web","exec_interpreter":"node","exec_mode":"fork_mode","instances":1,"pm_out_log_path":"/home/ana/.pm2/logs/api-web-out.log","pm_err_log_path":"/home/ana/.pm2/logs/api-web-error.log","pm_pid_path":"/home/ana/.pm2/pids/api-web-3.pid","PORT":"3917","PM2_HOME":"/home/ana/.pm2","unique_id":"ff97bbfa-b1bc-4755-9e73-f7f2621a0eca","status":"online","pm_uptime":1795795514825,"created_at":1795795514825,"pm_id":3,"restart_time":0,"unstable_restarts":0,"version":"1.0.0","node_version":"24.18.0","DB_PASSWORD":"s3cr3t-no-debe-salir"},"pm_id":3,"monit":{"memory":71589888,"cpu":0.1}}]',
].join("\n");

/**
 * Script de Puertos con sudo: app de pm2 en modo fork (3917, con su entorno), en modo cluster (3918, la
 * tiene el daemon), tmux (3931), screen (8081), nohup (5000), un programa suelto tras cerrar la sesión
 * (5001), el pm2 de bob arrancado por `pm2 startup` (4000, sin entorno legible) y nginx (80).
 */
export const PORTS_PM2 = [
  "@@tool",
  "ss",
  "@@listen",
  "Netid State  Recv-Q Send-Q Local Address:Port  Peer Address:Port Process",
  'tcp   LISTEN 0      511          0.0.0.0:3917       0.0.0.0:*    users:(("node /home/ana/",pid=100197,fd=23))',
  'tcp   LISTEN 0      511          0.0.0.0:3918       0.0.0.0:*    users:(("PM2 v5.4.3: God",pid=93938,fd=23))',
  'tcp   LISTEN 0      511          0.0.0.0:3931       0.0.0.0:*    users:(("MainThread",pid=100207,fd=21))',
  'tcp   LISTEN 0      511          0.0.0.0:8081       0.0.0.0:*    users:(("node",pid=2201,fd=19))',
  'tcp   LISTEN 0      5            0.0.0.0:5000       0.0.0.0:*    users:(("python3",pid=3300,fd=3))',
  'tcp   LISTEN 0      511          0.0.0.0:5001       0.0.0.0:*    users:(("node",pid=3400,fd=20))',
  'tcp   LISTEN 0      511          0.0.0.0:4000       0.0.0.0:*    users:(("node /home/bob/",pid=4100,fd=20))',
  'tcp   LISTEN 0      511          0.0.0.0:80         0.0.0.0:*    users:(("nginx",pid=800,fd=6),("nginx",pid=801,fd=6))',
  "@@procs",
  "800|root|nginx.service|system|1|systemd|0|||",
  "801|www-data|nginx.service|system|800|nginx|0|||",
  "2201|ana|session-4.scope|system|2200|screen|0|||2200 SCREEN -dmS bot node bot.js ",
  "3300|ana|session-4.scope|system|1|systemd|1|||",
  "3400|ana|session-4.scope|system|1|systemd|0|||",
  "4100|bob|pm2-bob.service|system|4090|PM2 v5.4.3: God|0|||4090 PM2 v5.4.3: God Daemon (/home/bob/.pm2)                                        ",
  "93938|ana|session-4.scope|system|1|systemd|0|||93938 PM2 v5.4.3: God Daemon (/home/ana/.pm2)                                        ",
  "100197|ana|session-4.scope|system|93938|PM2 v5.4.3: God|0|3|api-web|93938 PM2 v5.4.3: God Daemon (/home/ana/.pm2)                                        ",
  "100207|ana|tmux-spawn-53556e3d-e089-44c5-94c4-f918c291381f.scope|user|100205|tmux: server|0|||100205 tmux new -d -s labsess PORT=3931 node app/server.js ",
  "@@ctr",
  "@@end",
].join("\n");

/** `PM2_DISCOVER_SCRIPT` con sudo (la línea del propio grep sale y se descarta). */
export const DISCOVER = [
  "@@me",
  "ana",
  "@@daemons",
  "93938|ana|PM2 v5.4.3: God Daemon (/home/ana/.pm2)                                        ",
  "4090|bob|PM2 v5.4.3: God Daemon (/srv/bob-pm2)                                        ",
  "5120|root|grep -l God Daemon /proc/1/cmdline /proc/2/cmdline ",
  "@@users",
  "root|0|/root|0",
  "ana|1000|/home/ana|1",
  "bob|1001|/home/bob|0",
  "carol|1002|/home/carol|1",
  "dave|1003|/home/dave|0",
  "@@end",
].join("\n");

/** `pm2UserScript` de ana: pm2 de nvm en marcha, sin `pm2 startup`, con una app caída. */
export const USER_ANA = [
  "@@info",
  "running=1",
  "daemon=93938",
  "pm2=/home/ana/.nvm/versions/node/v24.18.0/bin/pm2",
  "node=/home/ana/.nvm/versions/node/v24.18.0/bin/node",
  "startup=not-found",
  "dump=1",
  "@@apps",
  '{"id":1,"name":"worker","pid":93972,"status":"online","restarts":0,"unstable":0,"uptime":1795794989845,"cpu":0.2,"mem":74473472,"cwd":"/home/ana/apps/web","mode":"cluster_mode","script":"/home/ana/apps/web/app/server.js","ns":"default","port":"3918"}',
  '{"id":2,"name":"worker","pid":93979,"status":"online","restarts":0,"unstable":0,"uptime":1795794989880,"cpu":0.1,"mem":74387456,"cwd":"/home/ana/apps/web","mode":"cluster_mode","script":"/home/ana/apps/web/app/server.js","ns":"default","port":"3918"}',
  '{"id":3,"name":"api-web","pid":100197,"status":"online","restarts":0,"unstable":0,"uptime":1795795514825,"cpu":0.2,"mem":70410240,"cwd":"/home/ana/apps/web","mode":"fork_mode","script":"/home/ana/apps/web/app/server.js","ns":"default","port":"3917"}',
  '{"id":4,"name":"cron-job","pid":0,"status":"errored","restarts":15,"unstable":10,"uptime":1795795514900,"cpu":0,"mem":0,"cwd":"/home/ana/apps/cron","mode":"fork_mode","script":"/home/ana/apps/cron/index.js","ns":"default","port":null}',
  "@@ss",
  "State  Recv-Q Send-Q Local Address:Port  Peer Address:PortProcess",
  'LISTEN 0      511        127.0.0.1:3917       0.0.0.0:*    users:(("node /home/ana/",pid=100197,fd=23))',
  'LISTEN 0      511        127.0.0.1:3918       0.0.0.0:*    users:(("PM2 v5.4.3: God",pid=93938,fd=23))',
  "@@end",
].join("\n");

/** El de carol: pm2 parado (el servidor se reinició sin `pm2 startup`), con su lista guardada. */
export const USER_CAROL = [
  "@@info",
  "running=",
  "daemon=",
  "pm2=/usr/local/bin/pm2",
  "node=/usr/bin/node",
  "startup=disabled",
  "dump=1",
  "@@saved",
  '{"id":null,"name":"tienda","pid":null,"status":"online","restarts":0,"unstable":0,"uptime":1795700000000,"cpu":null,"mem":null,"cwd":"/home/carol/tienda","mode":"fork_mode","script":"/home/carol/tienda/server.js","ns":"default","port":"8080"}',
  "@@ss",
  "@@end",
].join("\n");
