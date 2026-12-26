// What went wrong, in one line, from the output of the test runner.
const { test } = require('node:test')
const assert = require('node:assert')
const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { failure } = require('../dist/lab.js')

const cases = {
  '() => assert.strictEqual(2, 1)': /^Expected values to be strictly equal: 2 !== 1$/,
  '() => assert.strictEqual("next year", "tomorrow")': /^Expected values to be strictly equal: got 'next year', expected 'tomorrow'$/,
  '() => assert.deepStrictEqual({ a: [1, 2] }, { a: [2, 1] })': /^Expected values to be strictly deep-equal$/,
  '() => { throw new Error("the cart is empty") }': /^(Error: )?the cart is empty$/,
  't => { t.plan(2); t.assert.ok(true) }': /^plan expected 2 assertions but received 1$/,
}

for (const reporter of ['tap', 'spec']) {
  test(`the ${reporter} reporter of Node`, () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'whyflaky-messages-'))
    const file = path.join(folder, 'a.test.js')
    for (const [body, message] of Object.entries(cases)) {
      fs.writeFileSync(file, `const assert = require('node:assert')\nrequire('node:test')('a name', ${body})\n`)
      const env = { ...process.env }
      delete env.NODE_TEST_CONTEXT
      const { stdout, stderr } = spawnSync(process.execPath, ['--test', `--test-reporter=${reporter}`, file], { encoding: 'utf8', env })
      assert.match(failure({ output: stdout + stderr, hung: false, events: [] }).message, message)
    }
    fs.rmSync(folder, { recursive: true })
  })
}
