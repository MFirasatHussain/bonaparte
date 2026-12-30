// Command line options. Each one has a default and a way to read its text.
const OPTIONS = {
  month: { default: '', read: text => text },
  people: { default: 2, read: Number },
  sort: { default: 'amount', read: text => text },
};

function readOptions(args) {
  const options = Object.fromEntries(Object.entries(OPTIONS).map(([name, o]) => [name, o.default]));
  const rest = [];
  for (let i = 0; i < args.length; i++) {
    if (!args[i].startsWith('--')) { rest.push(args[i]); continue; }
    const name = args[i].slice(2);
    if (!OPTIONS[name]) throw new Error(`Unknown option --${name}`);
    options[name] = OPTIONS[name].read(args[++i]);
  }
  return { options, rest };
}

module.exports = { OPTIONS, readOptions };
