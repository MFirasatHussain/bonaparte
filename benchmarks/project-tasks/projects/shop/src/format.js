const COLOURS = { food: 32, rent: 31, fun: 35, other: 37 };

const money = cents => `$${(cents / 100).toFixed(2)}`;
const paint = (category, text) => `\u001b[${COLOURS[category]}m${text}\u001b[0m`;

/** Lines the columns up: names to the left, amounts to the right. */
function table(rows) {
  const left = Math.max(...rows.map(r => r[0].length));
  const right = Math.max(...rows.map(r => r[1].length));
  return rows.map(([name, amount]) => `${name.padEnd(left)}  ${amount.padStart(right)}`);
}

module.exports = { COLOURS, money, paint, table };
