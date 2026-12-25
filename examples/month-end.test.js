// Goes wrong on the last days of a month.
const { test } = require('node:test')
const assert = require('node:assert')

function nextMonth(date) {
  const next = new Date(date)
  next.setMonth(next.getMonth() + 1)
  return next
}

test('the next invoice is due next month', () => {
  const today = new Date()
  const due = nextMonth(today)
  assert.equal(due.getMonth(), (today.getMonth() + 1) % 12)
})
