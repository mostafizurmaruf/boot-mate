function randomPassword() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  // 224 is a multiple of 56, so dropping higher bytes keeps every character equally likely.
  return [...crypto.getRandomValues(new Uint8Array(64))].filter((b) => b < 224).slice(0, 20).map((b) => chars[b % 56]).join('');
}

// Where each panel keeps the MySQL root password. `show` is a command to run on the server.
const ROOT_PASSWORD = {
  aapanel: { text: 'In aaPanel open Databases and click "Root password". Copy the password it shows. Do not change it.' },
  cloudpanel: { text: 'This prints the login. Copy the password of the root user.', show: 'clpctl db:show:master-credentials', host: '127.0.0.1' },
  hestiacp: { text: 'This prints the login. Copy the text between the quotes after PASSWORD=.', show: 'cat /usr/local/hestia/conf/mysql.conf' },
  vestacp: { text: 'This prints the login. Copy the text between the quotes after PASSWORD=.', show: 'cat /usr/local/vesta/conf/mysql.conf' },
  cyberpanel: { text: 'This prints the password.', show: 'cat /etc/cyberpanel/mysqlPassword' },
};

// Shown when MySQL refuses root: how to give BootMate the password the other panel has set.
function mysqlLoginGuide(s, server, retry) {
  const sudo = server.user === 'root' ? '' : 'sudo ';
  const from = ROOT_PASSWORD[s.panel?.key];
  const row = (text) => copyRow(h('code', { style: 'white-space:pre-wrap' }, text));
  const step = (title, ...body) => h('li', {}, h('h3', {}, title), ...body);
  const p = (...text) => h('p', {}, ...text);
  return h('div.card.guide', {},
    h('h3', {}, withIcon('key-round', 'MySQL needs its root password')),
    p(`${s.panel ? s.panel.name : 'Another panel, or someone before you,'} set a password for the MySQL root user, and BootMate does not know it. Save it once in a file that only BootMate uses. Run the commands on the server, in the Terminal tab.`),
    p('Safe on a live server: nothing is restarted, the MySQL password stays the same, and the files of your websites and other panels are not touched.'),
    h('ol', {},
      step('Find the MySQL root password',
        p(from ? from.text : `Look in the database settings of ${s.panel ? s.panel.name : 'the panel you use, or in the notes from when MySQL was installed'}.`),
        from?.show && row(sudo + from.show),
        !from?.show && s.panel && h('p', {}, h('a', { href: s.panel.url, target: '_blank', rel: 'noreferrer' }, `Open ${s.panel.name}`))),
      step('Save it on the server', row(`${sudo}mkdir -p -m 700 /root/.bootmate`), row(`${sudo}nano /root/.bootmate/.my.cnf`),
        p('Paste this and put your password between the quotes.'),
        row(`[client]\nuser=root\npassword="YOUR_ROOT_PASSWORD"${from?.host ? `\nhost=${from.host}` : ''}`),
        p('Press Ctrl+O and Enter to save, then Ctrl+X to close.')),
      step('Make it private and test it', row(`${sudo}chmod 600 /root/.bootmate/.my.cnf`), row(`${sudo}env HOME=/root/.bootmate mysql -e "SHOW DATABASES;"`),
        p('You should see a list of databases. "Access denied" means the password is wrong.')),
      step('Come back here', h('p', {}, h('button.primary', { onclick: (e) => busy(e.currentTarget, retry) }, withIcon('refresh-cw', 'Try again'))),
        h('p.muted', {}, `If you change the root password later, change it in this file too. To undo all of this: ${sudo}rm -r /root/.bootmate`))));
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

    if (s.denied) {
      list.replaceChildren(mysqlLoginGuide(s, server, async () => {
        await load();
        if (list.querySelector('.guide')) toast('MySQL still does not accept the password.');
      }));
      return;
    }
    list.replaceChildren(h('div.card', {},
      h('div.row.spread', {}, h('h3', {}, withIcon('list', 'Databases')), h('button.primary', { disabled: !on, onclick: () => create() }, withIcon('plus', 'Create database'))),
      !s.databases.length ? h('p.muted', { style: 'margin-top:8px' }, on ? 'No databases yet.' : s.engine ? 'Start the database server to see its databases.' : 'Install MySQL to create databases.')
        : h('div.scroll', {}, h('table', {},
          h('thead', {}, h('tr', {}, h('th', {}, 'Name'), h('th', {}, 'User'), h('th.num', {}, 'Tables'), h('th.num', {}, 'Size'), h('th', {}, ''))),
          h('tbody', {}, s.databases.map((d) => h('tr', {},
            h('td', {}, d.name), h('td', {}, d.users.join(', ') || 'none'), h('td.num', {}, d.tables), h('td.num', {}, bytes(d.size)),
            h('td', {}, h('div.row', { style: 'justify-content:flex-end;flex-wrap:nowrap' },
              h('button', { title: 'Download as .sql.gz', onclick: (e) => busy(e.currentTarget, () => download(d)) }, withIcon('download', 'Download')),
              h('button.danger', { onclick: () => remove(d) }, withIcon('trash-2', 'Delete')))))))))));
  }

  async function download(d) {
    const url = `${base}/databases/dump?name=${encodeURIComponent(d.name)}`;
    await api('GET', `${url}&check=1`);
    h('a', { href: `/api${url}`, download: '' }).click();
    toast(`Downloading ${d.name}. Your browser shows when it is done.`);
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
