// File manager, over SFTP.
const path = require('path').posix;
const { promisify } = require('util');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');
const { sftp: openSftp, run, quote, AppError } = require('./ssh');

const MAX_EDIT = 2 * 1024 * 1024;
const TYPES = { 0o040000: 'dir', 0o120000: 'link', 0o100000: 'file' };
const typeOf = (mode) => TYPES[mode & 0o170000] || 'other';

function clean(p) {
  if (typeof p !== 'string' || !p.startsWith('/') || p.includes('\0')) throw new AppError(400, 'Invalid path');
  const n = path.normalize(p);
  return n.length > 1 ? n.replace(/\/$/, '') : n;
}

async function sftpOf(id) {
  const sftp = await openSftp(id);
  const call = (name) => {
    const fn = promisify(sftp[name]).bind(sftp);
    return async (p, ...args) => {
      try {
        return await fn(p, ...args);
      } catch (e) {
        if (e.code === 2) throw new AppError(404, `Not found: ${p}`);
        if (e.code === 3) throw new AppError(403, `Permission denied: ${p}`);
        throw new AppError(502, `${p}: ${e.message}`);
      }
    };
  };
  return { raw: sftp, call };
}

async function exists(call, p) {
  try {
    await call('lstat')(p);
    return true;
  } catch (e) {
    if (e.status === 404) return false;
    throw e;
  }
}

// New files take the owner of the folder they are in, so PHP can still write to a site's files.
async function inheritOwner(call, p) {
  try {
    const parent = await call('stat')(path.dirname(p));
    const own = await call('stat')(p);
    if (own.uid === 0 && parent.uid !== 0) await call('chown')(p, parent.uid, parent.gid);
  } catch { /* not root: the file simply keeps its owner */ }
}

async function list(id, dir) {
  dir = clean(dir);
  const { call } = await sftpOf(id);
  const entries = await call('readdir')(dir);
  const items = await Promise.all(entries.map(async ({ filename, attrs }) => {
    const item = { name: filename, type: typeOf(attrs.mode), size: attrs.size, mtime: attrs.mtime * 1000, mode: (attrs.mode & 0o7777).toString(8).padStart(3, '0') };
    if (item.type === 'link') {
      item.link = true;
      try {
        const target = await call('stat')(path.join(dir, filename));
        item.type = typeOf(target.mode);
        item.size = target.size;
      } catch { item.type = 'broken'; }
    }
    return item;
  }));
  items.sort((a, b) => (b.type === 'dir') - (a.type === 'dir') || a.name.localeCompare(b.name));
  return { path: dir, items };
}

async function read(id, p) {
  p = clean(p);
  const { call } = await sftpOf(id);
  const st = await call('stat')(p);
  if (typeOf(st.mode) !== 'file') throw new AppError(400, 'This is not a regular file');
  if (st.size > MAX_EDIT) throw new AppError(413, 'This file is over 2 MB. Download it to edit it.');
  const buf = await call('readFile')(p);
  const text = buf.toString('utf8');
  if (buf.includes(0) || !Buffer.from(text, 'utf8').equals(buf)) throw new AppError(415, 'This is not a text file, so it cannot be edited here. You can download it.');
  return { path: p, content: text, mtime: st.mtime };
}

async function write(id, p, content, mtime) {
  p = clean(p);
  if (typeof content !== 'string') throw new AppError(400, 'No content');
  const { call } = await sftpOf(id);
  if (mtime != null) {
    const st = await call('stat')(p);
    if (st.mtime !== mtime) throw new AppError(409, 'This file was changed on the server after you opened it.', 'CHANGED');
  }
  await call('writeFile')(p, content);
  return { mtime: (await call('stat')(p)).mtime };
}

async function create(id, p, type) {
  p = clean(p);
  const { call } = await sftpOf(id);
  if (await exists(call, p)) throw new AppError(409, `${p} already exists`);
  if (type === 'dir') await call('mkdir')(p);
  else await call('writeFile')(p, '', { flag: 'wx' });
  await inheritOwner(call, p);
}

async function rename(id, from, to) {
  from = clean(from);
  to = clean(to);
  guard(from);
  const { call } = await sftpOf(id);
  if (await exists(call, to)) throw new AppError(409, `${to} already exists`);
  await call('rename')(from, to);
}

// The root folder, everything directly in it (/etc, /var, ...) and a few others would break the server.
const PROTECTED = new Set(['/etc/ssh', '/root/.ssh', '/usr/bin', '/usr/sbin', '/usr/lib', '/var/lib', '/var/www', '/etc/nginx']);
function guard(p) {
  if (p.split('/').length <= 2 || PROTECTED.has(p)) throw new AppError(403, `${p} is a system folder and is protected here`);
}

async function remove(id, paths) {
  if (!Array.isArray(paths) || !paths.length) throw new AppError(400, 'Nothing selected');
  paths = paths.map(clean);
  paths.forEach(guard);
  const r = await run(id, `rm -rf -- ${paths.map(quote).join(' ')}`);
  if (r.code !== 0) throw new AppError(502, r.err.trim() || 'Delete failed');
}

// SFTP answers every 32 KB block separately. Keeping many blocks in flight
// stops each one from costing a full round trip on a distant server.
const BLOCK = 32 * 1024;
const IN_FLIGHT = 64;

async function writeBlocks(raw, handle, stream) {
  const write = promisify(raw.write).bind(raw);
  const active = new Set();
  let failed = null;
  let pos = 0;
  for await (const chunk of stream) {
    for (let i = 0; i < chunk.length; i += BLOCK) {
      const part = chunk.subarray(i, i + BLOCK);
      const p = write(handle, part, 0, part.length, pos)
        .catch((e) => { failed ??= e; })
        .finally(() => active.delete(p));
      active.add(p);
      pos += part.length;
      if (active.size >= IN_FLIGHT) await Promise.race(active);
      if (failed) throw failed;
    }
  }
  await Promise.all(active);
  if (failed) throw failed;
}

async function* readBlocks(raw, handle, size) {
  const readBlock = async (pos) => {
    const want = Math.min(BLOCK, size - pos);
    const buf = Buffer.alloc(want);
    let got = 0;
    while (got < want) {
      const n = await new Promise((resolve, reject) => {
        raw.read(handle, buf, got, want - got, pos + got, (err, count) => (err ? reject(err) : resolve(count)));
      });
      if (!n) throw new Error('The file changed while it was being read');
      got += n;
    }
    return buf;
  };
  const queue = [];
  let next = 0;
  while (next < size || queue.length) {
    while (next < size && queue.length < IN_FLIGHT) {
      const p = readBlock(next);
      p.catch(() => {}); // reported when its turn comes
      queue.push(p);
      next += BLOCK;
    }
    yield await queue.shift();
  }
}

async function upload(id, p, stream) {
  p = clean(p);
  const { raw, call } = await sftpOf(id);
  const isNew = !(await exists(call, p));
  const handle = await call('open')(p, 'w');
  try {
    await writeBlocks(raw, handle, stream);
    await promisify(raw.close).call(raw, handle);
  } catch (e) {
    raw.close(handle, () => {});
    if (isNew) await call('unlink')(p).catch(() => {});
    throw new AppError(502, `Upload failed: ${e.message}`);
  }
  if (isNew) await inheritOwner(call, p);
}

async function download(id, p, res) {
  p = clean(p);
  const { raw, call } = await sftpOf(id);
  const st = await call('stat')(p);
  if (typeOf(st.mode) !== 'file') throw new AppError(400, 'Only files can be downloaded');
  const handle = await call('open')(p, 'r');
  try {
    res.attachment(path.basename(p));
    res.setHeader('Content-Length', st.size);
    await pipeline(Readable.from(readBlocks(raw, handle, st.size), { objectMode: false }), res);
  } finally {
    raw.close(handle, () => {});
  }
}

module.exports = { list, read, write, create, rename, remove, upload, download };
