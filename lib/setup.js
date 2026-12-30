// Nginx / PHP installation, services and websites (Debian and Ubuntu).
const { run, quote, AppError } = require('./ssh');
const { PMA_PORT } = require('./database');

const APT = `export DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=a
command -v apt-get >/dev/null || { echo "Only Ubuntu and Debian servers are supported."; exit 1; }
apt() { apt-get -y -o DPkg::Lock::Timeout=300 "$@"; }
`;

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
apt update && apt install php-fpm php-cli php-mysql php-sqlite3 php-curl php-mbstring php-xml php-zip php-gd php-intl php-bcmath || exit 1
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
done; true`;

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
    } else s[key] = value;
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

async function addSite(id, input, php) {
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
  await must(id, `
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
systemctl reload nginx`);
}

async function removeSite(id, name) {
  siteName(name);
  // Website files are kept; only the Nginx config goes, and it comes back if Nginx rejects the result.
  await must(id, `
avail=/etc/nginx/sites-available/${name}; enabled=/etc/nginx/sites-enabled/${name}
[ -e "$enabled" ] || [ -L "$enabled" ] || { echo "Site not found."; exit 1; }
tmp=$(mktemp -d); mv "$enabled" "$tmp/enabled"
if ! out=$(nginx -t 2>&1); then mv "$tmp/enabled" "$enabled"; echo "$out"; exit 1; fi
rm -f "$avail"; rm -rf "$tmp"; systemctl reload nginx`);
}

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
function install(id, actions) {
  if (!Array.isArray(actions) || !actions.length || actions.some((a) => !ORDER.includes(a))) throw new AppError(400, 'Choose what to install');
  const list = ORDER.filter((a) => actions.includes(a)).map((a) => ACTIONS[a]);
  // Each part runs in a subshell, so its "exit 1" stops the ones after it as well.
  const script = list.map((a) => `echo; echo "=== ${a.title} ==="\n(\n${a.script}\n) || { echo; echo "${a.title} failed, so the rest was not installed."; exit 1; }`).join('\n');
  return startJob(id, list.length === 1 ? list[0].title : 'Install server software', script);
}

function ssl(id, name, domainsInput, email) {
  siteName(name);
  const domains = parseDomains(domainsInput);
  if (email && !/^[^\s@'"]+@[^\s@'"]+\.[^\s@'"]+$/.test(email)) throw new AppError(400, 'Invalid email');
  const contact = email ? `-m ${quote(email)}` : '--register-unsafely-without-email';
  return startJob(id, `SSL for ${name}`, `
command -v certbot >/dev/null || { echo "Install Certbot first."; exit 1; }
certbot --nginx --non-interactive --agree-tos --redirect ${contact} --cert-name ${domains[0]} ${domains.map((d) => `-d ${d}`).join(' ')}`);
}

module.exports = { status, cachedStatus, install, service, addSite, removeSite, ssl, job: (id) => jobs.get(id) || null };
