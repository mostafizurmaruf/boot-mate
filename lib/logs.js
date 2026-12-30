// Recent error logs, read from the server each time. Nothing is stored here.
const crypto = require('crypto');
const { run, AppError } = require('./ssh');

const LINES = 200;
const SOURCES = {
  nginx: `tail -qn ${LINES} /var/log/nginx/error.log`,
  php: `f=$(ls -t /var/log/php*-fpm.log | head -1); [ -n "$f" ] && tail -n ${LINES} "$f"`,
  mysql: `if [ -s /var/log/mysql/error.log ]; then tail -n ${LINES} /var/log/mysql/error.log; else journalctl -q -u mysql -u mariadb -n ${LINES} --no-pager -o short-iso; fi`,
  system: `journalctl -q -p err --since '7 days ago' -n ${LINES} --no-pager -o short-iso`,
};

// Clearing empties the file in place, so the service keeps writing to it with the same owner and mode.
// Older rotated copies (error.log.1, ...) are left alone.
const CLEAR = {
  nginx: ': > /var/log/nginx/error.log',
  php: 'for f in /var/log/php*-fpm.log; do [ ! -e "$f" ] || : > "$f" || exit 1; done',
  // MariaDB may log to the system journal only, and the journal cannot drop one service's lines.
  mysql: 'if [ -s /var/log/mysql/error.log ]; then : > /var/log/mysql/error.log; else echo journal; fi',
  system: 'journalctl -q --rotate && journalctl -q --vacuum-time=1s',
};

async function clear(id, source) {
  if (!Object.hasOwn(CLEAR, source)) throw new AppError(400, 'Unknown log');
  const r = await run(id, CLEAR[source], { root: true, timeout: 60000 });
  if (r.code !== 0) throw new AppError(422, r.err.trim() || 'Could not clear this log');
  return { cleared: r.out.trim() !== 'journal' };
}

async function read(id, only) {
  if (only && !Object.hasOwn(SOURCES, only)) throw new AppError(400, 'Unknown log');
  // Log text can contain anything, so the separators use a value nobody can guess.
  const mark = `==${crypto.randomUUID()}==`;
  const script = `export LC_ALL=C.UTF-8\n${Object.entries(SOURCES).filter(([name]) => !only || name === only).map(([name, cmd]) => `echo '${mark}${name}'; { ${cmd}; } 2>/dev/null | cut -c1-3000`).join('\n')}\ntrue`;
  const r = await run(id, script, { root: true, timeout: 20000, low: true });
  if (r.code !== 0) throw new AppError(502, r.err.trim() || 'Could not read the logs');
  const logs = {};
  let name;
  for (const line of r.out.split('\n')) {
    if (line.startsWith(mark)) logs[(name = line.slice(mark.length))] = [];
    else if (name && line.trim()) logs[name].push(line);
  }
  return logs;
}

module.exports = { read, clear };
