// The categories an expense can have. Anything else counts as "other".
const CATEGORIES = ['food', 'rent', 'fun', 'other'];

const toCategory = text => {
  const name = text.trim().toLowerCase();
  return CATEGORIES.includes(name) ? name : 'other';
};

module.exports = { CATEGORIES, toCategory };
