const fs = require('node:fs');
const { readOptions } = require('./options');
const { parseExpenses } = require('./csv');
const { inMonth, byCategory, longestStreak, typical } = require('./report');
const { sum, split } = require('./money');
const { money, paint, table } = require('./format');

const HELP = `Usage: pennywise <report|split> <file.csv> [options]
  --month YYYY-MM   only count one month
  --people N        how many people share the total (default 2)
  --sort ORDER      amount or name (default amount)`;

function run(args) {
  const { options, rest: [command, file] } = readOptions(args);
  if (!file) return HELP;
  const expenses = inMonth(parseExpenses(fs.readFileSync(file, 'utf8')), options.month);
  const total = sum(expenses.map(e => e.cents));
  if (command === 'split') return split(total, options.people).map((cents, i) => `Person ${i + 1}: ${money(cents)}`).join('\n');
  if (command !== 'report') return HELP;
  const lines = byCategory(expenses, options.sort);
  const rows = table(lines.map(l => [l.name, money(l.cents)]));
  return [
    ...rows.map((row, i) => paint(lines[i].name, `${row}  ${lines[i].percent}%`)),
    `Total: ${money(total)}`,
    `Typical expense: ${money(typical(expenses))}`,
    `Longest streak: ${longestStreak(expenses)} days`,
  ].join('\n');
}

if (require.main === module) console.log(run(process.argv.slice(2)));
module.exports = { run };
