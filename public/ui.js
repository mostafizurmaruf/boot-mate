// Small helpers shared by every screen.
const $ = (sel) => document.querySelector(sel);

// h('div.card', { onclick }, child, ...) builds an element. Text is never parsed as HTML.
function h(tag, props, ...children) {
  const [name, ...classes] = tag.split('.');
  const el = document.createElement(name);
  if (classes.length) el.className = classes.join(' ');
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k in el && k !== 'list') el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...children.flat().filter((c) => c != null && c !== false));
  return el;
}
function svg(tag, attrs, ...children) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs || {})) el.setAttribute(k, v);
  el.append(...children);
  return el;
}

// Saved servers live in this browser only: address, user and key path, never the key or a password.
function loadServers() {
  try {
    const list = JSON.parse(localStorage.servers || '[]');
    return Array.isArray(list) ? list : [];
  } catch { return []; }
}
function saveServers(list) {
  localStorage.servers = JSON.stringify(list);
}

// withIcon('plus', 'Add') is the content of a button with an icon.
const withIcon = (name, text) => [icon(name), text];

// A line of code with a Copy button. The text is read on click, so it may change later.
function copyRow(code) {
  const copy = h('button', {
    'aria-label': 'Copy',
    onclick: async () => {
      try {
        await navigator.clipboard.writeText(code.textContent);
        copy.replaceChildren(...withIcon('check', 'Copied'));
        setTimeout(() => copy.replaceChildren(...withIcon('copy', 'Copy')), 1500);
      } catch { toast('Could not copy. Select the text instead.'); }
    },
  }, withIcon('copy', 'Copy'));
  return h('div.command', {}, code, copy);
}

// Errors shown since the page was opened, for the Logs screen. Memory only.
const appErrors = [];
function noteError(message) {
  if (appErrors.at(-1)?.endsWith(`  ${message}`)) return; // the same failure repeating
  appErrors.push(`${time(Date.now())}  ${message}`);
  if (appErrors.length > 200) appErrors.shift();
}

async function api(method, url, body, retried) {
  let res;
  try {
    res = await fetch('/api' + url, {
      method,
      headers: { 'X-Panel': '1', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body && JSON.stringify(body),
    });
  } catch {
    const message = 'The panel is not running. Start it again with ./start.sh';
    noteError(message);
    throw new Error(message);
  }
  const data = await res.json().catch(() => ({}));
  // The panel was restarted: give it the saved server again, then repeat the request.
  if (data?.code === 'UNKNOWN' && !retried) {
    const saved = loadServers().find((s) => url.startsWith(`/servers/${s.id}`));
    if (saved) {
      await api('POST', '/servers/restore', saved, true);
      return api(method, url, body, true);
    }
  }
  if (!res.ok) {
    const message = data.error || `Error ${res.status}`;
    if (res.status !== 404) noteError(message);
    throw Object.assign(new Error(message), { code: data.code, status: res.status });
  }
  return data;
}

function toast(message, ms = 5000) {
  const el = h('div', {}, message);
  // An open dialog covers the page, so messages go inside it.
  const open = [...document.querySelectorAll('dialog[open]')].pop();
  (open || document.body).append(toastBox);
  toastBox.append(el);
  setTimeout(() => el.remove(), ms);
}
const toastBox = $('#toasts');

// Dots travelling from this computer to the server. Appears after a moment, so quick loads do not flicker.
function loading(text) {
  return h('div.loading', { role: 'status' },
    h('div.wire', { 'aria-hidden': 'true' }, icon('laptop'), h('span', {}, h('i'), h('i'), h('i')), icon('server')),
    h('p.muted', {}, text));
}

// Waits longer after every failure, so a server in trouble is not hit again and again.
function retryDelay(normal) {
  let failures = 0;
  return { ok: () => { failures = 0; return normal; }, failed: () => Math.min(60000, normal * 2 ** ++failures) };
}

// Runs an action from a button: disabled while it works, errors shown as a message.
async function busy(button, fn) {
  button.disabled = true;
  button.setAttribute('aria-busy', 'true');
  try {
    return await fn();
  } catch (e) {
    toast(e.message, 8000);
  } finally {
    button.removeAttribute('aria-busy');
    button.disabled = false;
  }
}

// Asks the server what an action would do, without doing it, and shows the answer.
async function preview(server, what, body, wanted = () => true) {
  const p = await api('POST', `/servers/${server.id}/preview/${what}`, body);
  if (!wanted()) return;
  const packages = p.packages.map((x) => `${x.change.padEnd(8)} ${x.name} ${x.version || ''}`.trim());
  const removed = p.packages.filter((x) => x.change === 'remove').length;
  showDialog(h('dialog.preview', {}, h('form', { method: 'dialog' },
    h('h3', {}, 'Preview'),
    h('p.muted', {}, 'Nothing has been changed on the server.'),
    p.problems.length > 0 && h('div', {}, h('p.error', {}, 'This would not work right now:'), h('ul.error', {}, p.problems.map((t) => h('li', {}, t)))),
    p.notes.length > 0 && h('div', {}, h('p', {}, p.problems.length ? 'Once that is solved:' : 'What would happen:'), h('ul', {}, p.notes.map((t) => h('li', {}, t)))),
    packages.length > 0 && h('details', {}, h('summary', {}, `${packages.length} ${packages.length === 1 ? 'package' : 'packages'} would change${removed ? `, ${removed} of them removed` : ''}`), h('pre', { tabIndex: 0 }, packages.join('\n'))),
    h('details', {}, h('summary', {}, 'Exact commands'), h('pre', { tabIndex: 0 }, p.commands)),
    h('div.actions', {}, h('button.primary', {}, 'Close')))));
}

// Form dialog. onSubmit gets the values; the dialog stays open and shows the message if it throws.
// onPreview(values, isOpen) adds a Preview button, which leaves the dialog open.
function ask({ title, text, fields = [], submit = 'OK', danger, onSubmit, onPreview }) {
  const error = h('p.error', { hidden: true });
  const inputs = fields.map((f) => {
    const input = h('input', { name: f.name, type: f.type || 'text', placeholder: f.placeholder || '', required: !!f.required, autocomplete: 'off', spellcheck: false });
    if (f.type === 'checkbox') input.checked = !!f.value;
    else input.value = f.value || '';
    return input;
  });
  const ok = h(danger ? 'button.danger' : 'button.primary', {}, submit);
  const values = () => Object.fromEntries(inputs.map((i) => [i.name, i.type === 'checkbox' ? i.checked : i.value]));
  const look = onPreview && h('button', {
    type: 'button',
    onclick: async () => {
      error.hidden = true;
      look.disabled = true;
      look.setAttribute('aria-busy', 'true');
      try {
        await onPreview(values(), () => dialog.open);
      } catch (err) {
        error.textContent = err.message;
        error.hidden = false;
      } finally {
        look.removeAttribute('aria-busy');
        look.disabled = false;
      }
    },
  }, withIcon('eye', 'Preview'));
  const form = h('form', { method: 'dialog' },
    h('h3', {}, title),
    text && h('p.muted', {}, text),
    fields.map((f, i) => (f.type === 'checkbox'
      ? h('label.check', {}, inputs[i], f.label)
      : h('label', {}, f.label, inputs[i], f.hint && h('small.muted', {}, f.hint)))),
    error,
    h('div.actions', {}, h('button', { type: 'button', onclick: () => dialog.close() }, 'Cancel'), look, ok));
  const dialog = h('dialog', {}, form);
  form.onsubmit = async (e) => {
    e.preventDefault();
    error.hidden = true;
    ok.disabled = true;
    try {
      await onSubmit(values());
      dialog.close();
    } catch (err) {
      error.textContent = err.message;
      error.hidden = false;
    } finally {
      ok.disabled = false;
    }
  };
  showDialog(dialog);
  return dialog;
}
function showDialog(dialog) {
  document.body.append(dialog);
  dialog.addEventListener('close', () => {
    if (dialog.contains(toastBox)) document.body.append(toastBox);
    dialog.remove();
  });
  dialog.showModal();
}

function bytes(n) {
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
  return `${i && n < 100 ? n.toFixed(1) : Math.round(n)}\u00a0${units[i]}`;
}
const time = (t) => new Date(t).toLocaleTimeString([], { hour12: false });
