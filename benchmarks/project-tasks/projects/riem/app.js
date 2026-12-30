(function () {
  'use strict';
  const Z = window.Zeta;
  const $ = id => document.getElementById(id);
  const BLUE = 'var(--series-1)', ORANGE = 'var(--series-2)';
  const number = (v, digits = 0) => (Object.is(v, -0) || Math.abs(v) < 0.5 * 10 ** -digits ? 0 : v).toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits }).replace('-', '−');

  // ---- A small line chart ----

  const NS = 'http://www.w3.org/2000/svg';
  function draw(parent, tag, attributes, text) {
    const el = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attributes)) el.setAttribute(k, v);
    if (text !== undefined) el.textContent = text;
    parent.append(el);
    return el;
  }
  function ticks(min, max, count) {
    const raw = (max - min) / count, base = 10 ** Math.floor(Math.log10(raw));
    const step = [1, 2, 5, 10].map(m => m * base).find(s => s >= raw);
    const out = [];
    for (let i = Math.ceil(min / step - 1e-9); i * step <= max + step * 1e-9; i++) out.push(i * step);
    return { values: out, digits: Math.max(0, -Math.floor(Math.log10(step) + 1e-9)) };
  }

  /**
   * options: { x: [min, max], y: [min, max], xLog, equal, height, label, xName, series: [{ name, color, points }],
   *            dots: [{ x, y, color }], hover(x) -> { x, title, rows: [{ color, value, name }] } }
   */
  function chart(id, options) {
    const box = $(id);
    const width = Math.max(260, box.clientWidth);
    const height = options.height ?? 340;
    const pad = { left: 52, right: 12, top: 10, bottom: 42 };
    const w = width - pad.left - pad.right, h = height - pad.top - pad.bottom;
    let [x0, x1] = options.x, [y0, y1] = options.y;
    if (options.equal) { // One unit is the same length on both axes, so that shapes aren't stretched.
      const unit = Math.max((x1 - x0) / w, (y1 - y0) / h), cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
      [x0, x1, y0, y1] = [cx - unit * w / 2, cx + unit * w / 2, cy - unit * h / 2, cy + unit * h / 2];
    }
    const f = options.xLog ? Math.log : v => v, inverse = options.xLog ? Math.exp : v => v;
    const X = v => pad.left + ((f(v) - f(x0)) / (f(x1) - f(x0))) * w;
    const Y = v => pad.top + h - ((v - y0) / (y1 - y0)) * h;

    box.replaceChildren();
    if (options.series.length > 1) {
      const legend = document.createElement('div');
      legend.className = 'legend';
      for (const s of options.series) {
        const item = document.createElement('span'), key = document.createElement('span');
        key.className = 'key';
        key.style.borderColor = s.color;
        item.append(key, s.name);
        legend.append(item);
      }
      box.append(legend);
    }
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', options.label);
    box.append(svg);

    const yt = ticks(y0, y1, 5);
    for (const v of yt.values) {
      draw(svg, 'line', { x1: pad.left, x2: pad.left + w, y1: Y(v), y2: Y(v), class: Math.abs(v) < 1e-9 ? 'axis' : 'grid' });
      draw(svg, 'text', { x: pad.left - 8, y: Y(v) + 4, 'text-anchor': 'end' }, number(v, yt.digits));
    }
    const xt = options.xLog
      ? { values: Array.from({ length: 9 }, (_, i) => 10 ** i).filter(v => v >= x0 * 0.999 && v <= x1 * 1.001), digits: 0 }
      : ticks(x0, x1, Math.min(8, Math.floor(w / 55)));
    if (options.xLog && w / xt.values.length < 70) xt.values = xt.values.filter((_, i) => (xt.values.length - 1 - i) % 2 === 0); // Avoids overlapping labels.
    for (const v of xt.values) {
      if (options.equal) draw(svg, 'line', { x1: X(v), x2: X(v), y1: pad.top, y2: pad.top + h, class: Math.abs(v) < 1e-9 ? 'axis' : 'grid' });
      const last = X(v) > width - 24;
      draw(svg, 'text', { x: last ? width : X(v), y: pad.top + h + 18, 'text-anchor': last ? 'end' : 'middle' }, number(v, xt.digits));
    }
    draw(svg, 'text', { x: pad.left + w / 2, y: height - 4, 'text-anchor': 'middle' }, options.xName);

    const clip = `${id}-clip`;
    draw(draw(svg, 'clipPath', { id: clip }), 'rect', { x: pad.left, y: pad.top - 2, width: w, height: h + 4 });
    for (const s of options.series) {
      draw(svg, 'path', { 'clip-path': `url(#${clip})`, style: `stroke: ${s.color}`, d: s.points.map(([x, y], i) => `${i ? 'L' : 'M'}${X(x).toFixed(2)} ${Y(y).toFixed(2)}`).join('') });
    }
    for (const d of options.dots ?? []) draw(svg, 'circle', { cx: X(d.x), cy: Y(d.y), r: 5, class: 'dot', style: `fill: ${d.color}` });

    if (!options.hover) return;
    const cross = draw(svg, 'line', { y1: pad.top, y2: pad.top + h, class: 'cross', visibility: 'hidden' });
    svg.addEventListener('pointermove', e => {
      const r = svg.getBoundingClientRect();
      const px = ((e.clientX - r.left) / r.width) * width;
      if (px < pad.left || px > pad.left + w) return hide();
      const info = options.hover(inverse(f(x0) + ((px - pad.left) / w) * (f(x1) - f(x0))));
      cross.setAttribute('x1', X(info.x));
      cross.setAttribute('x2', X(info.x));
      cross.setAttribute('visibility', 'visible');
      showTooltip(e, info);
    });
    const hide = () => { cross.setAttribute('visibility', 'hidden'); $('tooltip').hidden = true; };
    svg.addEventListener('pointerleave', hide);
  }

  function showTooltip(e, info) {
    const tip = $('tooltip');
    tip.replaceChildren(info.title);
    for (const row of info.rows) {
      const line = document.createElement('div'), key = document.createElement('span'), value = document.createElement('b');
      key.className = 'key';
      key.style.borderColor = row.color;
      value.textContent = row.value;
      line.append(key, value, row.name);
      tip.append(line);
    }
    tip.hidden = false;
    const left = e.clientX + 16 + tip.offsetWidth > innerWidth ? e.clientX - 16 - tip.offsetWidth : e.clientX + 16;
    tip.style.left = `${Math.max(4, left)}px`;
    tip.style.top = `${Math.max(4, Math.min(e.clientY - 20, innerHeight - tip.offsetHeight - 4))}px`;
  }

  /** Index of the last item whose key is at most x, or -1. The list must be sorted. */
  function lastAtMost(list, x, key = v => v) {
    let lo = 0, hi = list.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (key(list[mid]) <= x) lo = mid + 1; else hi = mid; }
    return lo - 1;
  }
  const range = (from, to, count) => Array.from({ length: count + 1 }, (_, i) => from + ((to - from) * i) / count);

  // ---- Shared data ----

  const MAX_X = 1e6, T_MAX = 60;
  const primes = Z.primesUpTo(1e5);
  const zeros = Z.findZeros(237); // The first 100.
  const steps = Z.psiSteps(MAX_X);
  const psi = x => { const i = lastAtMost(steps, x, s => s[0]); return i < 0 ? 0 : steps[i][1]; };

  // ---- 1. Primes ----

  function drawPrimes() {
    const n = Math.round(10 ** Number($('n').value));
    const count = lastAtMost(primes, n) + 1;
    const stairs = [[0, 0]];
    for (let i = 0; i < count; i++) stairs.push([primes[i], i], [primes[i], i + 1]);
    stairs.push([n, count]);
    const li = Z.Li(n);
    $('n-out').textContent = number(n);
    chart('chart-primes', {
      x: [0, n], y: [0, Math.max(count, li) * 1.05], xName: 'x', label: `Primes up to ${n} compared with the smooth curve Li(x)`,
      series: [
        { name: 'Primes up to x', color: BLUE, points: stairs },
        { name: 'Smooth estimate Li(x)', color: ORANGE, points: range(2, n, 200).map(x => [x, Z.Li(x)]) },
      ],
      hover: v => {
        const x = Math.max(2, Math.round(v));
        return { x, title: `x = ${number(x)}`, rows: [
          { color: BLUE, value: number(lastAtMost(primes, x) + 1), name: 'primes' },
          { color: ORANGE, value: number(Z.Li(x), 1), name: 'Li(x)' }] };
      },
    });
    $('primes-out').textContent = `Up to ${number(n)} there are ${number(count)} primes. The smooth estimate is ${number(li, 1)}, off by ${number(Math.abs(li - count) / count * 100, 1)}%.`;
  }

  // ---- 2. Sum and product ----

  for (const n of [10, 100, 1000, 10000]) {
    let sum = 0, product = 1;
    for (let i = n; i >= 1; i--) sum += 1 / (i * i);
    for (const p of primes) { if (p > n) break; product /= 1 - 1 / (p * p); }
    const row = $('euler').tBodies[0].insertRow();
    for (const text of [number(n), number(sum, 6), number(product, 6)]) row.insertCell().textContent = text;
  }

  // ---- 3. Looking for zeros ----

  let path = [], pathSigma;
  function drawZeros() {
    const sigma = Number($('sigma').value), t = Number($('t').value);
    if (sigma !== pathSigma) {
      path = range(0, T_MAX, 1200).map(u => [u, ...Z.zeta(sigma, u)]);
      pathSigma = sigma;
    }
    const seen = path.slice(0, lastAtMost(path, t + 1e-9, p => p[0]) + 1);
    const [, re, im] = seen.at(-1);
    const size = p => Math.hypot(p[1], p[2]);
    $('sigma-out').textContent = number(sigma, 2);
    $('t-out').textContent = number(t, 1);
    chart('chart-path', {
      x: [-2.2, 4.2], y: [-3.2, 3.2], equal: true, height: 360, xName: 'Real part', label: `Path of zeta for sigma ${sigma} and t from 0 to ${t}`,
      series: [{ name: 'ζ', color: BLUE, points: seen.map(p => [p[1], p[2]]) }],
      dots: [{ x: 0, y: 0, color: 'var(--ink)' }, { x: re, y: im, color: BLUE }],
    });
    chart('chart-size', {
      x: [0, T_MAX], y: [0, 5], height: 360, xName: 't', label: `Size of zeta for sigma ${sigma} and t from 0 to ${t}`,
      series: [{ name: '|ζ|', color: BLUE, points: seen.map(p => [p[0], size(p)]) }],
      dots: sigma === 0.5 ? zeros.filter(z => z <= t).map(z => ({ x: z, y: 0, color: ORANGE })) : [],
      hover: v => {
        const p = seen[Math.max(0, lastAtMost(seen, v, q => q[0]))];
        return { x: p[0], title: `t = ${number(p[0], 2)}`, rows: [{ color: BLUE, value: number(size(p), 3), name: '|ζ|' }] };
      },
    });
    const found = zeros.filter(z => z <= t);
    const later = seen.filter(p => p[0] >= 5);
    $('zeros-out').textContent = sigma === 0.5
      ? found.length ? `${found.length} ${found.length === 1 ? 'zero' : 'zeros'} so far, at t = ${found.slice(0, 6).map(z => number(z, 3)).join(', ')}${found.length > 6 ? ', …' : '.'}` : 'No zeros yet. The first is at t = 14.135.'
      : later.length ? `No zeros here. The closest the path gets to the origin after t = 5 is ${number(Math.min(...later.map(size)), 3)}.` : 'No zeros here.';
  }

  let frame;
  function stop() { cancelAnimationFrame(frame); frame = undefined; $('play').textContent = 'Play'; }
  $('play').addEventListener('click', () => {
    if (frame !== undefined) return stop();
    const slider = $('t');
    let from = Number(slider.value) >= T_MAX ? 1 : Number(slider.value), start;
    $('play').textContent = 'Pause';
    const tick = now => {
      start ??= now;
      const t = Math.min(T_MAX, from + ((now - start) / 1000) * 5);
      slider.value = t;
      drawZeros();
      if (t >= T_MAX) stop(); else frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
  });
  $('half').addEventListener('click', () => { $('sigma').value = 0.5; drawZeros(); });

  // ---- 4. Rebuilding the staircase ----

  function drawPsi() {
    const k = Number($('k').value), used = zeros.slice(0, k), limit = 50;
    const stairs = [[1.5, 0]];
    for (const [x, value] of steps) { if (x > limit) break; stairs.push([x, stairs.at(-1)[1]], [x, value]); }
    stairs.push([limit, stairs.at(-1)[1]]);
    $('k-out').textContent = k;
    chart('chart-psi', {
      x: [0, limit], y: [0, 55], xName: 'x', label: `Chebyshev's psi compared with its reconstruction from ${k} zeros`,
      series: [
        { name: 'ψ(x), from the primes', color: BLUE, points: stairs },
        { name: `Rebuilt from ${k} ${k === 1 ? 'zero' : 'zeros'}`, color: ORANGE, points: range(1.5, limit, 1200).map(x => [x, Z.psiFromZeros(x, used)]) },
      ],
      hover: v => {
        const x = Math.max(1.5, v);
        return { x, title: `x = ${number(x, 1)}`, rows: [
          { color: BLUE, value: number(psi(x), 2), name: 'from primes' },
          { color: ORANGE, value: number(Z.psiFromZeros(x, used), 2), name: 'from zeros' }] };
      },
    });
    const samples = range(2.5, limit - 0.5, limit - 3);
    const error = samples.reduce((sum, x) => sum + Math.abs(Z.psiFromZeros(x, used) - psi(x)), 0) / samples.length;
    $('psi-out').textContent = `Halfway between whole numbers, the rebuilt curve is off by ${number(error, 2)} on average.`;
  }

  // ---- 5. A zero off the line ----

  const errorX = range(Math.log(10), Math.log(MAX_X), 2400).map(Math.exp);
  const realError = errorX.map(x => (psi(x) - x) / Math.sqrt(x));
  function drawError() {
    const sigma = Number($('fake').value), gamma = zeros[0];
    // At one half, sigma and 1 - sigma are the same zero, so the change must be nothing.
    const change = x => sigma === 0.5 ? 0 : (Z.zeroWave(x, 0.5, gamma) - Z.zeroWave(x, sigma, gamma) - Z.zeroWave(x, 1 - sigma, gamma)) / Math.sqrt(x);
    const pretend = errorX.map((x, i) => realError[i] + change(x));
    const largest = values => Math.max(...values.map(Math.abs));
    const top = Math.max(2, largest(pretend) * 1.08);
    $('fake-out').textContent = number(sigma, 2);
    chart('chart-error', {
      x: [10, MAX_X], xLog: true, y: [-top, top], xName: 'x (logarithmic scale)', label: `Error in the prime count divided by root x, real and with a zero moved to ${sigma}`,
      series: [
        { name: `Pretend: first zero at σ = ${number(sigma, 2)}`, color: ORANGE, points: errorX.map((x, i) => [x, pretend[i]]) },
        { name: 'Real error', color: BLUE, points: errorX.map((x, i) => [x, realError[i]]) },
      ],
      hover: v => {
        const i = Math.max(0, lastAtMost(errorX, v));
        return { x: errorX[i], title: `x = ${number(errorX[i])}`, rows: [
          { color: BLUE, value: number(realError[i], 2), name: 'real' },
          { color: ORANGE, value: number(pretend[i], 2), name: 'pretend' }] };
      },
    });
    $('error-out').textContent = sigma === 0.5
      ? `With the zero on the line, the two match. Up to a million, the plotted error peaks at ${number(largest(realError), 2)} × √x.`
      : `Up to a million, the real error plotted here peaks at ${number(largest(realError), 2)} × √x. The pretend one reaches ${number(largest(pretend), 2)} × √x, and would keep growing without limit.`;
  }

  // ---- Start ----

  for (const z of zeros) { const li = document.createElement('li'); li.textContent = number(z, 6); $('zero-list').append(li); }
  $('n').addEventListener('input', drawPrimes);
  $('sigma').addEventListener('input', drawZeros);
  $('t').addEventListener('input', () => { stop(); drawZeros(); });
  $('k').addEventListener('input', drawPsi);
  $('fake').addEventListener('input', drawError);

  let drawnWidth;
  new ResizeObserver(() => {
    const width = document.querySelector('main').clientWidth;
    if (width === drawnWidth) return;
    drawnWidth = width;
    drawPrimes(); drawZeros(); drawPsi(); drawError();
  }).observe(document.querySelector('main'));
})();
