// Nothing is wrong here.
const { test } = require('node:test')
const assert = require('node:assert')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'fine-'))

test('waits until the file is written', async () => {
  const file = path.join(folder, 'cart.json')
  await fs.promises.writeFile(file, '["apple"]')
  await new Promise(done => setTimeout(done, 5))
  assert.equal(await fs.promises.readFile(file, 'utf8'), '["apple"]')
})

process.on('exit', () => fs.rmSync(folder, { recursive: true, force: true, maxRetries: 3 }))
