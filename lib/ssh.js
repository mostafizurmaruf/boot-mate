// SSH connections: one per saved server, opened on demand and reused.
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { Client, utils } = require('ssh2');
const store = require('./store');

const pool = new Map(); // server id -> { promise, client, sftp }
const passphrases = new Map(); // kept in memory only, never written to disk

class AppError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const expandHome = (p) => p.replace(/^~(?=\/|$)/, os.homedir());
const quote = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

function loadKey(server) {
  const file = expandHome(server.keyPath);
  let key;
  try {
    key = fs.readFileSync(file);
  } catch (e) {
    throw new AppError(400, `Cannot read SSH key ${server.keyPath} (${e.code})`);
  }
  const passphrase = passphrases.get(server.id);
  const parsed = utils.parseKey(key, passphrase);
  if (parsed instanceof Error) {
    if (/passphrase|encrypted|decrypt|integrity/i.test(parsed.message)) {
      passphrases.delete(server.id);
      throw new AppError(401, passphrase ? 'Wrong passphrase for this SSH key' : 'This SSH key needs a passphrase', 'PASSPHRASE');
    }
    throw new AppError(400, `Not a usable private key: ${parsed.message}`);
  }
  return { key, passphrase };
}

function open(server) {
  const { key, passphrase } = loadKey(server);
  const client = new Client();
  let changedKey = false;

  return new Promise((resolve, reject) => {
    client.on('ready', () => {
      client.setNoDelay(true);
      client.sftp((err, sftp) => {
        if (err) {
          client.end();
          return reject(new AppError(502, `SFTP is not available: ${err.message}`));
        }
        sftp.on('error', () => client.end());
        resolve({ client, sftp });
      });
    });
    client.on('error', (err) => {
      if (changedKey) {
        return reject(new AppError(409, 'The server\'s host key has changed. If you reinstalled this VPS, remove it here and add it again. If not, do not connect: someone may be intercepting the connection.'));
      }
      if (err.level === 'client-authentication') {
        return reject(new AppError(401, `The server refused this key for user "${server.user}". Is the public key in its ~/.ssh/authorized_keys?`));
      }
      reject(new AppError(502, `Cannot connect to ${server.host}:${server.port}: ${err.message}`));
    });
    client.on('close', () => {
      if (pool.get(server.id)?.client === client) pool.delete(server.id);
      reject(new AppError(502, 'The SSH connection was closed'));
    });
    client.connect({
      host: server.host,
      port: server.port,
      username: server.user,
      privateKey: key,
      passphrase,
      readyTimeout: 15000,
      keepaliveInterval: 10000,
      keepaliveCountMax: 3,
      // Trust the host key on first connect, then require the same one.
      hostVerifier: (hostKey) => {
        const fp = 'SHA256:' + crypto.createHash('sha256').update(hostKey).digest('base64').replace(/=+$/, '');
        const known = store.get(server.id)?.fingerprint;
        if (!known) {
          store.update(server.id, { fingerprint: fp });
          return true;
        }
        changedKey = known !== fp;
        return !changedKey;
      },
    });
  });
}

function connect(id) {
  const server = store.get(id);
  if (!server) throw new AppError(404, 'Server not found');
  const existing = pool.get(id);
  if (existing) return existing.promise;

  const entry = { client: null };
  pool.set(id, entry);
  entry.promise = (async () => {
    try {
      const conn = await open(server);
      if (pool.get(id) !== entry) {
        conn.client.end();
        throw new AppError(409, 'Connection cancelled');
      }
      entry.client = conn.client;
      return conn;
    } catch (e) {
      if (pool.get(id) === entry) pool.delete(id);
      throw e;
    }
  })();
  return entry.promise;
}

function disconnect(id) {
  const entry = pool.get(id);
  pool.delete(id);
  passphrases.delete(id);
  entry?.client?.end();
}

// Runs a bash script on the server. With root: true, non-root users go through sudo.
// low: true gives way to the server's own work.
async function run(id, script, { onData, timeout, root, input, low } = {}) {
  const { client } = await connect(id);
  const sudo = root && store.get(id).user !== 'root' ? 'sudo -n ' : '';
  return new Promise((resolve, reject) => {
    client.exec(`${sudo}${low ? 'nice -n 10 ' : ''}bash -c ${quote(script)}${input == null ? ' </dev/null' : ''}`, (err, stream) => {
      if (err) return reject(new AppError(502, err.message));
      if (input != null) stream.end(input);
      const out = [];
      const errOut = [];
      const timer = timeout && setTimeout(() => {
        stream.close();
        reject(new AppError(504, 'The server took too long to answer'));
      }, timeout);
      stream.on('data', (d) => (onData ? onData(d) : out.push(d)));
      stream.stderr.on('data', (d) => (onData ? onData(d) : errOut.push(d)));
      stream.on('close', (code) => {
        clearTimeout(timer);
        resolve({ code: code ?? -1, out: Buffer.concat(out).toString(), err: Buffer.concat(errOut).toString() });
      });
    });
  });
}

module.exports = { AppError, connect, disconnect, run, quote, expandHome, setPassphrase: (id, p) => passphrases.set(id, p) };
