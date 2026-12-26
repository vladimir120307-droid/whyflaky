// Waits a fixed time for a file and hopes that it is there by then.
const { test } = require('node:test')
const assert = require('node:assert')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'cart-'))
const sleep = ms => new Promise(done => setTimeout(done, ms))

const cart = {
  items: [],
  add(item) {
    this.items.push(item)
    fs.writeFile(path.join(folder, 'cart.json'), JSON.stringify(this.items), () => {})
  },
}

test('saves the cart', async () => {
  cart.add('apple')
  await sleep(50)
  const saved = JSON.parse(fs.readFileSync(path.join(folder, 'cart.json'), 'utf8'))
  assert.deepEqual(saved, ['apple'])
})

process.on('exit', () => fs.rmSync(folder, { recursive: true, force: true, maxRetries: 3 }))
