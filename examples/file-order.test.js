// The order of a folder is not fixed.
const { test } = require('node:test')
const assert = require('node:assert')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'pages-'))
for (const page of ['about', 'home', 'shop']) fs.writeFileSync(path.join(folder, `${page}.md`), page)

test('lists the pages', async () => {
  const pages = await fs.promises.readdir(folder)
  assert.deepEqual(pages.map(p => path.parse(p).name), ['about', 'home', 'shop'])
})

process.on('exit', () => fs.rmSync(folder, { recursive: true, force: true, maxRetries: 3 }))
