// Once in a while the random number has fewer digits.
const { test } = require('node:test')
const assert = require('node:assert')

const newId = () => Math.random().toString(36).slice(2, 12)

test('an id has ten characters', () => {
  assert.equal(newId().length, 10)
})
