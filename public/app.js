const VIEWS = { Dashboard: dashboardView, Files: filesView, Setup: setupView, Database: databaseView, Logs: logsView };
let servers = [];
let current = null;
let tab = 'Dashboard';
const TAB_ICONS = { Dashboard: 'layout-dashboard', Files: 'folder-open', Setup: 'wrench', Database: 'database', Logs: 'scroll-text' };
const link = {}; // server id -> 'on' | 'wait' | 'off', shown as the light beside each server
const LINK_TEXT = { on: 'Connected', wait: 'Connecting', off: 'Not connected' };
let screenId = 0; // goes up on every screen change, so old screens stop updating

function renderNav() {
  $('#servers').replaceChildren(...servers.map((s) => h('button', { 'aria-current': s === current && 'true', title: LINK_TEXT[link[s.id]], onclick: () => select(s) },
    h(`i.led${link[s.id] ? '.' + link[s.id] : ''}`), h('span', {}, s.name, h('small', {}, `${s.user}@${s.host}`)))));
  $('#tabs').hidden = !current;
  $('#head').hidden = !current || !tab; // no tab while the SSH key guide is open
  if (!current) return;
  $('#title').textContent = current.name;
  $('#tabs').replaceChildren(...Object.keys(VIEWS).map((t) => h('button', { 'aria-current': t === tab && 'true', onclick: () => openTab(t) }, withIcon(TAB_ICONS[t], t))));
}

function setSubtitle(...parts) {
  $('#subtitle').replaceChildren(...parts.map(([ico, text]) => h('span', {}, withIcon(ico, text))));
}

function setLink(server, state) {
  link[server.id] = state;
  renderNav();
}

function select(server) {
  current = server;
  localStorage.server = server.id;
  setSubtitle(['server', `${server.user}@${server.host}`]);
  openTab(tab || 'Dashboard');
}

async function openTab(name, arg) {
  tab = name;
  renderNav();
  const id = ++screenId;
  const alive = () => id === screenId;
  const server = current;
  const view = $('#view');
  if (link[server.id] !== 'on') setLink(server, 'wait');
  view.replaceChildren(loading(`Connecting to ${server.host}`));
  try {
    const { fingerprint } = await api('POST', `/servers/${server.id}/connect`, {});
    if (fingerprint && fingerprint !== server.fingerprint) {
      server.fingerprint = fingerprint;
      saveServers(servers);
    }
    setLink(server, 'on');
  } catch (e) {
    setLink(server, 'off');
    if (!alive()) return;
    const retry = () => openTab(name, arg);
    view.replaceChildren(h('div.card.center', {}, icon(e.code === 'PASSPHRASE' ? 'key-round' : 'server'), h('h3', {}, 'Not connected'), h('p.error', {}, e.message), h('button.primary', {
      onclick: () => (e.code !== 'PASSPHRASE' ? retry() : ask({
        title: 'SSH key passphrase', submit: 'Connect', text: 'Kept in memory until you close the panel. It is not saved.',
        fields: [{ name: 'passphrase', label: 'Passphrase', type: 'password', required: true }],
        onSubmit: async (v) => { await api('POST', `/servers/${server.id}/connect`, v); retry(); },
      })),
    }, e.code === 'PASSPHRASE' ? 'Enter passphrase' : withIcon('refresh-cw', 'Try again'))));
    return;
  }
  if (alive()) VIEWS[name](view, server, alive, arg);
}

function addServer() {
  ask({
    title: 'Add server', submit: 'Add',
    fields: [
      { name: 'command', label: 'SSH command', placeholder: 'ssh -i ~/.ssh/bootmate bootmate@1.2.3.4', required: true, hint: 'Saved in this browser only. The key itself is never saved, just its path.' },
      { name: 'name', label: 'Name (optional)', placeholder: 'My VPS' },
    ],
    onSubmit: async (v) => {
      const s = await api('POST', '/servers', v);
      if (servers.some((x) => x.host === s.host && x.port === s.port && x.user === s.user)) {
        await api('DELETE', `/servers/${s.id}`);
        throw new Error('This server is already in the list');
      }
      servers.push(s);
      saveServers(servers);
      tab = 'Dashboard';
      select(s);
    },
  });
}

function openGuide() {
  if (!current) return welcome();
  screenId++;
  tab = null;
  renderNav();
  $('#view').replaceChildren(aboutBar(), sshGuide());
  scrollTo(0, 0);
}

function welcome() {
  screenId++;
  current = null;
  renderNav();
  $('#view').replaceChildren(aboutBar(), sshGuide());
}

$('#brand').prepend(icon('server'));
$('#add-server').append(...withIcon('plus', 'Add server'));
$('#remove-server').append(...withIcon('x', 'Remove from list'));
$('#open-guide').append(...withIcon('key-round', 'SSH key guide'));
$('#open-guide').onclick = openGuide;
$('#add-server').onclick = addServer;
$('#remove-server').onclick = () => {
  const s = current;
  ask({
    title: `Remove ${s.name} from the list?`, text: 'Nothing on the server changes.', submit: 'Remove', danger: true,
    onSubmit: async () => {
      await api('DELETE', `/servers/${s.id}`);
      servers = servers.filter((x) => x !== s);
      saveServers(servers);
      servers.length ? select(servers[0]) : welcome();
    },
  });
};

// Another tab changed the list.
window.addEventListener('storage', (e) => {
  if (e.key !== 'servers') return;
  servers = loadServers();
  if (current) {
    current = servers.find((s) => s.id === current.id);
    if (!current) return welcome();
  }
  renderNav();
});

servers = loadServers();
const last = servers.find((s) => s.id === localStorage.server) || servers[0];
last ? select(last) : welcome();
