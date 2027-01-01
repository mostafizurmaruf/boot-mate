// Other control panels (aaPanel, CloudPanel, ...) that already manage a server.
// Each one has its own Nginx, PHP and site configs, so BootMate must not install or change those there.
const { run, AppError } = require('./ssh');
const store = require('./store');

const NAMES = {
  aapanel: 'aaPanel', cloudpanel: 'CloudPanel', hestiacp: 'HestiaCP', vestacp: 'VestaCP', cyberpanel: 'CyberPanel',
  cpanel: 'cPanel', plesk: 'Plesk', directadmin: 'DirectAdmin',
};

// Prints "panel=key<TAB>scheme<TAB>port<TAB>path" for the first panel found. Reads only.
const DETECT = `
panel() { printf 'panel=%s\\t%s\\t%s\\t%s\\n' "$1" "$2" "$3" "$4"; }
first() { head -1 "$1" 2>/dev/null | tr -d '[:space:]'; }
listen() { grep -m1 -E '^[[:space:]]*listen[[:space:]]' "$1" 2>/dev/null | grep -oE '[0-9]+( ssl)?;' | grep -oE '[0-9]+'; }
if [ -d /www/server/panel/class ]; then
  s=http; [ -f /www/server/panel/data/ssl.pl ] && s=https
  panel aapanel $s "$(first /www/server/panel/data/port.pl)" "$(first /www/server/panel/data/admin_path.pl)"
elif [ -e /usr/bin/clpctl ] || [ -d /home/clp/htdocs ]; then panel cloudpanel https 8443
elif [ -d /usr/local/hestia/bin ]; then panel hestiacp https "$(listen /usr/local/hestia/nginx/conf/nginx.conf)"
elif [ -d /usr/local/vesta/bin ]; then panel vestacp https "$(listen /usr/local/vesta/nginx/conf/nginx.conf)"
elif [ -d /usr/local/CyberCP ]; then panel cyberpanel https "$(first /usr/local/lscp/conf/bind.conf | grep -oE '[0-9]+$')"
elif [ -x /usr/local/cpanel/cpanel ]; then panel cpanel https 2087
elif [ -d /usr/local/psa/admin ]; then panel plesk https 8443
elif [ -x /usr/local/directadmin/directadmin ]; then
  c=/usr/local/directadmin/conf/directadmin.conf; s=http; grep -qiE '^ssl=(1|yes)' $c 2>/dev/null && s=https
  panel directadmin $s "$(sed -n 's/^port=//p' $c 2>/dev/null | head -1)"
fi
`;
const PORTS = { aapanel: '8888', hestiacp: '8083', vestacp: '8083', cyberpanel: '8090', directadmin: '2222' }; // when the config does not say

function parse(id, value) {
  const [key, scheme, port, path = ''] = value.split('\t');
  if (!Object.hasOwn(NAMES, key)) return undefined;
  const { host } = store.get(id);
  const number = /^\d{1,5}$/.test(port) ? port : PORTS[key];
  return {
    key, name: NAMES[key], port: number,
    url: `${scheme === 'http' ? 'http' : 'https'}://${host.includes(':') ? `[${host}]` : host}:${number}${/^\/[\w./~-]*$/.test(path) ? path : '/'}`,
  };
}

// Called before every change that belongs to the other panel.
async function refuse(id) {
  const r = await run(id, `${DETECT}true`, { root: true, timeout: 30000 });
  if (r.code !== 0) throw new AppError(502, r.err.trim() || 'Could not check the server');
  const line = r.out.split('\n').find((l) => l.startsWith('panel='));
  const panel = line && parse(id, line.slice(6));
  if (panel) throw new AppError(409, `${panel.name} manages this server. Log in there to do this: ${panel.url}`);
}

module.exports = { DETECT, parse, refuse };
