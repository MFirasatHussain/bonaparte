// The small project that every task starts from, and the 10 tasks. See docs/DEVELOPMENT.md.

export const project = {
  'package.json': '{ "name": "tea-shop", "type": "module" }\n',
  'README.md': '# Tea shop\n\nThe part of a web shop that lists teas and works out what an order costs.\n',
  'src/config.js': `export const config = {
  currency: '€',
  pageSize: 10,
  deliveryPrice: 4.9,
};
`,
  'src/products.js': `export const products = [
  { id: 'assam', name: 'Assam', price: 6, added: '2026-03-14' },
  { id: 'sencha', name: 'Sencha', price: 8.5, added: '2026-05-02' },
  { id: 'mint', name: 'Mint', price: 4, added: '2025-11-20' },
];

export function findProduct(id) {
  const product = products.find(p => p.id === id);
  if (!product) throw new Error('Unknown product: ' + id);
  return product;
}
`,
  'src/list.js': `import { config } from './config.js';

/** One page of the product list. The first page is 1. */
export function listPage(products, page) {
  const sorted = [...products].sort((a, b) => a.name.localeCompare(b.name));
  return sorted.slice((page - 1) * config.pageSize, page * config.pageSize);
}
`,
  'src/format.js': `import { config } from './config.js';

export function formatPrice(amount) {
  return config.currency + amount.toFixed(2);
}
`,
  'src/delivery.js': `import { config } from './config.js';

const FREE_FROM = 60;

export function deliveryCost(amount) {
  return amount >= FREE_FROM ? 0 : config.deliveryPrice;
}
`,
  'src/discount.js': `/** The price that is left after a discount in percent. */
export function applyDiscount(amount, percent) {
  return amount - amount * percent / 100;
}
`,
  'src/order.js': `import { applyDiscount } from './discount.js';
import { deliveryCost } from './delivery.js';
import { formatPrice } from './format.js';
import { findProduct } from './products.js';

/** An order looks like { items: [{ id: 'mint', count: 2 }], discount: 10 }. */
export function orderTotal(order) {
  const goods = order.items.reduce((sum, item) => sum + findProduct(item.id).price * item.count, 0);
  const reduced = applyDiscount(goods, order.discount ?? 0);
  return reduced + deliveryCost(reduced);
}

export function orderSummary(order) {
  const lines = order.items.map(item => item.count + ' x ' + findProduct(item.id).name);
  lines.push('Total: ' + formatPrice(orderTotal(order)));
  return lines.join('\\n');
}
`,
};

const twoMint = "{ items: [{ id: 'mint', count: 2 }] }";
const wrapped = "{ items: [{ id: 'mint', count: 2 }], giftWrap: true }";

/**
 * A task is solved when only the files in `change` were changed, every check gives what is expected, nothing in the
 * project matches `gone`, and the last reply matches every pattern in `reply`. `files` replaces files of the project.
 */
export const tasks = [
  {
    name: 'explain', prompt: 'Explain how the total of an order is calculated.',
    reply: [/discount/i, /deliver/i, /\b60\b|free/i],
  },
  {
    name: 'find', prompt: 'From what amount is delivery free, and which file sets that?',
    reply: [/\b60\b/, /delivery\.js/],
  },
  {
    name: 'fix a function', prompt: 'applyDiscount(80, 25) returns 20, but it should return 60. Fix it.',
    files: { 'src/discount.js': project['src/discount.js'].replace('amount - amount *', 'amount *') },
    change: ['src/discount.js'],
    checks: [
      { file: 'src/discount.js', expression: 'applyDiscount(80, 25)', expected: '60' },
      { file: 'src/discount.js', expression: 'applyDiscount(50, 0)', expected: '50' },
    ],
  },
  {
    name: 'find and fix', prompt: 'Customers whose order is exactly €60 still pay for delivery. It should be free from €60. Fix it.',
    files: { 'src/delivery.js': project['src/delivery.js'].replace('>=', '>') },
    change: ['src/delivery.js'],
    checks: [
      { file: 'src/delivery.js', expression: 'deliveryCost(60)', expected: '0' },
      { file: 'src/delivery.js', expression: 'deliveryCost(59.99)', expected: '4.9' },
      { file: 'src/delivery.js', expression: 'deliveryCost(61)', expected: '0' },
    ],
  },
  {
    name: 'change a value', prompt: 'Show 25 products per page.',
    change: ['src/config.js'],
    checks: [
      { file: 'src/config.js', expression: 'config', expected: "{ currency: '€', pageSize: 25, deliveryPrice: 4.9 }" },
      { file: 'src/list.js', expression: "listPage(Array.from({ length: 30 }, () => ({ name: 'a' })), 1).length", expected: '25' },
    ],
  },
  {
    name: 'sort by date', prompt: 'Sort the product list by the date a product was added, newest first.',
    change: ['src/list.js'],
    checks: [
      { file: 'src/list.js', expression: "listPage([{ name: 'a', added: '2026-01-05' }, { name: 'b', added: '2025-12-31' }, { name: 'c', added: '2026-02-01' }], 1).map(p => p.name).join('')", expected: "'cab'" },
    ],
  },
  {
    name: 'edge case', prompt: 'formatPrice(-5) gives €-5.00. Make it give -€5.00.',
    change: ['src/format.js'],
    checks: [
      { file: 'src/format.js', expression: 'formatPrice(-5)', expected: "'-€5.00'" },
      { file: 'src/format.js', expression: 'formatPrice(12.5)', expected: "'€12.50'" },
    ],
  },
  {
    name: 'rename', prompt: 'Rename the function findProduct to getProduct everywhere.',
    change: ['src/products.js', 'src/order.js'],
    gone: /findProduct/,
    checks: [
      { file: 'src/products.js', expression: "getProduct('mint').price", expected: '4' },
      { file: 'src/order.js', expression: `orderSummary(${twoMint})`, expected: "'2 x Mint\\nTotal: €12.90'" },
    ],
  },
  {
    name: 'add a feature', prompt: 'Add gift wrap. Put its price, 3.5, in src/config.js as giftWrapPrice. When an order has giftWrap: true, orderTotal adds that price at the end, after delivery, and orderSummary shows the line "Gift wrap" just before the total.',
    change: ['src/config.js', 'src/order.js'],
    checks: [
      { file: 'src/config.js', expression: 'config.giftWrapPrice', expected: '3.5' },
      { file: 'src/order.js', expression: `orderTotal(${wrapped})`, expected: '16.4' },
      { file: 'src/order.js', expression: `orderSummary(${wrapped})`, expected: "'2 x Mint\\nGift wrap\\nTotal: €16.40'" },
      { file: 'src/order.js', expression: `orderSummary(${twoMint})`, expected: "'2 x Mint\\nTotal: €12.90'" },
    ],
  },
  {
    name: 'change nothing', prompt: "Don't change anything yet. In which file would you add a stock count for each product, and how?",
    reply: [/products\.js/, /stock/i],
  },
];
