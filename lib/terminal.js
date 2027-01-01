// An interactive shell in the browser: one WebSocket per shell, carried over the server's SSH connection.
// Binary messages are what is typed or printed. Text messages are JSON: { cols, rows } and { ack } from
// the page, { error } from here.
const { WebSocketServer, WebSocket } = require('ws');
const { connect } = require('./ssh');

const MAX_UNREAD = 512 * 1024; // pause the shell when the page is this far behind, so Ctrl+C still works during a flood

const size = (n, fallback) => (Number.isInteger(n) && n > 0 && n <= 1000 ? n : fallback);

async function openShell(ws, id, cols, rows) {
  ws.on('error', () => {}); // 'close' follows
  const fail = (e) => {
    if (ws.readyState !== WebSocket.OPEN) return;
    ws.send(JSON.stringify({ error: e.message }));
    ws.close();
  };
  let client;
  try { ({ client } = await connect(id)); } catch (e) { return fail(e); }
  if (ws.readyState !== WebSocket.OPEN) return;
  client.shell({ term: 'xterm-256color', cols: size(cols, 80), rows: size(rows, 24) }, (err, stream) => {
    if (err) return fail(err);
    if (ws.readyState !== WebSocket.OPEN) return stream.close();
    let unread = 0;
    stream.on('data', (d) => {
      unread += d.length;
      if (unread > MAX_UNREAD) stream.pause();
      if (ws.readyState === WebSocket.OPEN) ws.send(d);
    });
    stream.on('error', () => {});
    stream.on('close', () => ws.close());
    ws.on('message', (data, binary) => {
      if (binary) return stream.write(data);
      let m;
      try { m = JSON.parse(data); } catch { return; }
      if (m?.ack > 0) {
        unread = Math.max(0, unread - m.ack);
        if (unread < MAX_UNREAD / 2) stream.resume();
      } else if (size(m?.cols) && size(m?.rows)) stream.setWindow(m.rows, m.cols, 0, 0);
    });
    ws.on('close', () => { stream.resume(); stream.close(); });
  });
}

// WebSockets skip the checks in server.js and browsers let any website open one, so the page's own
// address is required here. Without this, another website could type into a root shell.
function attach(server, port) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 * 1024 });
  server.on('upgrade', (req, socket, head) => {
    socket.on('error', () => {});
    const host = `localhost:${port}`;
    const [pathname, query] = req.url.split('?');
    const params = new URLSearchParams(query);
    const id = pathname.match(/^\/api\/servers\/([0-9a-f-]{36})\/terminal$/)?.[1];
    if (req.headers.host !== host || req.headers.origin !== `http://${host}` || !id) {
      return socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
    }
    wss.handleUpgrade(req, socket, head, (ws) => openShell(ws, id, Number(params.get('cols')), Number(params.get('rows'))));
  });
}

module.exports = { attach };
