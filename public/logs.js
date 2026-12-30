const LOG_SOURCES = [
  { key: 'nginx', label: 'Nginx', ico: 'globe', about: 'Website errors, including PHP errors from your sites' },
  { key: 'php', label: 'PHP', ico: 'file-code', about: 'Messages from the PHP service itself' },
  { key: 'mysql', label: 'MySQL', ico: 'database', about: 'Messages from the database server' },
  { key: 'system', label: 'System', ico: 'server', about: 'Errors from every other service on the server' },
  { key: 'app', label: 'This app', ico: 'layout-dashboard', about: 'Errors this app has shown since you opened the page' },
];
const hiddenUpTo = {}; // server id -> last MySQL line hidden, when its log cannot be cleared on the server
let logSource = 'nginx';

function logLevel(line) {
  if (/\[(error|crit|alert|emerg)\]|\b(fatal|error|failed|failure)\b/i.test(line)) return 'bad';
  if (/\[?warn(ing)?\b/i.test(line)) return 'warn';
  return '';
}

function logsView(view, server, alive) {
  let logs = {};
  let shown = null;
  const chips = h('div.chips', { role: 'group', 'aria-label': 'Log source' });
  const about = h('span.muted');
  const problem = h('p.error', { hidden: true });
  const out = h('div.log', { tabIndex: 0, role: 'log', 'aria-label': 'Log lines' });
  const clear = h('button', { onclick: clearShown }, withIcon('eraser', 'Clear'));
  const refresh = h('button', { onclick: (e) => busy(e.currentTarget, () => load()) }, withIcon('refresh-cw', 'Refresh'));
  view.replaceChildren(h('div.card', {},
    h('div.row.spread', {}, chips, h('div.row', {}, refresh, clear)),
    h('p', { style: 'margin:12px 0 8px' }, about), problem, out));

  function fresh(key) {
    if (key === 'app') return appErrors;
    const lines = logs[key] || [];
    const last = key === 'mysql' && hiddenUpTo[server.id];
    return last ? lines.slice(lines.lastIndexOf(last) + 1) : lines;
  }
  function clearShown() {
    const { key, label } = LOG_SOURCES.find((s) => s.key === logSource);
    if (key === 'app') {
      appErrors.length = 0;
      render();
      return;
    }
    ask({
      title: `Clear the ${label} log?`, submit: 'Clear log', danger: true,
      text: key === 'system'
        ? 'This erases the whole system journal on the server, including login history and messages from every service. This cannot be undone.'
        : 'This erases the log on the server, not just on this screen. This cannot be undone.',
      onSubmit: async () => {
        const last = fresh(key).at(-1);
        const r = await api('POST', `/servers/${server.id}/logs/clear`, { source: key });
        if (!r.cleared) {
          hiddenUpTo[server.id] = last;
          toast('This server keeps MySQL messages in the system journal, so they are only hidden here. Clear the System log to erase them.', 9000);
        }
        await load();
      },
    });
  }

  function render() {
    chips.replaceChildren(...LOG_SOURCES.map((s) => {
      const n = fresh(s.key).length;
      return h('button', { 'aria-pressed': String(s.key === logSource), onclick: () => { logSource = s.key; render(); } }, withIcon(s.ico, s.label), n > 0 && h('span.count', {}, n));
    }));
    about.textContent = LOG_SOURCES.find((s) => s.key === logSource).about;
    const lines = fresh(logSource);
    clear.disabled = !lines.length;
    // Redraw only when something changed, so selected text stays selected.
    const now = logSource + '\n' + lines.join('\n');
    if (now === shown) return;
    const atEnd = !shown?.startsWith(logSource + '\n') || out.scrollTop + out.clientHeight >= out.scrollHeight - 20;
    shown = now;
    out.replaceChildren(...(lines.length
      ? lines.map((l) => { const c = logLevel(l); return h(c ? `div.${c}` : 'div', {}, l); })
      : [h('p.muted', {}, 'No messages. New ones appear here by themselves.')]));
    if (atEnd) out.scrollTop = out.scrollHeight;
  }

  // Everything once for the counts, then only the log being looked at.
  async function load(only) {
    const r = await api('GET', `/servers/${server.id}/logs${only ? `?source=${only}` : ''}`);
    logs = { ...logs, ...r };
    if (!alive()) return;
    problem.hidden = true;
    render();
  }
  render();
  const retry = retryDelay(5000);
  let first = true;
  (async function poll() {
    if (!alive()) return;
    let delay = 5000;
    if (!document.hidden && (first || logSource !== 'app')) {
      try {
        await load(first ? undefined : logSource);
        first = false;
        delay = retry.ok();
      } catch (e) {
        if (!alive()) return;
        problem.textContent = `${e.message}. Trying again in ${(delay = retry.failed()) / 1000} seconds.`;
        problem.hidden = false;
        render();
      }
    } else render();
    setTimeout(poll, delay);
  })();
}
