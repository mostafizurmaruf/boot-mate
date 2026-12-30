const FILE_ICONS = [
  [/\.(png|jpe?g|gif|webp|svg|ico|avif|bmp)$/i, 'file-image'],
  [/\.(zip|gz|tgz|tar|bz2|xz|7z|rar)$/i, 'file-archive'],
  [/\.(php|js|mjs|ts|jsx|tsx|css|scss|html?|json|ya?ml|xml|py|sh|sql|vue|conf|env)$|^\.env|^\.htaccess$/i, 'file-code'],
  [/\.(txt|md|log|csv|ini)$/i, 'file-text'],
];
const fileIcon = (it) => (it.type === 'dir' ? 'folder' : FILE_ICONS.find(([re]) => re.test(it.name))?.[1] || 'file');
const join = (dir, name) => (dir === '/' ? '' : dir) + '/' + name;
const lastPath = {}; // server id -> folder, so switching tabs keeps your place

function filesView(view, server, alive, startPath) {
  const base = `/servers/${server.id}`;
  let cwd = startPath || lastPath[server.id] || '/var/www';
  let items = [];
  const selected = new Set();

  const crumbs = h('div.crumbs');
  const tbody = h('tbody');
  const all = h('input', { type: 'checkbox', 'aria-label': 'Select all' });
  const picker = h('input', { type: 'file', multiple: true, hidden: true });
  const del = h('button.danger', { onclick: () => removeItems([...selected]) });
  const progress = h('div', { hidden: true });
  const card = h('div.card', {},
    h('div.row', {},
      h('button.primary', { onclick: () => picker.click() }, withIcon('upload', 'Upload')),
      h('button', { onclick: () => create('file') }, withIcon('file-plus', 'New file')),
      h('button', { onclick: () => create('dir') }, withIcon('folder-plus', 'New folder')),
      h('button', { onclick: (e) => busy(e.currentTarget, () => load(cwd)) }, withIcon('refresh-cw', 'Refresh')),
      del, picker),
    crumbs, progress,
    h('div.scroll', {}, h('table.files', {},
      h('thead', {}, h('tr', {}, h('th', { style: 'width:28px' }, all), h('th', {}, 'Name'), h('th.num', {}, 'Size'), h('th.opt', {}, 'Modified'), h('th.opt', {}, 'Mode'), h('th', {}, ''))),
      tbody)));
  view.replaceChildren(loading('Opening the folder'));

  async function load(dir) {
    const r = await api('GET', `${base}/files?path=${encodeURIComponent(dir)}`);
    if (!alive()) return;
    cwd = lastPath[server.id] = r.path;
    items = r.items;
    if (!card.isConnected) view.replaceChildren(card);
    selected.clear();
    render();
  }
  const go = (dir) => load(dir).catch((e) => toast(e.message));

  function syncSelection() {
    del.hidden = !selected.size;
    del.replaceChildren(icon('trash-2'), `Delete selected (${selected.size})`);
    all.checked = items.length > 0 && selected.size === items.length;
  }
  all.onchange = () => {
    selected.clear();
    if (all.checked) items.forEach((i) => selected.add(i.name));
    tbody.querySelectorAll('input').forEach((c) => { c.checked = all.checked; });
    syncSelection();
  };

  function render() {
    const parts = cwd.split('/').filter(Boolean);
    crumbs.replaceChildren(h('button', { onclick: () => go('/'), 'aria-label': 'Root folder', title: 'Root folder' }, icon('hard-drive')),
      ...parts.flatMap((p, i) => ['/', h('button', { onclick: () => go('/' + parts.slice(0, i + 1).join('/')) }, p)]));
    const rows = items.map((it) => {
      const full = join(cwd, it.name);
      const isDir = it.type === 'dir';
      const check = h('input', { type: 'checkbox', 'aria-label': `Select ${it.name}` });
      check.onchange = () => { selected[check.checked ? 'add' : 'delete'](it.name); syncSelection(); };
      return h(isDir ? 'tr.dir-row' : 'tr', {},
        h('td', {}, check),
        h('td', {}, h('div.entry', {}, icon(fileIcon(it)),
          h(isDir ? 'button.name.dir' : 'button.name', { onclick: () => (isDir ? go(full) : edit(full)) }, it.name),
          it.link && h('span.muted', {}, it.type === 'broken' ? ' (broken link)' : ' (link)'))),
        h('td.num', {}, isDir ? '' : bytes(it.size)),
        h('td.opt', {}, new Date(it.mtime).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })),
        h('td.opt.mono', {}, it.mode),
        h('td', {}, h('div.row.tight', { style: 'justify-content:flex-end;flex-wrap:nowrap' },
          it.type === 'file' && h('a.button.icon-only', { title: 'Download', 'aria-label': `Download ${it.name}`, href: `/api${base}/download?path=${encodeURIComponent(full)}`, download: it.name }, icon('download')),
          h('button.icon-only', { title: 'Rename', 'aria-label': `Rename ${it.name}`, onclick: () => rename(it.name) }, icon('pencil')),
          h('button.icon-only.danger', { title: 'Delete', 'aria-label': `Delete ${it.name}`, onclick: () => removeItems([it.name]) }, icon('trash-2')))));
    });
    if (cwd !== '/') rows.unshift(h('tr', {}, h('td'), h('td', { colSpan: 5 }, h('div.entry', {}, icon('corner-left-up'), h('button.name', { onclick: () => go(cwd.replace(/\/[^/]*$/, '') || '/') }, 'Up one folder')))));
    if (!items.length) rows.push(h('tr', {}, h('td'), h('td.muted', { colSpan: 5 }, 'This folder is empty. Drop files here to upload them.')));
    tbody.replaceChildren(...rows);
    syncSelection();
  }

  const checkName = (name) => {
    if (!name.trim() || name.includes('/') || name === '.' || name === '..') throw new Error('Enter a name without "/"');
    return name;
  };
  function create(type) {
    ask({
      title: type === 'dir' ? 'New folder' : 'New file', submit: 'Create',
      fields: [{ name: 'name', label: 'Name', required: true }],
      onSubmit: async ({ name }) => {
        const p = join(cwd, checkName(name));
        await api('POST', `${base}/create`, { path: p, type });
        await load(cwd);
        if (type === 'file') edit(p);
      },
    });
  }
  function rename(name) {
    ask({
      title: `Rename ${name}`, submit: 'Rename',
      fields: [{ name: 'to', label: 'New name', value: name, required: true }],
      onSubmit: async ({ to }) => {
        if (to !== name) await api('POST', `${base}/rename`, { from: join(cwd, name), to: join(cwd, checkName(to)) });
        await load(cwd);
      },
    });
  }
  function removeItems(names) {
    const dir = cwd;
    ask({
      title: names.length === 1 ? `Delete ${names[0]}?` : `Delete ${names.length} items?`,
      text: `From ${dir}: ${names.slice(0, 8).join(', ')}${names.length > 8 ? ', ...' : ''}. Folders are deleted with everything in them. This cannot be undone.`,
      submit: 'Delete', danger: true,
      onSubmit: async () => {
        await api('POST', `${base}/delete`, { paths: names.map((n) => join(dir, n)) });
        await load(cwd);
      },
    });
  }

  function send(file, dir, onProgress) {
    return new Promise((resolve, reject) => {
      const x = new XMLHttpRequest(); // fetch cannot report upload progress
      x.open('PUT', `/api${base}/upload?path=${encodeURIComponent(join(dir, file.name))}`);
      x.setRequestHeader('X-Panel', '1');
      x.setRequestHeader('Content-Type', 'application/octet-stream');
      x.upload.onprogress = (e) => onProgress(e.loaded / (e.total || 1));
      x.onload = () => {
        if (x.status < 300) return resolve();
        let msg;
        try { msg = JSON.parse(x.responseText).error; } catch { /* not JSON */ }
        reject(new Error(msg || `Error ${x.status}`));
      };
      x.onerror = () => reject(new Error('Upload was interrupted'));
      x.send(file);
    });
  }
  async function upload(files) {
    const dir = cwd;
    const go = async () => {
      const bar = h('progress', { max: 1, value: 0 });
      const label = h('div.muted');
      progress.replaceChildren(label, bar);
      progress.hidden = false;
      let done = 0;
      for (const [i, f] of files.entries()) {
        label.textContent = `Uploading ${f.name} (${i + 1} of ${files.length})`;
        try {
          await send(f, dir, (p) => { bar.value = p; });
          done++;
        } catch (e) { toast(`${f.name}: ${e.message}`, 8000); }
      }
      progress.hidden = true;
      if (done) toast(`Uploaded ${done} ${done === 1 ? 'file' : 'files'} to ${dir}`);
      if (cwd === dir) await load(cwd).catch((e) => toast(e.message));
    };
    const clash = files.filter((f) => items.some((i) => i.name === f.name)).map((f) => f.name);
    if (!clash.length) return go();
    ask({ title: 'Replace existing files?', text: `Already in ${dir}: ${clash.join(', ')}`, submit: 'Replace', danger: true, onSubmit: async () => { go(); } });
  }
  picker.onchange = () => { const f = [...picker.files]; picker.value = ''; if (f.length) upload(f); };
  card.ondragover = (e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); card.classList.add('dropping'); } };
  card.ondragleave = (e) => { if (!card.contains(e.relatedTarget)) card.classList.remove('dropping'); };
  card.ondrop = (e) => {
    e.preventDefault();
    card.classList.remove('dropping');
    const entries = [...e.dataTransfer.items].filter((i) => i.kind === 'file');
    const files = entries.filter((i) => !i.webkitGetAsEntry?.()?.isDirectory).map((i) => i.getAsFile());
    if (files.length < entries.length) toast('Folders cannot be uploaded. Zip them, or upload the files inside.');
    if (files.length) upload(files);
  };

  async function edit(p) {
    let file;
    try {
      file = await api('GET', `${base}/file?path=${encodeURIComponent(p)}`);
    } catch (e) { return toast(e.message, 8000); }
    // Browsers turn CRLF into LF in a textarea, so the original line ending is put back on save.
    const crlf = /\r\n/.test(file.content) && !/[^\r]\n/.test(file.content);
    const area = h('textarea', { spellcheck: false, 'aria-label': p });
    area.value = file.content;
    let saved = area.value;
    let mtime = file.mtime;
    const status = h('span.muted', {}, '');
    const saveBtn = h('button.primary', { onclick: () => save() }, withIcon('save', 'Save'));
    const mark = () => { status.textContent = area.value === saved ? '' : 'Not saved'; };
    async function save(force) {
      if (saveBtn.disabled) return;
      await busy(saveBtn, async () => {
        const text = area.value;
        try {
          const r = await api('PUT', `${base}/file`, { path: p, content: crlf ? text.replace(/\n/g, '\r\n') : text, mtime: force ? null : mtime });
          mtime = r.mtime;
          saved = text;
          mark();
          if (area.value === saved) status.textContent = 'Saved';
        } catch (e) {
          if (e.code !== 'CHANGED') throw e;
          ask({ title: 'Overwrite the newer version?', text: e.message, submit: 'Overwrite', danger: true, onSubmit: async () => { setTimeout(() => save(true)); } });
        }
      });
    }
    const close = () => {
      if (area.value === saved) return dialog.close();
      ask({ title: 'Close without saving?', text: 'Your changes to this file will be lost.', submit: 'Discard changes', danger: true, onSubmit: async () => dialog.close() });
    };
    area.oninput = mark;
    area.onkeydown = (e) => {
      if (e.key === 'Tab' && !e.shiftKey && !e.ctrlKey) {
        e.preventDefault();
        area.setRangeText('    ', area.selectionStart, area.selectionEnd, 'end');
        mark();
      }
    };
    const dialog = h('dialog.editor', {}, h('div.row.spread', {}, h('b.mono.entry', {}, icon('file-code'), p), h('div.row', {}, status, saveBtn, h('button', { onclick: close }, withIcon('x', 'Close')))), area);
    dialog.onkeydown = (e) => { if ((e.ctrlKey || e.metaKey) && e.key === 's') { e.preventDefault(); save(); } };
    dialog.oncancel = (e) => { if (e.target === dialog) { e.preventDefault(); close(); } };
    showDialog(dialog);
    area.focus();
    area.setSelectionRange(0, 0);
    dialog.addEventListener('close', () => { if (alive()) go(cwd); });
  }

  load(cwd).catch((e) => {
    if (!alive()) return;
    if (e.status !== 404 && e.status !== 403) toast(e.message);
    load('/').catch((err) => { // a fresh server has no /var/www yet
      if (alive()) view.replaceChildren(h('div.card', {}, h('p.error', {}, err.message)));
    });
  });
}
