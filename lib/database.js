// MySQL / MariaDB databases, and private access to phpMyAdmin.
const net = require('net');
const { promisify } = require('util');
const { connect, run, pipeOut, quote, AppError } = require('./ssh');
const panels = require('./panels');

const PMA_PORT = 8306; // on the server, reachable from the server itself only
const SYSTEM = ['mysql', 'sys', 'information_schema', 'performance_schema', 'phpmyadmin'];

const STATUS = `export LC_ALL=C
command -v apt-get >/dev/null && echo "apt=1"
bin=$(command -v mariadbd || command -v mysqld)
if [ -n "$bin" ]; then
  v=$("$bin" --version 2>/dev/null)
  case "$v" in *MariaDB*) echo "engine=MariaDB"; svc=mariadb;; *) echo "engine=MySQL"; svc=mysql;; esac
  echo "version=$(echo "$v" | grep -oE '[0-9]+\\.[0-9]+\\.[0-9]+' | head -1)"
  echo "service=$svc"; echo "state=$(systemctl is-active $svc 2>/dev/null | head -1)"
fi
[ -f /usr/share/phpmyadmin/index.php ] && [ -f /etc/nginx/conf.d/panel-phpmyadmin.conf ] && echo "pma=1"
${panels.DETECT}true`;

// A root password the user saved for BootMate alone. The mysql client reads $HOME/.my.cnf, so pointing HOME
// here uses it without touching /root/.my.cnf, which other panels and backup scripts may rely on.
const LOGIN = '[ -f /root/.bootmate/.my.cnf ] && export HOME=/root/.bootmate';
const MYSQL = `${LOGIN}
mysql --batch --skip-column-names --default-character-set=utf8mb4`;

// SQL goes in through stdin, so passwords never show up in the server's process list.
async function sql(id, text) {
  const r = await run(id, MYSQL, { root: true, timeout: 60000, input: text });
  if (r.code === 0) return r.out.split('\n').filter(Boolean).map((l) => l.split('\t'));
  if (/ERROR 1045|ERROR 1698/.test(r.err)) throw new AppError(422, 'MySQL did not let the root user in. Its root password was probably set by another panel. The Database page shows how to fix this.', 'MYSQL_LOGIN');
  throw new AppError(422, r.err.trim() || 'MySQL command failed');
}

async function status(id) {
  const r = await run(id, STATUS, { root: true, timeout: 30000, low: true });
  if (r.code !== 0) throw new AppError(502, r.err.trim() || 'Could not read database status');
  const s = Object.fromEntries(r.out.split('\n').filter((l) => l.includes('=')).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
  s.panel = s.panel && panels.parse(id, s.panel);
  s.databases = [];
  if (s.state !== 'active') return s;
  try {
    const sizes = await sql(id, `SELECT s.schema_name, COALESCE(SUM(t.data_length + t.index_length), 0), COUNT(t.table_name)
      FROM information_schema.schemata s LEFT JOIN information_schema.tables t ON t.table_schema = s.schema_name
      GROUP BY s.schema_name ORDER BY s.schema_name;`);
    const users = await sql(id, "SELECT REPLACE(Db, '\\\\_', '_'), User FROM mysql.db WHERE Host = 'localhost';");
    s.databases = sizes.filter(([name]) => !SYSTEM.includes(name.toLowerCase())).map(([name, size, tables]) => ({
      name, size: Number(size), tables: Number(tables), users: users.filter(([db]) => db === name).map(([, u]) => u),
    }));
  } catch (e) {
    if (e.code !== 'MYSQL_LOGIN') throw e;
    s.denied = e.message; // the page shows how to fix it
  }
  return s;
}

function checkName(value, what) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_]{1,32}$/.test(value)) throw new AppError(400, `${what}: use letters, numbers and _ only (32 at most)`);
  if (SYSTEM.includes(value.toLowerCase()) || value.toLowerCase() === 'root') throw new AppError(400, `${what}: "${value}" is reserved`);
  return value;
}
const literal = (s) => `'${s.replace(/\\/g, '\\\\').replace(/'/g, "''")}'`;
const grantName = (db) => db.replace(/_/g, '\\_'); // a bare _ in GRANT matches any character

// The plans only read. They check the request and return the SQL that carries it out.
async function createPlan(id, { name, user, password, admin }) {
  checkName(name, 'Database name');
  checkName(user, 'User name');
  if (typeof password !== 'string' || password.length < 8 || /[\0-\x1f\x7f]/.test(password)) throw new AppError(400, 'The password needs at least 8 characters');
  const [[dbs, users]] = await sql(id, `SELECT (SELECT COUNT(*) FROM information_schema.schemata WHERE schema_name = '${name}'), (SELECT COUNT(*) FROM mysql.user WHERE User = '${user}');`);
  if (dbs !== '0') throw new AppError(409, `The database "${name}" already exists`);
  if (users !== '0') throw new AppError(409, `The user "${user}" already exists. Choose another user name.`);
  return {
    database: `CREATE DATABASE \`${name}\` CHARACTER SET utf8mb4;`,
    user: (secret) => `CREATE USER '${user}'@'localhost' IDENTIFIED BY ${secret};`,
    grants: [`GRANT ALL PRIVILEGES ON \`${grantName(name)}\`.* TO '${user}'@'localhost';`,
      ...(admin ? [`GRANT ALL PRIVILEGES ON *.* TO '${user}'@'localhost' WITH GRANT OPTION;`] : [])].join('\n'),
  };
}

async function create(id, input) {
  const plan = await createPlan(id, input);
  await sql(id, plan.database);
  try {
    await sql(id, plan.user(literal(input.password)));
  } catch (e) {
    await sql(id, `DROP DATABASE \`${input.name}\`;`); // created a moment ago, still empty
    throw e;
  }
  await sql(id, plan.grants);
}

async function removePlan(id, name) {
  const { databases, denied } = await status(id);
  if (denied) throw new AppError(422, denied, 'MYSQL_LOGIN');
  const db = databases.find((d) => d.name === name);
  if (!db || !/^[^`\\\0]+$/.test(name)) throw new AppError(404, 'Database not found');
  const plan = { db, drop: `DROP DATABASE \`${name}\`;`, users: [] };
  // Also drop users that had this database and nothing else, so the name can be used again.
  for (const user of new Set(db.users)) {
    if (!/^[A-Za-z0-9_]{1,32}$/.test(user) || user.toLowerCase() === 'root') continue;
    const [[others, global]] = await sql(id, `SELECT (SELECT COUNT(*) FROM mysql.db WHERE User = '${user}' AND REPLACE(Db, '\\\\_', '_') <> ${literal(name)}), (SELECT COUNT(*) FROM mysql.user WHERE User = '${user}' AND Select_priv = 'Y');`);
    const dropped = others === '0' && global === '0';
    plan.users.push({ user, dropped, sql: dropped
      ? `DROP USER '${user}'@'localhost';`
      : `REVOKE ALL PRIVILEGES ON \`${grantName(name)}\`.* FROM '${user}'@'localhost';` });
  }
  return plan;
}

async function remove(id, name) {
  const plan = await removePlan(id, name);
  await sql(id, plan.drop);
  for (const u of plan.users) await sql(id, u.sql).catch(() => {});
}

// Checked before the download starts, because the browser cannot show an error from a download itself.
async function checkDump(id, name) {
  if (typeof name !== 'string' || !name || /[\0-\x1f]/.test(name) || SYSTEM.includes(name.toLowerCase())) throw new AppError(404, 'Database not found');
  const [[found]] = await sql(id, `SELECT COUNT(*) FROM information_schema.schemata WHERE schema_name = ${literal(name)};`);
  if (found === '0') throw new AppError(404, 'Database not found');
  const r = await run(id, FIND_DUMP, { root: true, timeout: 15000 });
  if (r.code !== 0) throw new AppError(422, 'mysqldump is not installed on this server. It comes with the MySQL or MariaDB client package.');
}

const FIND_DUMP = 'PATH=$PATH:/www/server/mysql/bin; dump=$(command -v mariadb-dump || command -v mysqldump) || exit 1';

// Streams the database as .sql.gz. Nothing is written on the server, and --single-transaction reads
// InnoDB tables without locking them, so a live website keeps working.
async function dump(id, name, res) {
  await checkDump(id, name);
  const day = new Date();
  const date = [day.getFullYear(), day.getMonth() + 1, day.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
  res.attachment(`${name.replace(/[/\\]/g, '_')}-${date}.sql.gz`);
  res.type('application/gzip');
  await pipeOut(id, `${LOGIN}
${FIND_DUMP}
set -o pipefail
gtid=; "$dump" --help 2>/dev/null | grep -q -- --set-gtid-purged && gtid=--set-gtid-purged=OFF
"$dump" --single-transaction --quick --routines --events --triggers --hex-blob --default-character-set=utf8mb4 $gtid -- ${quote(name)} | gzip`, res);
}

const previews = {
  async database(id, input) {
    const plan = await createPlan(id, input);
    return {
      notes: [`The empty database ${input.name} is created.`, `The user ${input.user} is created and can log in from the server itself only.`,
        input.admin ? `${input.user} gets full access to every database on this server.` : `${input.user} gets full access to ${input.name} and nothing else.`],
      problems: [], packages: [],
      commands: [plan.database, plan.user("'********'"), plan.grants].join('\n'),
    };
  },
  async 'database-delete'(id, { name }) {
    const { db, drop, users } = await removePlan(id, name);
    return {
      notes: [`${name} is deleted with ${db.tables} ${db.tables === 1 ? 'table' : 'tables'} and all their data. This cannot be undone.`,
        ...users.map((u) => (u.dropped ? `The user ${u.user} is deleted, because it has access to nothing else.` : `The user ${u.user} is kept, but loses its access to ${name}.`))],
      problems: [], packages: [],
      commands: [drop, ...users.map((u) => u.sql)].join('\n'),
    };
  },
};

// phpMyAdmin opens on a local port that is carried to the server inside the SSH connection.
const tunnels = new Map(); // server id -> net.Server

async function forward(id) {
  const { client } = await connect(id);
  return promisify(client.forwardOut).call(client, '127.0.0.1', 0, '127.0.0.1', PMA_PORT);
}

async function openPma(id) {
  try {
    (await forward(id)).destroy();
  } catch (e) {
    if (e instanceof AppError) throw e;
    throw new AppError(502, 'Could not reach phpMyAdmin on the server. Check that Nginx is running, and that AllowTcpForwarding is not turned off in /etc/ssh/sshd_config.');
  }
  if (!tunnels.has(id)) {
    const server = net.createServer(async (socket) => {
      socket.on('error', () => {});
      try {
        const remote = await forward(id);
        remote.on('error', () => socket.destroy());
        remote.on('close', () => socket.destroy());
        socket.on('close', () => remote.destroy());
        if (socket.destroyed) return remote.destroy();
        socket.pipe(remote).pipe(socket);
      } catch { socket.destroy(); }
    });
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    if (tunnels.has(id)) server.close();
    else tunnels.set(id, server);
  }
  return { url: `http://localhost:${tunnels.get(id).address().port}/` };
}

function closePma(id) {
  tunnels.get(id)?.close();
  tunnels.delete(id);
}

module.exports = { previews, status, create, remove, checkDump, dump, openPma, closePma, PMA_PORT };
