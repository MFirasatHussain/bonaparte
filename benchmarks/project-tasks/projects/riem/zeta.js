// The maths behind the page. No dependencies. Works in a browser (window.Zeta) and in Node (require).
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Zeta = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // B(2k) / (2k)! for k = 1..10, where B is a Bernoulli number.
  const BERNOULLI = [1 / 6, -1 / 30, 1 / 42, -1 / 30, 5 / 66, -691 / 2730, 7 / 6, -3617 / 510, 43867 / 798, -174611 / 330];
  const COEFFICIENTS = [];
  for (let k = 1, factorial = 1; k <= BERNOULLI.length; k++) {
    factorial *= (2 * k - 1) * (2 * k);
    COEFFICIENTS.push(BERNOULLI[k - 1] / factorial);
  }

  const multiply = (a, b) => [a[0] * b[0] - a[1] * b[1], a[0] * b[1] + a[1] * b[0]];

  /**
   * zeta(sigma + i t) as [real, imaginary], by Euler-Maclaurin summation: add the first N terms directly,
   * then correct for the rest. This also works to the left of sigma = 1, where the plain sum diverges.
   * Meant for sigma >= 0. There is a pole at s = 1.
   */
  function zeta(sigma, t) {
    const N = Math.ceil(Math.abs(t)) + 12;
    let re = 0, im = 0;
    for (let n = 1; n < N; n++) {
      const log = Math.log(n), size = Math.exp(-sigma * log);
      re += size * Math.cos(t * log);
      im -= size * Math.sin(t * log);
    }
    const logN = Math.log(N), sizeN = Math.exp(-sigma * logN);
    const power = [sizeN * Math.cos(t * logN), -sizeN * Math.sin(t * logN)]; // N^-s

    // N^(1-s) / (s-1), the integral of the remaining terms, and half of term N.
    const d = (sigma - 1) ** 2 + t * t;
    const tail = multiply([power[0] * N, power[1] * N], [(sigma - 1) / d, -t / d]);
    re += tail[0] + power[0] / 2;
    im += tail[1] + power[1] / 2;

    // Correction terms: B(2k)/(2k)! * s(s+1)...(s+2k-2) * N^(-s-2k+1)
    let term = multiply([power[0] / N, power[1] / N], [sigma, t]);
    for (let k = 0; k < COEFFICIENTS.length; k++) {
      re += COEFFICIENTS[k] * term[0];
      im += COEFFICIENTS[k] * term[1];
      term = multiply(multiply(term, [sigma + 2 * k + 1, t]), [sigma + 2 * k + 2, t]);
      term = [term[0] / (N * N), term[1] / (N * N)];
    }
    return [re, im];
  }

  /** Riemann-Siegel theta, by its asymptotic series. Accurate for t above about 10. */
  function theta(t) {
    return (t / 2) * Math.log(t / (2 * Math.PI)) - t / 2 - Math.PI / 8 + 1 / (48 * t) + 7 / (5760 * t ** 3);
  }

  /** Hardy's Z: a real-valued function with |Z(t)| = |zeta(1/2 + it)|. It changes sign at a zero on the critical line. */
  function hardyZ(t) {
    const [re, im] = zeta(0.5, t);
    return Math.cos(theta(t)) * re - Math.sin(theta(t)) * im;
  }

  /** Heights of the zeros on the critical line with 10 < t < limit, found from sign changes of Z. */
  function findZeros(limit, step = 0.05) {
    if (step <= 0) throw new Error('step must be positive');
    const zeros = [];
    let a = 10, za = hardyZ(a);
    while (a < limit) {
      const b = a + step, zb = hardyZ(b);
      if (za * zb < 0) {
        let lo = a, hi = b;
        for (let i = 0; i < 45; i++) {
          const mid = (lo + hi) / 2;
          if (hardyZ(mid) * za > 0) lo = mid; else hi = mid;
        }
        zeros.push((lo + hi) / 2);
      }
      a = b;
      za = zb;
    }
    return zeros.filter(t => t < limit);
  }

  function primesUpTo(limit) {
    const composite = new Uint8Array(limit + 1);
    const primes = [];
    for (let n = 2; n <= limit; n++) {
      if (composite[n]) continue;
      primes.push(n);
      for (let m = n * n; m <= limit; m += n) composite[m] = 1;
    }
    return primes;
  }

  /** Li(x), the integral of 1/log(u) from 2 to x: Gauss's estimate of how many primes there are up to x. */
  function Li(x) {
    // Simpson's rule after substituting u = e^v, which makes the integrand smooth.
    const from = Math.log(2), to = Math.log(x), n = 400, h = (to - from) / n;
    const f = v => Math.exp(v) / v;
    let sum = f(from) + f(to);
    for (let i = 1; i < n; i++) sum += f(from + i * h) * (i % 2 ? 4 : 2);
    return (sum * h) / 3;
  }

  /** Jumps of Chebyshev's psi up to limit: at each prime power p^k it rises by log p. Sorted as [position, new value]. */
  function psiSteps(limit) {
    const jumps = [];
    for (const p of primesUpTo(limit)) for (let q = p; q <= limit; q *= p) jumps.push([q, Math.log(p)]);
    jumps.sort((a, b) => a[0] - b[0]);
    let total = 0;
    return jumps.map(([x, rise]) => [x, (total += rise)]);
  }

  /** What the pair of zeros sigma +- i gamma contributes to psi(x): x^rho/rho plus its mirror image. */
  function zeroWave(x, sigma, gamma) {
    const angle = gamma * Math.log(x);
    return (2 * x ** sigma * (sigma * Math.cos(angle) + gamma * Math.sin(angle))) / (sigma * sigma + gamma * gamma);
  }

  /** Riemann and von Mangoldt's explicit formula: psi(x) rebuilt from zeros on the critical line. For x > 1. */
  function psiFromZeros(x, zeros) {
    let value = x - Math.log(2 * Math.PI) - 0.5 * Math.log(1 - 1 / (x * x));
    for (const gamma of zeros) value -= zeroWave(x, 0.5, gamma);
    return value;
  }

  return { zeta, theta, hardyZ, findZeros, primesUpTo, Li, psiSteps, zeroWave, psiFromZeros };
});
