// Nginx / PHP installation, services and websites (Debian and Ubuntu).
const { run, quote, AppError } = require('./ssh');
const { PMA_PORT } = require('./database');
const panels = require('./panels');

const APT = `export DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=a
command -v apt-get >/dev/null || { echo "Only Ubuntu and Debian servers are supported."; exit 1; }
apt() { apt-get -y -o DPkg::Lock::Timeout=300 "$@"; }
`;

const PHP_PACKAGES = 'php-fpm php-cli php-mysql php-sqlite3 php-curl php-mbstring php-xml php-zip php-gd php-intl php-bcmath';

const ACTIONS = {
  'install-nginx': { title: 'Install Nginx', script: `${APT}
if ! dpkg -s nginx >/dev/null 2>&1 && ss -ltnH 'sport = :80' | grep -q .; then
  echo "Port 80 is already used by another web server (Apache, aaPanel, ...):"; ss -ltnpH 'sport = :80'
  echo "Nothing was installed. Stop or remove it first."; exit 1
fi
apt update && apt install nginx || exit 1
systemctl enable --now nginx || exit 1
if command -v ufw >/dev/null && ufw status | grep -q 'Status: active'; then ufw allow 'Nginx Full'; fi
nginx -v` },
  'install-php': { title: 'Install PHP', script: `${APT}
apt update && apt install ${PHP_PACKAGES} || exit 1
v=$(php -r 'echo PHP_MAJOR_VERSION.".".PHP_MINOR_VERSION;')
systemctl enable --now "php$v-fpm" || exit 1
php -v` },
  'install-certbot': { title: 'Install Certbot (SSL)', script: `${APT}
dpkg -s nginx >/dev/null 2>&1 || { echo "Install Nginx first."; exit 1; }
apt update && apt install certbot python3-certbot-nginx || exit 1
certbot --version` },
};

ACTIONS['install-mysql'] = { title: 'Install MySQL', script: `${APT}
if ! command -v mysqld >/dev/null && ! command -v mariadbd >/dev/null && ss -ltnH 'sport = :3306' | grep -q .; then
  echo "Port 3306 is already used by another database server. Nothing was installed."; exit 1
fi
apt update && apt install default-mysql-server || exit 1
if command -v mariadbd >/dev/null; then s=mariadb; else s=mysql; fi
systemctl enable --now $s || exit 1
mysql --version` };

// Listens on the server's own 127.0.0.1 only. The panel reaches it through SSH.
const PMA_CONF = `server {
    listen 127.0.0.1:${PMA_PORT};
    server_name _;
    root /usr/share/phpmyadmin;
    index index.php;
    absolute_redirect off;
    client_max_body_size 256m;

    location ~ ^/(setup|libraries|templates|vendor)/ {
        deny all;
    }
    location ~ \\.php$ {
        include snippets/fastcgi-php.conf;
        fastcgi_pass unix:__SOCK__;
        fastcgi_read_timeout 600;
        fastcgi_param PHP_VALUE "upload_max_filesize=256M\npost_max_size=256M";
    }
}
`;
ACTIONS['install-phpmyadmin'] = { title: 'Install phpMyAdmin', script: `${APT}
command -v nginx >/dev/null || ( ${ACTIONS['install-nginx'].script}
) || exit 1
ls /run/php/php[0-9]*-fpm.sock >/dev/null 2>&1 || ( ${ACTIONS['install-php'].script}
) || exit 1
echo 'phpmyadmin phpmyadmin/dbconfig-install boolean false' | debconf-set-selections
echo 'phpmyadmin phpmyadmin/reconfigure-webserver multiselect' | debconf-set-selections
apt update && apt install --no-install-recommends phpmyadmin || exit 1
sock=
for i in 1 2 3 4 5; do sock=$(ls /run/php/php[0-9]*-fpm.sock 2>/dev/null | sort -V | tail -1); [ -n "$sock" ] && break; sleep 1; done
[ -n "$sock" ] || { echo "PHP is not running. Start it in Setup, then try again."; exit 1; }
conf=${quote(PMA_CONF)}
file=/etc/nginx/conf.d/panel-phpmyadmin.conf
printf '%s' "\${conf//__SOCK__/$sock}" > $file
nginx -t || { rm -f $file; exit 1; }
if systemctl is-active nginx >/dev/null; then systemctl reload nginx; else systemctl start nginx; fi || exit 1
echo "phpMyAdmin is ready."` };

const STATUS = `export LC_ALL=C
installed() { dpkg-query -W -f='\${Status}' "$1" 2>/dev/null | grep -q 'ok installed'; }
state() { systemctl is-active "$1" 2>/dev/null | head -1; }
command -v apt-get >/dev/null && echo "apt=1"
if installed nginx; then echo "nginx=$(nginx -v 2>&1 | sed 's/.*nginx.//; s/ .*//')"; echo "nginxState=$(state nginx)"; fi
v=$(ls -d /etc/php/*/fpm 2>/dev/null | cut -d/ -f4 | sort -V | tail -1)
if [ -n "$v" ] && installed "php$v-fpm"; then echo "php=$v"; echo "phpState=$(state php$v-fpm)"; fi
installed python3-certbot-nginx && echo "certbot=$(dpkg-query -W -f='\${Version}' certbot | sed 's/-.*//')"
{ command -v mysqld || command -v mariadbd; } >/dev/null && echo "mysql=1"
[ -f /usr/share/phpmyadmin/index.php ] && [ -f /etc/nginx/conf.d/panel-phpmyadmin.conf ] && echo "pma=1"
for f in /etc/nginx/sites-enabled/*; do
  [ -f "$f" ] || continue
  root=$(grep -m1 -E '^[[:space:]]*root[[:space:]]' "$f" | sed -E 's/^[[:space:]]*root[[:space:]]+//; s/;.*//')
  names=$(grep -m1 -E '^[[:space:]]*server_name[[:space:]]' "$f" | sed -E 's/^[[:space:]]*server_name[[:space:]]+//; s/;.*//')
  ssl=0; grep -qE '^[[:space:]]*ssl_certificate[[:space:]]' "$f" && ssl=1
  php=0; grep -qE '^[[:space:]]*fastcgi_pass' "$f" && php=1
  printf 'site=%s\\t%s\\t%s\\t%s\\t%s\\n' "$(basename "$f")" "$names" "$root" "$ssl" "$php"
done
${panels.DETECT}true`;

// The dashboard only needs to know what is missing, so it accepts a recent answer.
const recent = new Map(); // server id -> { at, status }
async function cachedStatus(id) {
  const r = recent.get(id);
  return r && Date.now() - r.at < 10 * 60000 ? r.status : status(id);
}

async function status(id) {
  const r = await run(id, STATUS, { root: true, timeout: 30000, low: true });
  if (r.code !== 0) throw new AppError(502, r.err.trim() || 'Could not read server status');
  const s = { sites: [] };
  for (const line of r.out.split('\n')) {
    const i = line.indexOf('=');
    if (i < 0) continue;
    const key = line.slice(0, i);
    const value = line.slice(i + 1);
    if (key === 'site') {
      const [name, domains, root, ssl, php] = value.split('\t');
      s.sites.push({ name, domains, root, ssl: ssl === '1', php: php === '1' });
    } else if (key === 'panel') s.panel = panels.parse(id, value);
    else s[key] = value;
  }
  recent.set(id, { at: Date.now(), status: s });
  return s;
}

async function must(id, script) {
  const r = await run(id, script, { root: true, timeout: 60000 });
  if (r.code !== 0) throw new AppError(422, (r.err + r.out).trim() || 'The command failed');
  return (r.out + r.err).trim();
}

async function service(id, name, action) {
  if (!['start', 'stop', 'restart', 'reload'].includes(action)) throw new AppError(400, 'Unknown action');
  if (!['nginx', 'mysql', 'mariadb'].includes(name) && !/^php\d+\.\d+-fpm$/.test(name)) throw new AppError(400, 'Unknown service');
  const test = name === 'nginx' && action !== 'stop' ? 'nginx -t && ' : '';
  await must(id, `${test}systemctl ${action} ${name}`);
}

const DOMAIN = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/;
function parseDomains(input) {
  const domains = [...new Set(String(input || '').toLowerCase().split(/[\s,]+/).filter(Boolean))];
  const bad = domains.find((d) => !DOMAIN.test(d));
  if (!domains.length || bad) throw new AppError(400, bad ? `"${bad}" is not a valid domain` : 'Enter a domain');
  return domains;
}
// Config file names come back from the browser, so they are checked before use in a path.
function siteName(name) {
  if (typeof name !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(name)) throw new AppError(400, 'Invalid site name');
  return name;
}

function siteScript(input, php) {
  const domains = parseDomains(input);
  const name = domains[0];
  const root = `/var/www/${name}`;
  const conf = `server {
    listen 80;
    listen [::]:80;
    server_name ${domains.join(' ')};
    root ${root};
    index ${php ? 'index.php ' : ''}index.html;
    client_max_body_size 64m;

    location / {
        try_files $uri $uri/ ${php ? '/index.php?$query_string' : '=404'};
    }
${php ? `
    location ~ \\.php$ {
        include snippets/fastcgi-php.conf;
        fastcgi_pass unix:__SOCK__;
    }
` : ''}
    location ~ /\\.(?!well-known) {
        deny all;
    }
}
`;
  const page = `<!doctype html>\n<title>${name}</title>\n<h1>${name} is working</h1>\n${php ? '<p>PHP <?= PHP_VERSION ?></p>\n' : ''}`;
  const script = `
command -v nginx >/dev/null || { echo "Install Nginx first."; exit 1; }
avail=/etc/nginx/sites-available/${name}; enabled=/etc/nginx/sites-enabled/${name}
if [ -e "$avail" ] || [ -e "$enabled" ]; then echo "A site named ${name} already exists."; exit 1; fi
conf=${quote(conf)}
if [ ${php ? 1 : 0} = 1 ]; then
  sock=$(ls /run/php/php[0-9]*-fpm.sock 2>/dev/null | sort -V | tail -1)
  [ -n "$sock" ] || { echo "PHP is not running. Install or start PHP first."; exit 1; }
  conf=\${conf//__SOCK__/$sock}
fi
printf '%s\\n' "$conf" > "$avail" && ln -s "$avail" "$enabled" || exit 1
if ! out=$(nginx -t 2>&1); then rm -f "$enabled" "$avail"; echo "$out"; exit 1; fi
if [ ! -e ${root} ]; then
  mkdir -p ${root} && printf '%s' ${quote(page)} > ${root}/index.${php ? 'php' : 'html'}
  chown -R www-data:www-data ${root}
fi
systemctl reload nginx`;
  return { name, root, domains, script };
}
const addSite = async (id, input, php) => { await must(id, siteScript(input, php).script); };

function removeScript(name) {
  siteName(name);
  // Website files are kept; only the Nginx config goes, and it comes back if Nginx rejects the result.
  return `
avail=/etc/nginx/sites-available/${name}; enabled=/etc/nginx/sites-enabled/${name}
[ -e "$enabled" ] || [ -L "$enabled" ] || { echo "Site not found."; exit 1; }
tmp=$(mktemp -d); mv "$enabled" "$tmp/enabled"
if ! out=$(nginx -t 2>&1); then mv "$tmp/enabled" "$enabled"; echo "$out"; exit 1; fi
rm -f "$avail"; rm -rf "$tmp"; systemctl reload nginx`;
}
const removeSite = async (id, name) => { await must(id, removeScript(name)); };

// Long tasks keep running, and keep their output, even if the browser page is closed.
const jobs = new Map(); // server id -> job
function startJob(id, title, script) {
  if (jobs.get(id)?.running) throw new AppError(409, `Still running: ${jobs.get(id).title}`);
  const job = { title, output: '', running: true, ok: null };
  jobs.set(id, job);
  recent.delete(id);
  const decoder = new TextDecoder();
  run(id, script, { root: true, onData: (d) => { job.output = (job.output + decoder.decode(d, { stream: true })).slice(-200000); } })
    .then((r) => {
      job.ok = r.code === 0;
      if (r.code === -1) job.output += '\nThe connection was lost before this finished.';
    })
    .catch((e) => { job.ok = false; job.output += `\n${e.message}`; })
    .finally(() => { job.running = false; recent.delete(id); });
  return job;
}

const ORDER = ['install-nginx', 'install-php', 'install-mysql', 'install-certbot', 'install-phpmyadmin'];
function installScript(actions) {
  if (!Array.isArray(actions) || !actions.length || actions.some((a) => !ORDER.includes(a))) throw new AppError(400, 'Choose what to install');
  const list = ORDER.filter((a) => actions.includes(a)).map((a) => ACTIONS[a]);
  // Each part runs in a subshell, so its "exit 1" stops the ones after it as well.
  const script = list.map((a) => `echo; echo "=== ${a.title} ==="\n(\n${a.script}\n) || { echo; echo "${a.title} failed, so the rest was not installed."; exit 1; }`).join('\n');
  return { title: list.length === 1 ? list[0].title : 'Install server software', script };
}
function install(id, actions) {
  const { title, script } = installScript(actions);
  return startJob(id, title, script);
}

function sslScript(name, domainsInput, email) {
  siteName(name);
  const domains = parseDomains(domainsInput);
  if (email && !/^[^\s@'"]+@[^\s@'"]+\.[^\s@'"]+$/.test(email)) throw new AppError(400, 'Invalid email');
  const contact = email ? `-m ${quote(email)}` : '--register-unsafely-without-email';
  return { domains, script: `
command -v certbot >/dev/null || { echo "Install Certbot first."; exit 1; }
certbot --nginx --non-interactive --agree-tos --redirect ${contact} --cert-name ${domains[0]} ${domains.map((d) => `-d ${d}`).join(' ')}` };
}
const ssl = (id, name, domains, email) => startJob(id, `SSL for ${name}`, sslScript(name, domains, email).script);

// Previews: the same scripts as above, returned instead of run, plus read-only checks on the server.
// Nothing below may change the server. apt-get -s only simulates, and its cache files are turned off.
const CHECKS = `export LC_ALL=C DEBIAN_FRONTEND=noninteractive
note() { echo "note=$*"; }
problem() { echo "problem=$*"; }
`;
const INSTALL_CHECKS = `${CHECKS}
command -v apt-get >/dev/null || { problem "Only Ubuntu and Debian servers are supported."; exit 0; }
pkgs= bare=
want() { pkgs="$pkgs $*"; }
simulate() { # one run for everything, since apt needs seconds to read its lists
  if out=$(apt-get -s -y -o Dir::Cache::pkgcache= -o Dir::Cache::srcpkgcache= install "$@" 2>&1); then printf '%s\\n' "$out" | grep -E '^(Inst|Remv) '
  else note "The package list is not known yet: $(printf '%s\\n' "$out" | grep -m1 '^E:')"; fi
}
plan_nginx() {
  if ! dpkg -s nginx >/dev/null 2>&1 && ss -ltnH 'sport = :80' | grep -q .; then problem "Port 80 is already used by another web server. Nginx would not be installed."; fi
  want nginx
  note "Nginx is started now and on every boot."
  if command -v ufw >/dev/null && ufw status | grep -q 'Status: active'; then note "The firewall (ufw) is opened for Nginx, ports 80 and 443."; fi
}
plan_php() {
  want ${PHP_PACKAGES}
  note "PHP-FPM is started now and on every boot."
}
`;
const PLANS = {
  'install-nginx': () => 'plan_nginx',
  'install-php': () => 'plan_php',
  'install-mysql': () => `if ! command -v mysqld >/dev/null && ! command -v mariadbd >/dev/null && ss -ltnH 'sport = :3306' | grep -q .; then problem "Port 3306 is already used by another database server. MySQL would not be installed."; fi
want default-mysql-server
note "The database server is started now and on every boot."`,
  'install-certbot': (actions) => `${actions.includes('install-nginx') ? '' : 'dpkg -s nginx >/dev/null 2>&1 || problem "Certbot needs Nginx. Install Nginx first."\n'}want certbot python3-certbot-nginx`,
  'install-phpmyadmin': () => `command -v nginx >/dev/null || plan_nginx
ls /run/php/php[0-9]*-fpm.sock >/dev/null 2>&1 || plan_php
bare=phpmyadmin
note "/etc/nginx/conf.d/panel-phpmyadmin.conf is written and Nginx is reloaded. phpMyAdmin listens on the server's own 127.0.0.1:${PMA_PORT} only."`,
};

async function check(id, script, commands) {
  const r = await run(id, script, { root: true, timeout: 60000, low: true });
  if (r.code !== 0) throw new AppError(502, r.err.trim() || 'Could not check the server');
  const found = { notes: new Set(), problems: new Set(), packages: new Map() };
  for (const line of r.out.split('\n')) {
    const [, key, value] = line.match(/^(note|problem)=(.*)$/) || [];
    if (key) found[`${key}s`].add(value);
    // Inst name [installed version] (new version source [arch])
    const [, type, name, old, version] = line.match(/^(Inst|Remv) (\S+)(?: \[([^\]]*)\])?(?: \((\S+))?/) || [];
    if (type) found.packages.set(name, { name, version: version || old, change: type === 'Remv' ? 'remove' : old ? 'upgrade' : 'install' });
  }
  return { notes: [...found.notes], problems: [...found.problems], packages: [...found.packages.values()], commands: commands.trim() };
}

const previews = {
  async install(id, { actions }) {
    const { script } = installScript(actions);
    const plan = ORDER.filter((a) => actions.includes(a)).map((a) => PLANS[a](actions)).join('\n');
    const result = await check(id, `${INSTALL_CHECKS}${plan}
[ -z "$pkgs" ] || simulate $pkgs
[ -z "$bare" ] || simulate --no-install-recommends $pkgs $bare
true`, script);
    if (!result.problems.length) result.notes.push('The real install runs "apt update" first, so versions can differ a little from this list.');
    return result;
  },
  site(id, { domains, php }) {
    const s = siteScript(domains, !!php);
    return check(id, `${CHECKS}
command -v nginx >/dev/null || problem "Install Nginx first."
if [ -e /etc/nginx/sites-available/${s.name} ] || [ -e /etc/nginx/sites-enabled/${s.name} ]; then problem "A site named ${s.name} already exists."; fi
note "/etc/nginx/sites-available/${s.name} is created and linked in sites-enabled, for ${s.domains.join(', ')}."
if [ ${php ? 1 : 0} = 1 ]; then
  sock=$(ls /run/php/php[0-9]*-fpm.sock 2>/dev/null | sort -V | tail -1)
  if [ -n "$sock" ]; then note "PHP runs through $sock."; else problem "PHP is not running. Install or start PHP first."; fi
fi
if [ -e ${s.root} ]; then note "${s.root} already exists and is left as it is."; else note "${s.root} is created with a test page."; fi
note "Nginx tests the new config and is reloaded. If the test fails, the config is removed again."`, s.script);
  },
  'site-delete'(id, { name }) {
    const script = removeScript(name);
    return check(id, `${CHECKS}
avail=/etc/nginx/sites-available/${name}; enabled=/etc/nginx/sites-enabled/${name}
[ -e "$enabled" ] || [ -L "$enabled" ] || { problem "Site not found."; exit 0; }
note "$enabled is deleted."
if [ -e "$avail" ]; then note "$avail is deleted."; fi
root=$(grep -m1 -E '^[[:space:]]*root[[:space:]]' "$enabled" 2>/dev/null | sed -E 's/^[[:space:]]*root[[:space:]]+//; s/;.*//')
if [ -n "$root" ]; then note "The website files in $root are kept."; fi
note "Nginx tests the remaining config and is reloaded. If the test fails, the site is put back."`, script);
  },
  ssl(id, { name, domains, email }) {
    const s = sslScript(name, domains, email);
    return check(id, `${CHECKS}
command -v certbot >/dev/null || problem "Install Certbot first."
for d in ${s.domains.join(' ')}; do
  ip=$(getent ahosts "$d" | awk '!seen[$1]++ { printf "%s%s", sep, $1; sep = ", " }')
  if [ -n "$ip" ]; then note "$d points to $ip. Check that this is your server."; else problem "$d does not point to any address yet."; fi
done
note "Let's Encrypt is asked for a certificate. This preview does not contact it, so the real request can still be refused."
note "Certbot edits the site's Nginx config to use the certificate and to send http visitors to https."`, s.script);
  },
};

// Another control panel on the server owns its software and websites, so these stop there.
const unlessManaged = (fn) => async (id, ...args) => { await panels.refuse(id); return fn(id, ...args); };
for (const key of Object.keys(previews)) previews[key] = unlessManaged(previews[key]);

module.exports = {
  previews, status, cachedStatus, service,
  install: unlessManaged(install), addSite: unlessManaged(addSite), removeSite: unlessManaged(removeSite), ssl: unlessManaged(ssl),
  job: (id) => jobs.get(id) || null,
};
