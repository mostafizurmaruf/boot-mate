// One terminal per server. It lives outside the page's view, so it keeps running while another tab is open.
const terminals = new Map(); // server id -> { el, ws, fit, focus, close }

function openTerminal(server) {
  const el = h('div.shell');
  const term = new Terminal({
    cursorBlink: true, fontSize: 14, fontFamily: 'ui-monospace, monospace', scrollback: 5000,
    theme: { background: '#121917', foreground: '#e9f1ee', cursor: '#3cc4a7', selectionBackground: '#3b5a52' },
  });
  const fitter = new FitAddon.FitAddon();
  term.loadAddon(fitter);
  // Ctrl+C must stay "stop", so copy and paste use Shift as in other Linux terminals.
  term.attachCustomKeyEventHandler((e) => {
    if (!e.ctrlKey || !e.shiftKey || e.altKey) return true;
    if (e.code === 'KeyV') return false; // the browser pastes
    if (e.code !== 'KeyC') return true;
    e.preventDefault();
    if (e.type === 'keydown' && term.hasSelection()) navigator.clipboard.writeText(term.getSelection()).catch(() => toast('Could not copy'));
    return false;
  });

  const t = { el, ended: false };
  const send = (data) => { if (t.ws?.readyState === WebSocket.OPEN) t.ws.send(data); };
  const typed = new TextEncoder();
  term.onData((d) => send(typed.encode(d)));
  term.onBinary((d) => send(Uint8Array.from(d, (c) => c.charCodeAt(0))));
  term.onResize(({ cols, rows }) => send(JSON.stringify({ cols, rows })));

  t.fit = () => { if (el.isConnected && el.clientWidth) fitter.fit(); };
  t.focus = () => term.focus();
  t.close = () => {
    terminals.delete(server.id);
    sizes.disconnect();
    t.ws?.close();
    term.dispose();
  };
  const sizes = new ResizeObserver(t.fit);
  // Called once the element is on the page, because the size in letters is known only then.
  t.start = () => {
    term.open(el);
    t.fit();
    sizes.observe(el);
    const ws = t.ws = new WebSocket(`ws://${location.host}/api/servers/${server.id}/terminal?cols=${term.cols}&rows=${term.rows}`);
    ws.binaryType = 'arraybuffer';
    ws.onopen = () => send(JSON.stringify({ cols: term.cols, rows: term.rows }));
    let problem = '';
    ws.onmessage = ({ data }) => {
      if (typeof data === 'string') {
        problem = JSON.parse(data).error;
        noteError(problem);
      } else term.write(new Uint8Array(data), () => send(JSON.stringify({ ack: data.byteLength })));
    };
    ws.onclose = () => {
      t.ended = true;
      if (!terminals.has(server.id)) return;
      term.options.cursorBlink = false;
      term.write(`\r\n\x1b[33m${problem || 'The session has ended.'} Click "New session" to start again.\x1b[0m\r\n`);
    };
  };
  terminals.set(server.id, t);
  return t;
}

function terminalView(view, server) {
  const box = h('div');
  const show = () => {
    const old = terminals.get(server.id);
    const t = old || openTerminal(server);
    box.replaceChildren(t.el);
    if (old) t.fit();
    else t.start();
    t.focus();
  };
  const restart = () => {
    terminals.get(server.id)?.close();
    show();
  };
  const fresh = () => (terminals.get(server.id)?.ended ? restart() : ask({
    title: 'Start a new session?', text: 'The current session closes, and anything still running in it stops.', submit: 'New session', danger: true, onSubmit: async () => { setTimeout(restart); },
  }));
  view.replaceChildren(h('div.card', {},
    h('div.row.spread', {}, h('p.muted', {}, 'Commands run at once, without a preview. Copy with Ctrl+Shift+C and paste with Ctrl+Shift+V.'),
      h('button', { onclick: fresh }, withIcon('rotate-cw', 'New session'))), box));
  show();
}
