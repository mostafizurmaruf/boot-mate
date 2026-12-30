// Servers this run of the panel knows about. Memory only: the saved list lives in the browser.
const crypto = require('crypto');

const servers = new Map();

module.exports = {
  get: (id) => servers.get(id),
  add(data) {
    const server = { id: crypto.randomUUID(), ...data };
    servers.set(server.id, server);
    return server;
  },
  update: (id, patch) => Object.assign(servers.get(id), patch),
  remove: (id) => servers.delete(id),
};
