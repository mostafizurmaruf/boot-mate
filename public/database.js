function randomPassword() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  // 224 is a multiple of 56, so dropping higher bytes keeps every character equally likely.
  return [...crypto.getRandomValues(new Uint8Array(64))].filter((b) => b < 224).slice(0, 20).map((b) => chars[b % 56]).join('');
}

function databaseView(view, server, alive) {
  const base = `/servers/${server.id}`;
  const top = h('div.steps', {}, loading('Reading the databases'));
  const list = h('div');
  const other = h('div');
  const job = jobPanel(view, server, alive, () => reload());
  view.replaceChildren(other, top, job.el, list);

  async function load() {
    const s = await api('GET', `${base}/databases`);
    if (alive()) render(s);
  }
  const reload = () => load().catch((e) => {
    if (alive()) top.replaceChildren(h('div.card', {}, h('p.error', {}, e.message), h('button', { onclick: reload }, withIcon('refresh-cw', 'Try again'))));
  });

  function render(s) {
    other.replaceChildren(...(s.panel ? [panelCard(s.panel)] : []));
    if (!s.apt) {
      top.replaceChildren(h('div.card', {}, h('p', {}, 'Databases can be managed on Ubuntu and Debian servers only.')));
      list.replaceChildren();
      return;
    }
    const on = s.state === 'active';
    const service = (label, action, ico) => h('button', {
      onclick: (e) => busy(e.currentTarget, async () => { await api('POST', `${base}/service`, { name: s.service, action }); await load(); }),
    }, withIcon(ico, label));
    top.replaceChildren(
      h('div.card', {},
        h('div.row.spread', {}, h('h3', {}, withIcon('database', s.engine || 'MySQL')), h(`span.badge${s.engine ? (on ? '.on' : '.off') : ''}`, {}, s.engine ? (on ? 'Running' : 'Stopped') : 'Not installed')),
        h('p.muted', {}, s.engine ? `Version ${s.version}` : 'The database server for WordPress, Laravel and similar.'),
        h('div.row', {}, !s.engine
          ? [h('button.primary', { disabled: job.running || !!s.panel, 'data-job': s.panel ? 'blocked' : 'install', onclick: (e) => busy(e.currentTarget, () => job.start('/install', { actions: ['install-mysql'] })) }, withIcon('download', 'Install MySQL')),
            h('button', { disabled: job.running || !!s.panel, 'data-job': s.panel ? 'blocked' : 'preview', onclick: (e) => busy(e.currentTarget, () => preview(server, 'install', { actions: ['install-mysql'] }, alive)) }, withIcon('eye', 'Preview'))]
          : on ? [service('Restart', 'restart', 'rotate-cw'), service('Stop', 'stop', 'square')] : service('Start', 'start', 'play'))),
      h('div.card', {},
        h('div.row.spread', {}, h('h3', {}, withIcon('table-2', 'phpMyAdmin')), h(`span.badge${s.pma ? '.on' : ''}`, {}, s.pma ? 'Installed' : 'Not installed')),
        h('p.muted', {}, s.panel && !s.pma ? `Use the database tools in ${s.panel.name}.` : !s.engine ? 'Install MySQL first.' : 'Log in with a database user you created below. It opens through SSH and is not public.'),
        h('div.row', {}, h('button.primary', { disabled: job.running || !s.engine || (!!s.panel && !s.pma), 'data-job': s.engine && (s.pma || !s.panel) ? 'pma' : 'blocked', onclick: (e) => openPma(s, e.currentTarget) }, withIcon('external-link', 'Open phpMyAdmin')))));

    list.replaceChildren(h('div.card', {},
      h('div.row.spread', {}, h('h3', {}, withIcon('list', 'Databases')), h('button.primary', { disabled: !on, onclick: () => create() }, withIcon('plus', 'Create database'))),
      !s.databases.length ? h('p.muted', { style: 'margin-top:8px' }, on ? 'No databases yet.' : s.engine ? 'Start the database server to see its databases.' : 'Install MySQL to create databases.')
        : h('div.scroll', {}, h('table', {},
          h('thead', {}, h('tr', {}, h('th', {}, 'Name'), h('th', {}, 'User'), h('th.num', {}, 'Tables'), h('th.num', {}, 'Size'), h('th', {}, ''))),
          h('tbody', {}, s.databases.map((d) => h('tr', {},
            h('td', {}, d.name), h('td', {}, d.users.join(', ') || 'none'), h('td.num', {}, d.tables), h('td.num', {}, bytes(d.size)),
            h('td.num', {}, h('button.danger', { onclick: () => remove(d) }, withIcon('trash-2', 'Delete'))))))))));
  }

  function openPma(s, button) {
    if (!s.pma) {
      ask({
        title: 'Install phpMyAdmin?', submit: 'Install',
        text: 'phpMyAdmin is not installed on this server. Nginx and PHP are installed too if they are missing. When it is done, click Open phpMyAdmin again.',
        onPreview: (v, open) => preview(server, 'install', { actions: ['install-phpmyadmin'] }, open),
        onSubmit: () => job.start('/install', { actions: ['install-phpmyadmin'] }),
      });
      return;
    }
    const tab = window.open('about:blank'); // opened right on the click, or the browser blocks it
    busy(button, async () => {
      try {
        const { url } = await api('POST', `${base}/phpmyadmin`);
        if (!tab) throw new Error(`Your browser blocked the new tab. Open ${url} yourself.`);
        tab.opener = null;
        tab.location.replace(url);
      } catch (e) {
        tab?.close();
        throw e;
      }
    });
  }

  function create() {
    ask({
      title: 'Create database', submit: 'Create',
      fields: [
        { name: 'name', label: 'Database name', placeholder: 'shop', required: true },
        { name: 'user', label: 'User name', placeholder: 'shop_user', required: true },
        { name: 'password', label: 'Password', value: randomPassword(), required: true },
        { name: 'admin', label: 'This user can manage all databases', type: 'checkbox' },
      ],
      onPreview: (v, open) => preview(server, 'database', v, open),
      onSubmit: async (v) => {
        await api('POST', `${base}/databases`, v);
        setTimeout(() => showLogin(v)); // after this form has closed
        await load();
      },
    });
  }
  function showLogin(v) {
    const text = `Database: ${v.name}\nUser: ${v.user}\nPassword: ${v.password}\nHost: localhost`;
    const dialog = h('dialog', {}, h('form', { method: 'dialog' }, h('h3', {}, 'Database created'),
      h('p.muted', {}, 'Save this now. The password is not shown again.'), h('pre', { style: 'margin:0' }, text),
      h('div.actions', {}, h('button', { type: 'button', onclick: () => navigator.clipboard.writeText(text).then(() => toast('Copied'), () => toast('Could not copy. Select the text instead.')) }, withIcon('copy', 'Copy')), h('button.primary', {}, 'Done'))));
    showDialog(dialog);
  }
  function remove(d) {
    ask({
      title: `Delete database ${d.name}?`, submit: 'Delete database', danger: true,
      text: `${d.tables} ${d.tables === 1 ? 'table' : 'tables'} and all their data will be lost. This cannot be undone.${d.users.length ? ` The user ${d.users.join(', ')} is deleted too, unless it has access to something else.` : ''}`,
      fields: [{ name: 'confirm', label: `Type ${d.name} to confirm`, required: true }],
      onPreview: (v, open) => preview(server, 'database-delete', { name: d.name }, open),
      onSubmit: async ({ confirm }) => {
        if (confirm !== d.name) throw new Error('The name does not match');
        await api('POST', `${base}/databases/delete`, { name: d.name });
        await load();
      },
    });
  }

  reload();
  job.watch();
}
