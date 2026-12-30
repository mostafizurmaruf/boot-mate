// Line chart with crosshair tooltip. series: [{ key, label, color }]
function lineChart({ title, ico, series, format, max }) {
  const H = 220;
  const pad = { l: 58, r: 12, t: 10, b: 24 };
  const root = svg('svg', { role: 'img', 'aria-label': title });
  const tip = h('div.tip', { hidden: true });
  const plot = h('div.plot', {}, root, tip);
  const latest = series.map(() => h('span', {}, ''));
  const tbody = h('tbody');
  const details = h('details', {}, h('summary', {}, 'Show as table'),
    h('div.scroll', {}, h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Time'), series.map((s) => h('th.num', {}, s.label)))), tbody)));
  details.ontoggle = draw;
  const el = h('div.card', {},
    h('div.row.spread', {}, h('h3', {}, withIcon(ico, title)),
      h('div.legend', {}, series.map((s, i) => h('span', {}, h('i', { style: `background:${s.color}` }), s.label + ' ', latest[i])))),
    plot, details);
  let data = [];
  let hover = null; // pointer x, kept across refreshes

  function niceMax(v) { // round up to 1, 2 or 4 times a power of 2, so byte ticks stay clean
    let m = 1024;
    while (m < v) m *= 2;
    return m;
  }

  function draw() {
    const W = plot.clientWidth;
    if (!W || !data.length) return;
    const top = max || niceMax(Math.max(...data.flatMap((d) => series.map((s) => d[s.key]))));
    const t0 = data[0].t;
    const t1 = Math.max(data.at(-1).t, t0 + 60000);
    const x = (t) => pad.l + ((t - t0) / (t1 - t0)) * (W - pad.l - pad.r);
    const y = (v) => H - pad.b - (v / top) * (H - pad.t - pad.b);
    root.setAttribute('viewBox', `0 0 ${W} ${H}`);
    root.replaceChildren();
    for (let i = 0; i <= 4; i++) {
      const v = (top * i) / 4;
      root.append(
        svg('line', { x1: pad.l, x2: W - pad.r, y1: y(v), y2: y(v), stroke: 'var(--line)' }),
        svg('text', { x: pad.l - 8, y: y(v) + 4, 'text-anchor': 'end' }, format(v)));
    }
    root.append(
      svg('text', { x: pad.l, y: H - 6 }, time(t0)),
      svg('text', { x: W - pad.r, y: H - 6, 'text-anchor': 'end' }, time(t1)));
    for (const s of series) {
      const pts = data.map((d) => `${x(d.t).toFixed(1)},${y(d[s.key]).toFixed(1)}`).join(' ');
      root.append(svg('polyline', { points: pts, fill: 'none', stroke: s.color, 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
    }
    const dot = (d, s) => svg('circle', { cx: x(d.t), cy: y(d[s.key]), r: 4, fill: s.color, stroke: 'var(--surface)', 'stroke-width': 2 });
    series.forEach((s, i) => {
      root.append(dot(data.at(-1), s));
      latest[i].textContent = format(data.at(-1)[s.key]);
    });

    tip.hidden = hover == null;
    if (hover != null) {
      const d = data.reduce((a, b) => (Math.abs(x(b.t) - hover) < Math.abs(x(a.t) - hover) ? b : a));
      const px = x(d.t);
      root.append(svg('line', { x1: px, x2: px, y1: pad.t, y2: H - pad.b, stroke: 'var(--text-2)' }), ...series.map((s) => dot(d, s)));
      tip.replaceChildren(h('div.muted', {}, time(d.t)), ...series.map((s) => h('div', {}, h('i', { style: `background:${s.color}` }), `${s.label} `, h('b', {}, format(d[s.key])))));
      tip.style.left = `${px > W / 2 ? px - tip.offsetWidth - 10 : px + 10}px`;
    }
    if (details.open) {
      tbody.replaceChildren(...data.slice(-20).reverse().map((d) => h('tr', {}, h('td', {}, time(d.t)), series.map((s) => h('td.num', {}, format(d[s.key]))))));
    }
  }
  plot.onpointermove = (e) => { hover = e.clientX - plot.getBoundingClientRect().left; draw(); };
  plot.onpointerleave = () => { hover = null; draw(); };
  new ResizeObserver(draw).observe(plot);
  return { el, update: (d) => { data = d; draw(); } };
}
