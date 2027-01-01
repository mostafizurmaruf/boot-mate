# BootMate

A simple VPS control panel that runs on your own computer and manages your servers over SSH. There is no panel to install on the server, no extra port to open, and no account to create.

![Dashboard with live CPU, RAM, disk and network usage](docs/dashboard.png)

## Features

- **Dashboard**: live CPU, RAM, disk, load and network, with charts and the processes using the most memory
- **Files**: browse, edit, upload (drag and drop), download, rename and delete
- **Setup**: install Nginx, PHP and Certbot with a click, add websites, and turn on free SSL
- **Database**: install MySQL, create databases and users, download a database as `.sql.gz` in one click, and open phpMyAdmin privately through SSH
- **Preview**: see what an install, website, SSL or database action would do, with its exact commands, before anything changes
- **Other panels**: finds aaPanel, CloudPanel, HestiaCP, CyberPanel and others, shows their login address, and leaves their websites and software alone
- **Logs**: live Nginx, PHP, MySQL and system errors in one place
- **Terminal**: a full shell on the server in your browser, over the same SSH connection
- **Several servers**: switch between them from the sidebar
- **SSH key guide**: commands to copy if you have never made a key
- Light and dark mode, following your system

| Setup | Files | Database |
| --- | --- | --- |
| ![Setup screen](docs/setup.png) | ![File manager](docs/files.png) | ![Databases and phpMyAdmin](docs/database.png) |

## Quick start

You need Linux with `curl` or `wget`. If Node.js 20 or newer is missing, the start script downloads it into the project folder. Root is not needed.

```bash
git clone https://github.com/mostafizurmaruf/boot-mate.git
cd boot-mate
./start.sh
```

Your browser opens http://localhost:4500. Fill in your key name, user and VPS IP, or edit the SSH command at the bottom, then click **Connect**:

```
ssh -i ~/.ssh/bootmate root@1.2.3.4
```

On a fresh VPS, the dashboard lists what is missing and installs it when you click **Install**.

### Start it from any folder

Run this once, then just type `start`:

```bash
./start.sh --install
```

### Use another port

```bash
PORT=4600 ./start.sh
```

## Requirements

| | |
| --- | --- |
| Your computer | Linux, x64 or ARM64. On Alpine, install `nodejs` and `npm` first |
| Dashboard, Files | Any ordinary Linux server you can reach with an SSH key |
| Setup, Database | Ubuntu or Debian. Developed against Ubuntu 24.04 |
| Server user | root, or a user with passwordless `sudo`. **Files** always has that user's own permissions |

## Security

- The panel listens on `127.0.0.1` only and refuses requests from other websites. **Do not expose it to the internet: it has no login.**
- Your SSH key never leaves your computer. The app reads it to connect and never copies or saves it.
- Your server list is saved in your browser, with the key's path but not the key. A key passphrase stays in memory until you close the app.
- The server's host key is remembered on first connect. If it changes later, the panel refuses to connect.
- phpMyAdmin listens on the server's own `127.0.0.1` and opens through your SSH connection.

Deleting files or databases and clearing logs happens on the server and cannot be undone. The panel asks before each one. Commands you type in **Terminal** run at once, with no check. **Preview** only reads from the server; it does not run the action.

Found a security problem? Please message me on LinkedIn instead of opening a public issue.

## How it works

A small Node.js server on your computer keeps one SSH connection per VPS. Usage comes from `/proc`, files go over SFTP, and setup steps are ordinary `apt`, `nginx` and `systemctl` commands you can read in [`lib/setup.js`](lib/setup.js).

```
server.js     local web server and API
lib/          SSH, usage, files, setup, database, logs
public/       interface in plain HTML, CSS and JavaScript, with no build step
start.sh      gets what is missing and starts the app
```

Built with [Express](https://expressjs.com) and [ssh2](https://github.com/mscdex/ssh2).

## Contributing

Issues and pull requests are welcome. For a larger change, open an issue first so we can agree on it. Please try setup changes on a test VPS, not a live one.

## Author

**Mostafizur Rahman Maruf**

- GitHub: [@mostafizurmaruf](https://github.com/mostafizurmaruf)
- LinkedIn: [devmostafizurmaruf](https://www.linkedin.com/in/devmostafizurmaruf)

If this project helps you, a star on GitHub is appreciated.

## License

[MIT](LICENSE). Icons are from [Lucide](https://lucide.dev) ([ISC](public/icons-LICENSE.txt)) and the font is [Hanken Grotesk](https://github.com/marcologous/hanken-grotesk) ([OFL](public/fonts/LICENSE.txt)).
