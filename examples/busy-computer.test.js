// Counts how often a clock ticks. On a busy computer it ticks less often.
const { test } = require('node:test')
const assert = require('node:assert')

test('ticks every ten milliseconds', async () => {
  let ticks = 0
  const clock = setInterval(() => ticks++, 10)
  await new Promise(done => setTimeout(done, 100))
  clearInterval(clock)
  assert.ok(ticks >= 4, `only ${ticks} ticks`)
})
