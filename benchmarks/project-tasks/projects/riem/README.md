# The Riemann Hypothesis, step by step

An interactive page that shows what the Riemann Hypothesis says and why it matters for prime numbers. Open `index.html` in a browser. There is nothing to install.

1. **Primes:** the prime-counting staircase against the smooth estimate Li(x)
2. **Zeta:** how one function encodes every prime
3. **Zeros:** watch ζ(σ + it) hit zero when σ = ½, and miss when it isn't
4. **Rebuilding:** add waves from the zeros and the primes reappear
5. **What if:** move one zero off the line and see the error grow

The page calculates its own zeros. It illustrates the hypothesis; it doesn't prove it. Nobody has.

## Files

- `zeta.js`: the maths (zeta by Euler-Maclaurin summation, zeros from sign changes of Hardy's Z function, the explicit formula)
- `app.js`: charts and controls
- `zeta.test.js`: checks against published values. Run `node --test` with Node 18 or newer.
