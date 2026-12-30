const { CATEGORIES } = require('./categories');
const { sum, median } = require('./money');

const inMonth = (expenses, month) => month ? expenses.filter(e => e.date.startsWith(month)) : expenses;

/** One line per category that was used: { name, cents, count, percent }. */
function byCategory(expenses, sort = 'amount') {
  const total = sum(expenses.map(e => e.cents));
  const lines = CATEGORIES.map(name => {
    const own = expenses.filter(e => e.category === name);
    const cents = sum(own.map(e => e.cents));
    return { name, cents, count: own.length, percent: total ? Math.round((cents / total) * 100) : 0 };
  }).filter(line => line.count);
  return lines.sort(sort === 'name' ? (a, b) => a.name < b.name ? -1 : 1 : (a, b) => b.cents - a.cents);
}

/** Longest run of days in a row with at least one expense. */
function longestStreak(expenses) {
  const days = [...new Set(expenses.map(e => Date.parse(e.date) / 86400000))].sort((a, b) => a - b);
  let best = 0, run = 0;
  for (let i = 0; i < days.length; i++) {
    run = i && days[i] === days[i - 1] + 1 ? run + 1 : 1;
    best = Math.max(best, run);
  }
  return best;
}

const typical = expenses => median(expenses.map(e => e.cents));

module.exports = { inMonth, byCategory, longestStreak, typical };
