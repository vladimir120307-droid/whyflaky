// "whyflaky again" after an edit: lines that moved, a fix, and code that is gone.
const { test } = require('node:test')
const assert = require('node:assert')
const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const cli = path.join(__dirname, '../dist/cli.js')

test('repeats the failure after the code was edited', () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'whyflaky-again-'))
  const file = path.join(cwd, 'cart.test.js')
  const whyflaky = (...args) => {
    const { status, stdout, stderr } = spawnSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8' })
    return { status, text: stdout + stderr }
  }
  const edit = (from, to) => {
    const code = fs.readFileSync(file, 'utf8')
    assert(code.includes(from))
    fs.writeFileSync(file, code.replace(from, to))
  }
  fs.copyFileSync(path.join(__dirname, '../examples/slow-disk.test.js'), file)

  assert.equal(whyflaky('again').status, 2)
  const found = whyflaky('--time', '15', 'node', '--test', 'cart.test.js')
  assert.match(found.text, /fs\.writeFile of cart\.json takes longer than/)
  assert.equal(found.status, 1)

  // everything moves down and to the right
  edit("const cart = {", "// one more line\n// and another one\nconst cart = {")
  edit("    fs.writeFile(", "      fs.writeFile(")
  const still = whyflaky('again')
  assert.match(still.text, /^Still fails: \d+ of 10 runs/)
  assert.equal(still.status, 1)

  // the test waits for the file
  edit("  await sleep(50)\n", "  for (let done; !done; await sleep(5)) try { done = JSON.parse(fs.readFileSync(path.join(folder, 'cart.json'))) } catch {}\n")
  const fixed = whyflaky('again')
  assert.match(fixed.text, /^Passes now: 10 of 10 runs/)
  assert.equal(fixed.status, 0)

  // the operation itself is another one
  edit("fs.writeFile(path.join(folder, 'cart.json'), JSON.stringify(this.items), () => {})", "fs.writeFileSync(path.join(folder, 'cart.json'), JSON.stringify(this.items))")
  const gone = whyflaky('--time', '5', 'again')
  assert.match(gone.text, /^fs\.writeFile of cart\.json is gone or its line has changed/)
  assert.match(gone.text, /No reason found/)
  assert.equal(gone.status, 0)
  fs.rmSync(cwd, { recursive: true, force: true })
})
