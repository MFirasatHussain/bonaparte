const { test } = require('node:test');
const assert = require('node:assert/strict');
const { split, median } = require('../src/money');

test('shares add up', () => {
  assert.equal(split(1000, 4).reduce((a, b) => a + b), 1000);
});

test('median of an odd list', () => {
  assert.equal(median([5, 1, 3]), 3);
});
