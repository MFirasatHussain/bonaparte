const { toCategory } = require('./categories');

/** Splits one CSV line. A field in double quotes may contain commas, and "" inside it means one quote. */
function splitLine(line) {
  const fields = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { fields.push(field); field = ''; }
    else field += c;
  }
  fields.push(field);
  return fields;
}

/** Reads lines of date,category,amount,note. Amounts are kept in cents. */
function parseExpenses(text) {
  return text.split(/\r?\n/).filter(line => line.trim()).map(line => {
    const [date, category, amount, note = ''] = splitLine(line);
    return { date, category: toCategory(category), cents: Math.round(Number(amount) * 100), note };
  });
}

module.exports = { splitLine, parseExpenses };
