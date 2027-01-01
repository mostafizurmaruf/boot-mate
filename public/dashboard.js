function gauge(label, ico) {
  const R = 42;
  const C = 2 * Math.PI * R;
  const value = svg('circle', { class: 'value', cx: 50, cy: 50, r: R, 'stroke-dasharray': C, 'stroke-dashoffset': C });
  const text = svg('text', { x: 50, y: 57 });
  const note = h('div.muted', {}, '');
  const el = h('div.card.gauge', {},
    svg('svg', { class: 'ring', viewBox: '0 0 100 100', 'aria-hidden': 'true' }, svg('circle', { class: 'track', cx: 50, cy: 50, r: R }), value, text),
    h('div', {}, h('h3', {}, withIcon(ico, label)), note));
  return {
    el,
    set(percent, detail) {
      const p = Math.min(100, Math.max(0, percent));
      value.style.strokeDashoffset = C * (1 - p / 100);
      value.style.stroke = p >= 90 ? 'var(--bad)' : p >= 75 ? 'var(--warn)' : 'var(--s1)';
      value.style.visibility = p < 0.5 ? 'hidden' : 'visible';
      text.textContent = `${Math.round(percent)}%`;
      note.textContent = (p >= 90 ? 'Very high. ' : p >= 75 ? 'High. ' : '') + detail;
    },
  };
}

function uptime(s) {
  const d = Math.floor(s / 86400);
  const hr = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  return d ? `${d} d ${hr} h` : hr ? `${hr} h ${m} min` : `${m} min`;
}

function dashboardView(view, server, alive) {
  const g = { cpu: gauge('CPU', 'cpu'), mem: gauge('RAM', 'memory-stick'), disk: gauge('Disk', 'hard-drive'), load: gauge('Load', 'gauge') };
  const pct = (v) => `${Math.round(v)}%`;
  const usage = lineChart({ title: 'CPU and RAM', ico: 'activity', max: 100, format: pct, series: [{ key: 'cpu', label: 'CPU', color: 'var(--s1)' }, { key: 'mem', label: 'RAM', color: 'var(--s2)' }] });
  const net = lineChart({ title: 'Network', ico: 'arrow-up-down', format: (v) => `${bytes(v)}/s`, series: [{ key: 'rx', label: 'In', color: 'var(--s1)' }, { key: 'tx', label: 'Out', color: 'var(--s2)' }] });
  const rows = h('tbody');
  const warning = h('p.error', { hidden: true, style: 'margin-bottom:12px' });

  const notice = h('div');
  const wait = loading('Reading CPU, RAM and disk');
  const retry = retryDelay(4000);
  const body = h('div', { hidden: true }, notice,
    h('div.gauges', { style: 'margin-bottom:16px' }, Object.values(g).map((x) => x.el)),
    h('div.charts', {}, usage.el, net.el),
    h('div.card', {}, h('h3', {}, withIcon('list', 'Using the most RAM')), h('div.scroll', {}, h('table', {},
      h('thead', {}, h('tr', {}, h('th', {}, 'Process'), h('th', {}, 'User'), h('th.num', {}, 'PID'), h('th.num', {}, 'RAM'))), rows))));
  view.replaceChildren(warning, wait, body);

  (async function poll() {
    if (!alive()) return;
    let delay = 4000;
    if (!document.hidden) {
      try {
        const s = await api('GET', `/servers/${server.id}/stats`);
        if (!alive()) return;
        warning.hidden = true;
        delay = retry.ok();
        if (body.hidden) {
          wait.remove();
          body.hidden = false;
          showSide();
          setupNotice(notice, server, alive);
        }
        setSubtitle(['server', s.hostname], ['hard-drive', s.os], ['clock', `Up ${uptime(s.uptime)}`]);
        const last = s.history.at(-1);
        g.cpu.set(last.cpu, `${s.cores} ${s.cores === 1 ? 'core' : 'cores'}`);
        g.mem.set(last.mem, `${bytes(s.mem.used)} of\u00a0${bytes(s.mem.total)}`);
        g.disk.set(s.disk.percent, `${bytes(s.disk.used)} of\u00a0${bytes(s.disk.total)}`);
        g.load.set((100 * s.load[0]) / s.cores, `${s.load[0].toFixed(2)} on ${s.cores} ${s.cores === 1 ? 'core' : 'cores'}`);
        usage.update(s.history);
        net.update(s.history);
        rows.replaceChildren(...s.processes.map((p) => h('tr', {}, h('td', {}, p.name), h('td', {}, p.user), h('td.num', {}, p.pid), h('td.num', {}, bytes(p.mem)))));
      } catch (e) {
        if (!alive()) return;
        delay = retry.failed();
        wait.remove();
        showSide();
        warning.textContent = `${e.message}. Trying again in ${delay / 1000} seconds.`;
        warning.hidden = false;
      }
    }
    setTimeout(poll, delay);
  })();
}
