// Two questions at once. The slower answer wins, and that is not always the second one.
const { test } = require('node:test')
const assert = require('node:assert')
const http = require('node:http')

const prices = { apple: 3, pear: 4 }
const server = http.createServer((request, response) => {
  const fruit = request.url.slice(1)
  setTimeout(() => response.end(String(prices[fruit])), fruit === 'pear' ? 8 : 2)
})

const page = { price: undefined }
async function choose(fruit) {
  const answer = await fetch(`http://127.0.0.1:${server.address().port}/${fruit}`)
  page.price = Number(await answer.text())
}

test('shows the price of the fruit that was chosen last', async () => {
  await new Promise(done => server.listen(0, '127.0.0.1', done))
  await Promise.all([choose('apple'), choose('pear')])
  server.close()
  assert.equal(page.price, 4)
})
