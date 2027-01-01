const express = require('express');
const path = require('path');
const store = require('./lib/store');
const ssh = require('./lib/ssh');
const stats = require('./lib/stats');
const files = require('./lib/files');
const setup = require('./lib/setup');
const database = require('./lib/database');
const logs = require('./lib/logs');
const terminal = require('./lib/terminal');

const PORT = Number(process.env.PORT) || 4500;
const { AppError } = ssh;
const app = express();
app.disable('x-powered-by');

// This app holds root access to your servers, so only its own page on this computer may use it.
// The Host check stops DNS rebinding; Sec-Fetch-Site and X-Panel stop requests from other sites.
app.use((req, res, next) => {
  if (![`localhost:${PORT}`, `127.0.0.1:${PORT}`].includes(req.headers.host)) return res.status(403).send('Forbidden');
  if (req.path === '/' && req.headers.host.startsWith('127.')) return res.redirect(`http://localhost:${PORT}/`); // one address, one saved list
  if (req.path.startsWith('/api/')) {
    const site = req.headers['sec-fetch-site'];
    if ((site && site !== 'same-origin' && site !== 'none') || (req.method !== 'GET' && !req.headers['x-panel'])) {
      return res.status(403).json({ error: 'Forbidden' });
    }
    res.setHeader('Cache-Control', 'no-store');
  }
  res.setHeader('Content-Security-Policy', `default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' ws://localhost:${PORT}; frame-ancestors 'none'`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  next();
});
app.use(express.static(path.join(__dirname, 'public')));
for (const file of ['@xterm/xterm/lib/xterm.js', '@xterm/xterm/css/xterm.css', '@xterm/addon-fit/lib/addon-fit.js']) {
  app.get(`/xterm/${path.basename(file)}`, (req, res) => res.sendFile(require.resolve(file)));
}
// Uploads are streamed as they are, even when the file itself is JSON.
const json = express.json({ limit: '8mb' });
app.use((req, res, next) => (req.path.endsWith('/upload') ? next() : json(req, res, next)));

// Accepts a pasted command: ssh -i ~/.ssh/id_ed25519 -p 22 root@1.2.3.4
function parseCommand(text) {
  const words = (String(text || '').match(/"[^"]*"|'[^']*'|\S+/g) || []).map((w) => w.replace(/^(["'])(.*)\1$/, '$2'));
  if (words[0] === 'ssh') words.shift();
  const s = { user: 'root', port: 22, keyPath: '~/.ssh/id_ed25519' };
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (w === '-i') s.keyPath = words[++i];
    else if (w === '-p') s.port = Number(words[++i]);
    else if (w === '-l') s.user = words[++i];
    else if (w.startsWith('-')) throw new AppError(400, `The option ${w} is not supported. Use: ssh -i KEY -p PORT user@host`);
    else if (!s.host) {
      const at = w.lastIndexOf('@');
      if (at > 0) s.user = w.slice(0, at);
      s.host = w.slice(at + 1);
    } else throw new AppError(400, `Did not understand "${w}"`);
  }
  if (!s.host) throw new AppError(400, 'Enter a command like: ssh -i ~/.ssh/id_ed25519 root@1.2.3.4');
  return checkServer(s);
}

function checkServer({ host, port, user, keyPath }) {
  if (typeof host !== 'string' || !/^[\w.:-]+$/.test(host)) throw new AppError(400, 'The server address is not valid');
  if (![user, keyPath].every((v) => typeof v === 'string' && v)) throw new AppError(400, 'The user or the key path is missing');
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new AppError(400, 'Invalid port');
  return { host, port, user, keyPath };
}

const api = express.Router();
app.use('/api', api);

// The list of servers is kept by the browser. The panel only remembers them while it runs.
api.post('/servers', (req, res) => {
  const s = parseCommand(req.body.command);
  res.json(store.add({ name: String(req.body.name || '').trim() || s.host, ...s }));
});
// After a restart the browser hands a saved server back, with the host key it already trusts.
api.post('/servers/restore', (req, res) => {
  const { id, name, fingerprint } = req.body;
  if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/.test(id)) throw new AppError(400, 'Invalid server');
  if (!store.get(id)) store.add({ ...checkServer(req.body), id, name: String(name), ...(fingerprint && { fingerprint: String(fingerprint) }) });
  res.json({});
});

const one = express.Router({ mergeParams: true });
api.use('/servers/:id', (req, res, next) => {
  if (!store.get(req.params.id)) throw new AppError(404, 'Server not found', 'UNKNOWN');
  next();
}, one);

one.delete('/', (req, res) => {
  database.closePma(req.params.id);
  ssh.disconnect(req.params.id);
  stats.forget(req.params.id);
  store.remove(req.params.id);
  res.json({});
});
one.post('/connect', async (req, res) => {
  if (req.body.passphrase) ssh.setPassphrase(req.params.id, req.body.passphrase);
  await ssh.connect(req.params.id);
  res.json({ fingerprint: store.get(req.params.id).fingerprint });
});
one.get('/stats', async (req, res) => res.json(await stats.stats(req.params.id)));

one.get('/files', async (req, res) => res.json(await files.list(req.params.id, req.query.path)));
one.get('/file', async (req, res) => res.json(await files.read(req.params.id, req.query.path)));
one.put('/file', async (req, res) => res.json(await files.write(req.params.id, req.body.path, req.body.content, req.body.mtime)));
one.post('/create', async (req, res) => res.json((await files.create(req.params.id, req.body.path, req.body.type)) || {}));
one.post('/rename', async (req, res) => res.json((await files.rename(req.params.id, req.body.from, req.body.to)) || {}));
one.post('/delete', async (req, res) => res.json((await files.remove(req.params.id, req.body.paths)) || {}));
one.put('/upload', async (req, res) => res.json((await files.upload(req.params.id, req.query.path, req)) || {}));
one.get('/download', async (req, res) => files.download(req.params.id, req.query.path, res));

one.get('/setup', async (req, res) => res.json(await (req.query.recent ? setup.cachedStatus : setup.status)(req.params.id)));
one.get('/job', (req, res) => res.json(setup.job(req.params.id)));
one.post('/install', async (req, res) => res.json(await setup.install(req.params.id, req.body.actions)));
one.post('/service', async (req, res) => res.json((await setup.service(req.params.id, req.body.name, req.body.action)) || {}));
one.post('/sites', async (req, res) => res.json((await setup.addSite(req.params.id, req.body.domains, !!req.body.php)) || {}));
one.post('/sites/delete', async (req, res) => res.json((await setup.removeSite(req.params.id, req.body.name)) || {}));
one.post('/sites/ssl', async (req, res) => res.json(await setup.ssl(req.params.id, req.body.name, req.body.domains, req.body.email)));

// Shows what an action would do. A separate address, so a preview can never fall through to the real action.
const previews = { ...setup.previews, ...database.previews };
one.post('/preview/:what', async (req, res) => {
  if (!Object.hasOwn(previews, req.params.what)) throw new AppError(404, 'Unknown preview');
  res.json(await previews[req.params.what](req.params.id, req.body || {}));
});

one.get('/logs', async (req, res) => res.json(await logs.read(req.params.id, req.query.source)));
one.post('/logs/clear', async (req, res) => res.json(await logs.clear(req.params.id, req.body.source)));

one.get('/databases', async (req, res) => res.json(await database.status(req.params.id)));
one.post('/databases', async (req, res) => res.json((await database.create(req.params.id, req.body)) || {}));
one.post('/databases/delete', async (req, res) => res.json((await database.remove(req.params.id, req.body.name)) || {}));
one.get('/databases/dump', async (req, res) => {
  if (req.query.check) return res.json((await database.checkDump(req.params.id, req.query.name)) || {});
  await database.dump(req.params.id, req.query.name, res);
});
one.post('/phpmyadmin', async (req, res) => res.json(await database.openPma(req.params.id)));

api.use((req, res) => res.status(404).json({ error: 'Not found' }));
app.use((err, req, res, next) => {
  if (res.headersSent) return res.destroy();
  if (!err.status) console.error(err);
  res.status(err.status || 500).json({ error: err.message, code: err.code });
});

const server = app.listen(PORT, '127.0.0.1', (err) => {
  if (err) {
    console.error(err.code === 'EADDRINUSE' ? `Port ${PORT} is in use. Try: PORT=4600 npm start` : err.message);
    process.exit(1);
  }
  console.log(`Open http://localhost:${PORT}`);
});
terminal.attach(server, PORT);
