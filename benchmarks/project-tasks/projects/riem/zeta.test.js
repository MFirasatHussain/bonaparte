// Run with: node --test
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Z = require('./zeta.js');
const near = (actual, expected, tolerance) => assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} is not within ${tolerance} of ${expected}`);

test('zeta matches known values', () => {
  near(Z.zeta(2, 0)[0], Math.PI ** 2 / 6, 1e-13);
  near(Z.zeta(4, 0)[0], Math.PI ** 4 / 90, 1e-13);
  near(Z.zeta(0.5, 0)[0], -1.4603545088095868, 1e-12);
  near(Z.zeta(0, 0)[0], -0.5, 1e-12);
});

test('zeta agrees with a separate method off the real line', () => {
  // Alternating series with Borwein's weights: a different formula, valid for sigma > 0.
  const n = 60, d = [];
  for (let i = 0, term = 1 / n, sum = 0; i <= n; i++) {
    sum += term;
    d.push(n * sum);
    term *= (4 * (n + i) * (n - i)) / ((2 * i + 1) * (2 * i + 2));
  }
  for (const [sigma, t] of [[0.5, 14], [0.3, 25], [0.8, 40]]) {
    let re = 0, im = 0;
    for (let k = 0; k < n; k++) {
      const c = ((k % 2 ? -1 : 1) * (d[k] - d[n])) / -d[n], log = Math.log(k + 1), size = Math.exp(-sigma * log);
      re += c * size * Math.cos(t * log);
      im -= c * size * Math.sin(t * log);
    }
    const a = 1 - 2 ** (1 - sigma) * Math.cos(t * Math.LN2), b = 2 ** (1 - sigma) * Math.sin(t * Math.LN2), m = a * a + b * b;
    const [zr, zi] = Z.zeta(sigma, t);
    near(zr, (re * a + im * b) / m, 1e-9);
    near(zi, (im * a - re * b) / m, 1e-9);
  }
});

test('zeros match published values and none are missed', () => {
  const zeros = Z.findZeros(237);
  assert.equal(zeros.length, 100);
  [14.134725141735, 21.02203963877, 25.010857580146, 30.424876125860, 32.935061587739].forEach((t, i) => near(zeros[i], t, 1e-9));
  near(zeros[99], 236.524229665816, 1e-8);
  // Riemann's count of all zeros in the strip, on or off the line: theta(T)/pi + 1, give or take a small wobble.
  for (const T of [50, 100, 150, 200]) near(zeros.filter(t => t < T).length, Z.theta(T) / Math.PI + 1, 1);
});

test('prime counts', () => {
  assert.equal(Z.primesUpTo(1000).length, 168);
  assert.equal(Z.primesUpTo(1000000).length, 78498);
  near(Z.Li(1000000), 78626.5, 0.1);
  near(Z.psiSteps(10).at(-1)[1], Math.log(2520), 1e-12); // psi(n) is the log of lcm(1..n)
});

test('zeros rebuild psi, and more zeros do it better', () => {
  const zeros = Z.findZeros(237), steps = Z.psiSteps(60);
  const error = count => {
    let sum = 0, n = 0;
    for (let x = 2.5; x < 60; x += 1, n++) sum += Math.abs(Z.psiFromZeros(x, zeros.slice(0, count)) - steps.filter(s => s[0] <= x).at(-1)[1]);
    return sum / n;
  };
  assert.ok(error(100) < 0.2, `average error ${error(100)}`);
  assert.ok(error(100) < error(20) && error(20) < error(0), [0, 20, 100].map(error).join(', '));
});

test('findZeros refuses a step that would never move forward', () => {
  for (const step of [0, -1]) assert.throws(() => Z.findZeros(30, step), /step must be positive/);
});
