// Resource usage, read from /proc over SSH. Nothing is installed on the server.
const { run, AppError } = require('./ssh');

// Runs every few seconds, so it uses only bash builtins: no extra process is started on the server.
const FAST = `export LC_ALL=C
echo '#stat'; read -r l < /proc/stat; echo "$l"
echo '#mem'; while read -r k v u; do case $k in MemTotal:|MemAvailable:|SwapTotal:|SwapFree:) echo "$k $v";; esac; done < /proc/meminfo
echo '#load'; read -r l < /proc/loadavg; echo "$l"
echo '#up'; read -r l < /proc/uptime; echo "$l"
echo '#net'; while read -r l; do case $l in *:*) echo "$l";; esac; done < /proc/net/dev`;

// Things that change slowly or cost more to read.
const SLOW_EVERY = 20000;
const SLOW = `
echo '#cores'; nproc
echo '#disk'; df -PB1 / | tail -1
echo '#os'; (. /etc/os-release; echo "$PRETTY_NAME"); hostname
echo '#ps'; ps -eo pid=,user:20=,rss=,comm= --sort=-rss | head -8`;

const VIRTUAL_NIC = /^(lo|docker|veth|br-|virbr|tun|tap|wg|cni|flannel|cali)/;
const state = new Map(); // server id -> { prev, history, slow, slowAt }
const HISTORY = 200;

function sections(text) {
  const s = {};
  let key;
  for (const line of text.split('\n')) {
    if (line.startsWith('#')) s[(key = line.slice(1))] = [];
    else if (key && line.trim()) s[key].push(line.trim());
  }
  return s;
}

function parse(s) {
  const cpu = s.stat[0].split(/\s+/).slice(1, 9).map(Number); // user nice system idle iowait irq softirq steal
  const mem = Object.fromEntries(s.mem.map((l) => [l.split(':')[0], parseInt(l.split(':')[1], 10) * 1024]));
  const disk = s.disk[0].split(/\s+/);
  let rx = 0;
  let tx = 0;
  for (const line of s.net) {
    const [name, rest] = line.split(':');
    if (VIRTUAL_NIC.test(name)) continue;
    const f = rest.trim().split(/\s+/).map(Number);
    rx += f[0];
    tx += f[8];
  }
  return {
    cpuTotal: cpu.reduce((a, b) => a + b, 0),
    cpuIdle: cpu[3] + cpu[4],
    uptime: parseFloat(s.up[0]),
    rx, tx,
    info: {
      os: s.os[0],
      hostname: s.os[1],
      cores: Number(s.cores[0]),
      load: s.load[0].split(' ').slice(0, 3).map(Number),
      uptime: parseFloat(s.up[0]),
      mem: { total: mem.MemTotal, used: mem.MemTotal - mem.MemAvailable },
      swap: { total: mem.SwapTotal, used: mem.SwapTotal - mem.SwapFree },
      // Same formula as df: space reserved for root counts as unavailable.
      disk: { total: Number(disk[1]), used: Number(disk[2]), percent: parseInt(disk[4], 10) },
      processes: (s.ps || []).map((l) => {
        const [, pid, user, rss, name] = l.match(/^(\d+)\s+(\S+)\s+(\d+)\s+(.*)$/) || [];
        return { pid, user, mem: rss * 1024, name };
      }),
    },
  };
}

async function read(id, st) {
  const slow = !st.slow || Date.now() - st.slowAt > SLOW_EVERY;
  const r = await run(id, slow ? FAST + SLOW : FAST, { timeout: 15000, low: true });
  try {
    const s = sections(r.out);
    if (slow) {
      st.slow = { cores: s.cores, disk: s.disk, os: s.os, ps: s.ps };
      st.slowAt = Date.now();
    }
    return parse({ ...s, ...st.slow });
  } catch {
    throw new AppError(502, 'Could not read usage from this server. Is it Linux?');
  }
}

async function sample(id) {
  let st = state.get(id);
  if (!st) state.set(id, (st = { history: [] }));
  // Rates need two readings, so the first request takes a short pause between them.
  if (!st.prev) {
    st.prev = await read(id, st);
    await new Promise((r) => setTimeout(r, 700));
  }
  const now = await read(id, st);
  let secs = now.uptime - st.prev.uptime;
  if (secs < 0) { // rebooted
    st.prev = null;
    return sample(id);
  }
  // Two browser tabs polling at once: reuse the last point instead of a tiny interval.
  if (secs >= 0.5 || !st.history.length) {
    secs = Math.max(secs, 0.01);
    const total = now.cpuTotal - st.prev.cpuTotal;
    const idle = now.cpuIdle - st.prev.cpuIdle;
    st.history.push({
      t: Date.now(),
      cpu: total > 0 ? Math.min(100, Math.max(0, 100 * (1 - idle / total))) : 0,
      mem: (100 * now.info.mem.used) / now.info.mem.total,
      rx: Math.max(0, now.rx - st.prev.rx) / secs,
      tx: Math.max(0, now.tx - st.prev.tx) / secs,
    });
    if (st.history.length > HISTORY) st.history.shift();
    st.prev = now;
  }
  return { ...now.info, history: st.history };
}

const pending = new Map();
function stats(id) {
  if (!pending.has(id)) pending.set(id, sample(id).finally(() => pending.delete(id)));
  return pending.get(id);
}

module.exports = { stats, forget: (id) => state.delete(id) };
