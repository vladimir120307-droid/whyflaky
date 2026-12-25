// Nothing is wrong here.
const { test } = require('node:test')
const assert = require('node:assert')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')

test('waits until the file is written', async () => {
  const file = path.join(await fs.mkdtemp(path.join(os.tmpdir(), 'fine-')), 'cart.json')
  await fs.writeFile(file, '["apple"]')
  await new Promise(done => setTimeout(done, 5))
  assert.equal(await fs.readFile(file, 'utf8'), '["apple"]')
})
