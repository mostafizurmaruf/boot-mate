const SOFTWARE = [
  { key: 'nginx', action: 'install-nginx', label: 'Nginx (web server)' },
  { key: 'php', action: 'install-php', label: 'PHP' },
  { key: 'mysql', action: 'install-mysql', label: 'MySQL (database)' },
  { key: 'certbot', action: 'install-certbot', label: 'Certbot (free SSL)' },
  { key: 'pma', action: 'install-phpmyadmin', label: 'phpMyAdmin' },
];
const missingSoftware = (s) => (s.apt && !s.panel ? SOFTWARE.filter((x) => !s[x.key]) : []);

// For a server that another control panel already manages: where to log in, and why Setup is off.
function panelCard(panel, ...buttons) {
  return h('div.card.alert', {}, h('div.row.spread', {},
    h('div', {}, h('h3', {}, withIcon('layout-dashboard', `${panel.name} is installed on this server`)),
      h('p', {}, 'Log in to it for websites, SSL and software: ', h('a', { href: panel.url, target: '_blank', rel: 'noreferrer' }, panel.url)),
      h('p.muted', {}, `BootMate does not install software or change websites here, so it cannot break what ${panel.name} manages. If the page does not open, allow port ${panel.port} in your provider's firewall.`)),
    h('div.row', {}, h('button.primary', { onclick: () => window.open(panel.url, '_blank', 'noopener,noreferrer') }, withIcon('external-link', `Open ${panel.name}`)), buttons)));
}

function askInstall(missing, server, start) {
  const ticked = (v) => ({ actions: Object.keys(v).filter((k) => v[k]) });
  ask({
    title: 'Install server software', submit: 'Install',
    text: 'Untick anything you do not want. This takes a few minutes, and you can watch it work.',
    fields: missing.map((x) => ({ name: x.action, label: x.label, type: 'checkbox', value: true })),
    onPreview: (v, open) => preview(server, 'install', ticked(v), open),
    onSubmit: (v) => start('/install', ticked(v)),
  });
}

// Shown on the dashboard when a server is missing something, until installed or dismissed.
async function setupNotice(box, server, alive) { // called once the first numbers are in
  let key = `noNotice:${server.id}`;
  const panelKey = `noPanelNotice:${server.id}`;
  if (localStorage[key] && localStorage[panelKey]) return;
  const hide = () => h('button', { onclick: () => { localStorage[key] = '1'; box.replaceChildren(); } }, withIcon('eye-off', 'Do not show again'));
  let s;
  try { s = await api('GET', `/servers/${server.id}/setup?recent=1`); } catch { return; } // Setup shows the error itself
  if (!alive()) return;
  if (s.panel) {
    key = panelKey;
    if (!localStorage[key]) box.replaceChildren(panelCard(s.panel, hide()));
    return;
  }
  const missing = missingSoftware(s);
  if (localStorage[key] || !missing.length) return;
  box.replaceChildren(h('div.card', {}, h('div.row.spread', {},
    h('div', {}, h('h3', {}, missing.length === SOFTWARE.length ? 'This server is not set up yet' : 'Some software is not installed'),
      h('p.muted', {}, `Missing: ${missing.map((x) => x.label.replace(/ \(.*/, '')).join(', ')}`)),
    h('div.row', {},
      h('button.primary', { onclick: () => askInstall(missing, server, async (url, body) => { await api('POST', `/servers/${server.id}${url}`, body); openTab('Setup'); }) }, withIcon('download', 'Install')),
      hide()))));
}

function setupView(view, server, alive) {
  const base = `/servers/${server.id}`;
  const steps = h('div.steps', {}, loading('Checking what is installed'));
  const more = h('div');
  const sites = h('div');
  const job = jobPanel(view, server, alive, () => reload());
  const { start } = job;
  view.replaceChildren(more, steps, job.el, sites);

  async function load() {
    const s = await api('GET', `${base}/setup`);
    if (alive()) render(s);
  }
  const reload = () => load().catch((e) => {
    if (alive()) steps.replaceChildren(h('div.card', {}, h('p.error', {}, e.message), h('button', { onclick: reload }, withIcon('refresh-cw', 'Try again'))));
  });

  function step({ title, ico, about, version, state, action, service, blocked, stoppable }) {
    const on = state === 'active';
    const control = (label, act, i) => h('button', {
      onclick: (e) => busy(e.currentTarget, async () => {
        await api('POST', `${base}/service`, { name: service, action: act });
        toast(`${title}: ${label.toLowerCase()} done`);
        await load();
      }),
    }, withIcon(i, label));
    return h('div.card', {},
      h('div.row.spread', {}, h('h3', {}, withIcon(ico, title)),
        h(`span.badge${version ? (!state || on ? '.on' : '.off') : ''}`, {}, version ? (state ? (on ? 'Running' : 'Stopped') : 'Installed') : 'Not installed')),
      h('p.muted', {}, version ? `Version ${version}` : blocked || about),
      h('div.row', {}, !version
        ? [h('button.primary', { disabled: job.running || !!blocked, 'data-job': blocked ? 'blocked' : 'install', onclick: (e) => busy(e.currentTarget, () => start('/install', { actions: [action] })) }, withIcon('download', `Install ${title}`)),
          h('button', { disabled: job.running || !!blocked, 'data-job': blocked ? 'blocked' : 'preview', onclick: (e) => busy(e.currentTarget, () => preview(server, 'install', { actions: [action] }, alive)) }, withIcon('eye', 'Preview'))]
        : service && (on ? [control('Restart', 'restart', 'rotate-cw'), control('Reload', 'reload', 'refresh-cw'), stoppable && control('Stop', 'stop', 'square')] : control('Start', 'start', 'play'))));
  }

  function render(s) {
    const missing = missingSoftware(s);
    more.replaceChildren(...(s.panel ? [panelCard(s.panel)] : missing.length ? [h('div.card', {}, h('div.row.spread', {},
      h('p', {}, `Not installed: ${missing.map((x) => x.label.replace(/ \(.*/, '')).join(', ')}`),
      h('button.primary', { disabled: job.running, 'data-job': 'all', onclick: () => askInstall(missing, server, start) }, withIcon('download', 'Install all'))))] : []));
    if (s.panel) {
      steps.replaceChildren();
      sites.replaceChildren();
      return;
    }
    if (!s.apt) {
      steps.replaceChildren(h('div.card', {}, h('p', {}, 'Setup works on Ubuntu and Debian servers only. The dashboard and files still work here.')));
      sites.replaceChildren();
      return;
    }
    steps.replaceChildren(
      step({ title: 'Nginx', ico: 'globe', about: 'The web server. Install this first.', version: s.nginx, state: s.nginxState, service: 'nginx', action: 'install-nginx', stoppable: true }),
      step({ title: 'PHP', ico: 'file-code', about: 'PHP-FPM with the extensions Laravel and WordPress need.', version: s.php, state: s.phpState, service: `php${s.php}-fpm`, action: 'install-php', stoppable: true }),
      step({ title: 'Certbot', ico: 'lock', about: 'Free SSL certificates, renewed automatically.', version: s.certbot, action: 'install-certbot', blocked: !s.nginx && 'Needs Nginx first.' }));

    sites.replaceChildren(h('div.card', {},
      h('div.row.spread', {}, h('h3', {}, withIcon('globe', 'Websites')), h('button.primary', { disabled: !s.nginx, onclick: () => addSite(s) }, withIcon('plus', 'Add website'))),
      !s.sites.length ? h('p.muted', { style: 'margin-top:8px' }, s.nginx ? 'No websites yet.' : 'Install Nginx to add websites.')
        : h('div.scroll', {}, h('table', {},
          h('thead', {}, h('tr', {}, ['Domain', 'Folder', 'Type', 'SSL', ''].map((t) => h('th', {}, t)))),
          h('tbody', {}, s.sites.map((site) => siteRow(s, site)))))));
  }

  function siteRow(s, site) {
    const domains = site.domains.split(/\s+/).filter((d) => d && d !== '_');
    return h('tr', {},
      h('td', {}, domains.length ? h('a', { href: `${site.ssl ? 'https' : 'http'}://${domains[0]}`, target: '_blank', rel: 'noreferrer' }, domains.join(', ')) : `${site.name} (any domain)`),
      h('td.mono', {}, site.root || 'none'),
      h('td', {}, site.php ? 'PHP' : 'Static'),
      h('td', {}, site.ssl ? 'On' : 'Off'),
      h('td', {}, h('div.row', { style: 'justify-content:flex-end;flex-wrap:nowrap' },
        site.root && h('button', { onclick: () => openTab('Files', site.root) }, withIcon('folder-open', 'Files')),
        h('button', { onclick: () => openTab('Files', '/etc/nginx/sites-enabled') }, withIcon('settings', 'Config')),
        !site.ssl && domains.length > 0 && h('button', { 'data-job': s.certbot ? 'ssl' : 'blocked', disabled: job.running || !s.certbot, title: s.certbot ? '' : 'Install Certbot first', onclick: () => addSsl(site, domains) }, withIcon('lock', 'Turn on SSL')),
        h('button.danger', { onclick: () => removeSite(site) }, withIcon('trash-2', 'Remove')))));
  }

  function addSite(s) {
    ask({
      title: 'Add website', submit: 'Add',
      text: `Point the domain's DNS A record to ${server.host} as well, or it will not open.`,
      fields: [
        { name: 'domains', label: 'Domain', placeholder: 'example.com www.example.com', hint: 'Separate several with a space. The folder is /var/www/ plus the first one.', required: true },
        { name: 'php', label: s.php ? 'Use PHP' : 'Use PHP (install PHP first)', type: 'checkbox', value: !!s.php },
      ],
      onPreview: (v, open) => preview(server, 'site', v, open),
      onSubmit: async (v) => { await api('POST', `${base}/sites`, v); toast('Website added'); await load(); },
    });
  }
  function addSsl(site, domains) {
    ask({
      title: `Turn on SSL for ${site.name}`, submit: 'Turn on SSL',
      text: `${domains.join(', ')} must already point to ${server.host}. This accepts the Let's Encrypt terms of service.`,
      fields: [{ name: 'email', label: 'Email for certificate notices (optional)', type: 'email' }],
      onPreview: ({ email }, open) => preview(server, 'ssl', { name: site.name, domains: domains.join(' '), email }, open),
      onSubmit: ({ email }) => start('/sites/ssl', { name: site.name, domains: domains.join(' '), email }),
    });
  }
  function removeSite(site) {
    ask({
      title: `Remove ${site.name}?`, submit: 'Remove', danger: true,
      text: `The website goes offline and its Nginx config is deleted. The files in ${site.root || 'its folder'} are kept.`,
      onPreview: (v, open) => preview(server, 'site-delete', { name: site.name }, open),
      onSubmit: async () => { await api('POST', `${base}/sites/delete`, { name: site.name }); await load(); },
    });
  }

  reload();
  job.watch();
}
