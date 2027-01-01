// How to make an SSH key and put it on a VPS. Commands follow the key name and address typed at the top.
function sshGuide() {
  const updates = [];
  const ip = h('input', { type: 'text', placeholder: '1.2.3.4', autocomplete: 'off', spellcheck: false, 'aria-label': 'VPS IP address' });
  const keyName = h('input', { type: 'text', value: 'bootmate', autocomplete: 'off', spellcheck: false, 'aria-label': 'Key name' });
  const key = () => `~/.ssh/${/^\w[\w.-]*$/.test(keyName.value.trim()) ? keyName.value.trim() : 'bootmate'}`;
  const userName = h('input', { type: 'text', value: 'bootmate', autocomplete: 'off', spellcheck: false, 'aria-label': 'User' });
  const user = () => (/^[a-z_][a-z0-9_-]*$/.test(userName.value.trim()) ? userName.value.trim() : 'bootmate');
  const host = () => (/^[\w.:-]+$/.test(ip.value.trim()) ? ip.value.trim() : 'YOUR_VPS_IP');
  ip.oninput = keyName.oninput = userName.oninput = () => updates.forEach((f) => f());

  function command(make) {
    const code = h('code');
    const set = () => { code.textContent = make(host()); };
    updates.push(set);
    set();
    const copy = h('button', {
      'aria-label': 'Copy command',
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
  // The last command connects from here. It can be edited, for another port or key path.
  function connectRow() {
    const input = h('input', { type: 'text', autocomplete: 'off', spellcheck: false, 'aria-label': 'SSH command' });
    const set = () => { input.value = `ssh -i ${key()} ${user()}@${host()}`; };
    updates.push(set);
    set();
    const button = h('button.primary', { type: 'submit' }, 'Connect');
    return h('form.command', {
      onsubmit: (e) => {
        e.preventDefault();
        if (input.value.includes('YOUR_VPS_IP')) {
          toast('Type the VPS IP address first.');
          return ip.focus();
        }
        busy(button, () => connectTo(input.value));
      },
    }, input, button);
  }
  const step = (title, ...body) => h('li', {}, h('h3', {}, title), ...body);
  const p = (...text) => h('p', {}, ...text);

  return h('div.card.guide', {},
    h('h3', {}, withIcon('key-round', 'Log in to a VPS with an SSH key')),
    p('Run the first two commands in a terminal on this computer, then connect. You make the key once and can use it for every server.'),
    h('div.inputs', {}, h('label', {}, 'Key name', keyName), h('label', {}, 'User', userName), h('label', {}, 'VPS IP address', ip)),
    h('p.muted', {}, 'Filled into the commands below. The user must exist on the VPS: Google Cloud creates bootmate from the key. On most other providers, type root.'),
    h('ol', {},
      step('Create the key', command(() => `ssh-keygen -t ed25519 -f ${key()} -C ${user()}`),
        p('It asks for a passphrase. Press Enter twice for none, or type one for extra safety. If it asks "Overwrite (y/n)?", you already have this key: answer n and go to the next step.')),
      step('Copy the public key to your provider', command(() => `cat ${key()}.pub`),
        p('Copy the whole line it prints and paste it into the "SSH key" box on your provider\'s website when you create the VPS. It looks like this example:'),
        h('pre', {}, 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI...EXAMPLE...x7Qk bootmate'),
        p('Only share the file ending in .pub. Never give anyone the file without .pub.')),
      step('Connect', connectRow(),
        p('Click Connect to open this server here. You can edit the command if your server uses another port or key file.'))));
}

const GITHUB_MARK = 'M8 0c4.42 0 8 3.58 8 8a8.013 8.013 0 0 1-5.45 7.59c-.4.08-.55-.17-.55-.38 0-.27.01-1.13.01-2.2 0-.75-.25-1.23-.54-1.48 1.78-.2 3.65-.88 3.65-3.95 0-.88-.31-1.59-.82-2.15.08-.2.36-1.02-.08-2.12 0 0-.67-.22-2.2.82-.64-.18-1.32-.27-2-.27-.68 0-1.36.09-2 .27-1.53-1.03-2.2-.82-2.2-.82-.44 1.1-.16 1.92-.08 2.12-.51.56-.82 1.28-.82 2.15 0 3.06 1.86 3.75 3.64 3.95-.23.2-.44.55-.51 1.07-.46.21-1.61.55-2.33-.66-.15-.24-.6-.83-1.23-.82-.67.01-.27.38.01.53.34.19.73.9.82 1.13.16.45.68 1.31 2.69.94 0 .67.01 1.3.01 1.49 0 .21-.15.45-.55.38A7.995 7.995 0 0 1 0 8c0-4.42 3.58-8 8-8Z';

// Version and GitHub link, above the guide. Change them here.
const VERSION = '1.0.0';
const GITHUB = 'https://github.com/mostafizurmaruf/boot-mate';

function aboutBar() {
  return h('div.card.about', {},
    h('span.muted', {}, `BootMate ${VERSION}`),
    h('a.button', { href: GITHUB, target: '_blank', rel: 'noreferrer' },
      svg('svg', { class: 'icon solid', viewBox: '0 0 16 16', 'aria-hidden': 'true' }, svg('path', { d: GITHUB_MARK })), 'GitHub'));
}
