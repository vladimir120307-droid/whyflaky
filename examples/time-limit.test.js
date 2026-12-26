// Allows 50 ms for something that takes one. On a busy computer it is late all the same.
const { test } = require('node:test')
const assert = require('node:assert')

test('sorts ten thousand prices in less than 50 ms', () => {
  const prices = Array.from({ length: 10_000 }, (_, i) => (i * 7919) % 10_007)
  const start = performance.now()
  prices.sort((a, b) => a - b)
  const took = performance.now() - start
  assert.ok(took < 50, 'too slow')
})
