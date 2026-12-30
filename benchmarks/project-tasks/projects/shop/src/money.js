// All amounts are whole cents, so that sums are exact.

const sum = numbers => numbers.reduce((a, b) => a + b, 0);

/** Splits an amount as evenly as possible. The shares always add up to the amount; the first ones get the extra cents. */
function split(cents, people) {
  const share = Math.floor(cents / people);
  const extra = cents - share * people;
  return Array.from({ length: people }, (_, i) => share + (i < extra ? 1 : 0));
}

function median(numbers) {
  if (!numbers.length) return 0;
  const sorted = [...numbers].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/** The fewest payments that settle what people paid. Returns [from, to, cents]. */
function settle(paid) {
  const names = Object.keys(paid);
  const shares = split(sum(Object.values(paid)), names.length);
  const owes = names.map((name, i) => ({ name, cents: shares[i] - paid[name] }));
  const payments = [];
  for (;;) {
    owes.sort((a, b) => b.cents - a.cents);
    const from = owes[0], to = owes[owes.length - 1];
    if (from.cents <= 0) return payments;
    const cents = Math.min(from.cents, -to.cents);
    payments.push([from.name, to.name, cents]);
    from.cents -= cents;
    to.cents += cents;
  }
}

module.exports = { sum, split, median, settle };
