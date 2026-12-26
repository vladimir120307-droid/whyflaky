// Every example fails for one reason. whyflaky has to find exactly that one.
const { test } = require('node:test')
const assert = require('node:assert')
const path = require('node:path')
const { Lab, Search, report, story } = require('..')

const root = path.join(__dirname, '..')

async function look(name, time = 60) {
  const command = ['node', '--test', `examples/${name}.test.js`]
  const lab = new Lab(command, root)
  try {
    const result = await new Search(lab, command, { time, proofs: 6, say() {} }).find()
    assert.equal(result.always, undefined)
    const [finding] = result.findings
    assert.ok(finding, 'nothing found')
    const { with: broken } = finding.proof
    // of the runs that want the same port, one can have it
    assert.ok(broken.failed >= (finding.reason === 'together' ? 2 : broken.runs - 1), `only ${broken.failed} of ${broken.runs} runs fail`)
    assert.ok(finding.proof.without.failed <= 1)
    // the report must not break either
    assert.ok(report(result, root, false).includes(story(finding)))
    return finding
  } finally {
    lab.close()
  }
}

test('a file that is written too slowly for the timer', async () => {
  const f = await look('slow-disk')
  assert.equal(f.reason, 'slow')
  assert.match(f.op, /^fs\.writeFile examples\/slow-disk\.test\.js:15:\d+ < examples\/slow-disk\.test\.js:20:\d+$/)
  assert.match(f.rival.op, /^setTimeout .*slow-disk\.test\.js:21:\d+$/)
  assert.ok(f.needs > 25 && f.needs < 100, `needs ${f.needs}`)
  assert.equal(f.proof.restored.failed, 0)
})

test('two answers in the wrong order', async () => {
  const f = await look('two-answers')
  assert.equal(f.reason, 'slow')
  assert.match(f.op, /two-answers\.test\.js/)
  assert.ok(f.rival)
})

test('a message in two pieces', async () => {
  const f = await look('two-pieces')
  assert.equal(f.reason, 'pieces')
  assert.match(f.op, /^data examples\/two-pieces\.test\.js/)
})

test('a folder in another order', async () => {
  const f = await look('file-order')
  assert.equal(f.reason, 'order')
  assert.match(f.op, /file-order\.test\.js:12/)
})

test('the end of a month', async () => {
  const f = await look('month-end')
  assert.equal(f.reason, 'date')
  assert.match(f.op, /month-end\.test\.js:\d+/)
  const from = new Date(f.days.from)
  assert.ok(from.getDate() >= 29, String(from))
  assert.equal(new Date(f.days.to).getDate(), 1)
})

test('a random number that is too short', async () => {
  const f = await look('short-id')
  assert.equal(f.reason, 'random')
  assert.match(f.op, /short-id\.test\.js:5/)
  assert.ok(f.numbers.share < 0.1)
  assert.ok(f.numbers.example.toString(36).slice(2, 12).length < 10)
})

test('a limit for the time', async () => {
  const f = await look('time-limit')
  assert.equal(f.reason, 'busy')
  assert.match(f.op, /^clock examples\/time-limit\.test\.js:(9|10):\d+$/)
  // how much is left of the 50 ms depends on the computer
  assert.ok(f.needs > 0 && f.needs < 60, `needs ${f.needs}`)
})

test('a busy computer', async () => {
  const f = await look('busy-computer')
  assert.equal(f.reason, 'busy')
  assert.match(f.op, /^setInterval .*busy-computer\.test\.js:7/)
})

test('a port that every run wants', async () => {
  const f = await look('same-port', 10)
  assert.equal(f.reason, 'together')
  assert.match(f.op, /^port examples\/same-port\.test\.js:8/)
  assert.equal(f.what, '34127')
})

test('a test without a flaw', async () => {
  const command = ['node', '--test', 'examples/fine.test.js']
  const lab = new Lab(command, root)
  const result = await new Search(lab, command, { time: 30, proofs: 3, say() {} }).find()
  lab.close()
  assert.deepEqual(result.findings, [])
})
