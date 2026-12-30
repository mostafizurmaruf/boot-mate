// Output of a long task on the server. Buttons marked data-job are disabled while one runs.
function jobPanel(view, server, alive, onDone) {
  const url = `/servers/${server.id}`;
  const title = h('h3');
  const out = h('pre', { tabIndex: 0 });
  const panel = {
    el: h('div.card', { hidden: true }, title, out),
    running: false,
    async watch() {
      for (;;) {
        let job;
        try { job = await api('GET', `${url}/job`); } catch (e) { toast(e.message); return; }
        if (!alive() || !job) return;
        const finished = panel.running && !job.running;
        panel.running = job.running;
        panel.el.hidden = false;
        title.textContent = `${job.title}: ${job.running ? 'working...' : job.ok ? 'done' : 'failed'}`;
        const atEnd = out.scrollTop + out.clientHeight >= out.scrollHeight - 20;
        out.textContent = job.output || 'Starting...';
        if (atEnd) out.scrollTop = out.scrollHeight;
        view.querySelectorAll('[data-job]').forEach((b) => { b.disabled = panel.running || b.dataset.job === 'blocked'; });
        if (finished && !job.ok) noteError(`${job.title} failed: ${job.output.trim().split('\n').slice(-3).join(' ')}`);
        if (finished) onDone(job);
        if (!panel.running) return;
        await new Promise((r) => setTimeout(r, 1000));
      }
    },
    async start(path, body) {
      await api('POST', url + path, body);
      panel.running = true;
      panel.watch();
    },
  };
  return panel;
}
