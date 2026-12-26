// The hook must not change anything on its own, and must keep the order that Node guarantees.
const { test } = require('node:test')
const assert = require('node:assert')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { Lab } = require('..')

const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'hook-'))
process.on('exit', () => fs.rmSync(folder, { recursive: true, force: true, maxRetries: 3 }))
let number = 0

/** Runs a small program with some changes and gives back what it printed as JSON, and the events. */
async function run(code, changes = [], options = {}) {
  const file = path.join(folder, `${++number}.js`)
  fs.writeFileSync(file, code)
  const lab = new Lab(['node', file], folder)
  const result = await lab.run(changes, options)
  lab.close()
  assert.ok(result.ok, result.output)
  return { said: JSON.parse(result.output.trim().split('\n').at(-1)), events: result.events, file: path.basename(file) }
}

test('everything still works with the hook', async () => {
  const { said, events } = await run(`
    const fs = require('fs'), http = require('http'), zlib = require('zlib'), crypto = require('crypto')
    const { promisify } = require('util'), child = require('child_process'), { Worker } = require('worker_threads')
    const timers = require('timers/promises')
    ;(async () => {
      const said = {}
      fs.writeFileSync('a.txt', 'hello')
      said.callback = await new Promise(done => fs.readFile('a.txt', 'utf8', (e, text) => done(text)))
      said.promise = await fs.promises.readFile('a.txt', 'utf8')
      said.promisified = await promisify(fs.readFile)('a.txt', 'utf8')
      const handle = await fs.promises.open('a.txt')
      said.handle = (await handle.read(Buffer.alloc(5), 0, 5, 0)).bytesRead
      await handle.close()
      let streamed = ''
      for await (const piece of fs.createReadStream('a.txt', { encoding: 'utf8', highWaterMark: 2 })) streamed += piece
      said.streamed = streamed
      said.read = (await promisify(fs.read)(fs.openSync('a.txt'), Buffer.alloc(5), 0, 5, 0)).bytesRead
      said.missing = await fs.promises.readFile('nothing.txt').catch(e => e.code)
      said.timer = await promisify(setTimeout)(1, 'late')
      said.timer2 = await timers.setTimeout(1, 'later')
      said.immediate = await promisify(setImmediate)('now')
      said.zip = String(await promisify(zlib.gunzip)(await promisify(zlib.gzip)('zip')))
      said.random = (await promisify(crypto.randomBytes)(4)).length
      said.child = (await promisify(child.execFile)(process.execPath, ['-p', '1+1'])).stdout.trim()
      said.worker = await new Promise(done => new Worker('require("worker_threads").parentPort.postMessage(7)', { eval: true }).once('message', done))
      const server = http.createServer((q, a) => q.pipe(a))
      await new Promise(done => server.listen(0, done))
      const url = 'http://127.0.0.1:' + server.address().port
      said.fetch = await (await fetch(url, { method: 'POST', body: 'echo' })).text()
      said.http = await new Promise(done => http.request(url, { method: 'POST' }, async a => done((await a.toArray()).join(''))).end('again'))
      server.close()
      said.list = (await fs.promises.readdir('.')).includes('a.txt') && (await promisify(fs.readdir)('.')).includes('a.txt')
      clearTimeout(setTimeout(() => { said.cleared = false }, 1))
      const refreshed = setTimeout(() => {}, 5)
      said.refresh = refreshed.refresh() === refreshed && refreshed.hasRef()
      await timers.setTimeout(20)
      console.log(JSON.stringify(said))
      process.exit()
    })()`)
  assert.deepEqual(said, {
    callback: 'hello', promise: 'hello', promisified: 'hello', handle: 5, streamed: 'hello', read: 5, missing: 'ENOENT', timer: 'late',
    timer2: 'later', immediate: 'now', zip: 'zip', random: 4, child: '2', worker: 7, fetch: 'echo', http: 'again', list: true, refresh: true,
  })
  for (const kind of ['fs.readFile', 'fs.open', 'file.read', 'fs.read', 'setTimeout', 'zlib.gzip', 'crypto.randomBytes', 'child process',
    'worker message', 'request', 'data', 'connect', 'fetch', 'http.request']) {
    assert.ok(events.some(e => e.op.startsWith(`${kind} `)), `no ${kind}`)
  }
})

test('a forgotten rejection stays a forgotten rejection', async () => {
  const { said } = await run(`
    process.on('unhandledRejection', e => console.log(JSON.stringify(e.code)))
    require('fs').promises.readFile('nothing.txt')`)
  assert.equal(said, 'ENOENT')
})

test('data on one connection stays in order', async () => {
  const code = `
    const net = require('net')
    const server = net.createServer(s => { let n = 0; const t = setInterval(() => (n < 20 ? s.write(n++ + ' ') : (clearInterval(t), s.end())), 2) })
    server.listen(0, () => {
      let text = ''
      net.connect(server.address().port).on('data', d => (text += d)).on('end', () => { server.close(); console.log(JSON.stringify(text)) })
    })`
  const plain = await run(code)
  const op = plain.events.find(e => e.op.startsWith('data ')).op.replace(plain.file, `${number + 1}.js`)
  const { said, events } = await run(code, [{ do: 'late', op, nth: 3, ms: 60 }, { do: 'split', op, nth: 5, at: 'middle' }])
  assert.equal(said, Array.from({ length: 20 }, (_, i) => `${i} `).join(''))
  const third = events.find(e => e.op === op && e.nth === 3)
  assert.ok(third.end - third.start >= 55)
})

test('requests on one connection stay in order', async () => {
  const code = `
    const http = require('http'), net = require('net')
    const server = http.createServer((q, a) => a.end(q.url))
    server.listen(0, () => {
      let text = ''
      const s = net.connect(server.address().port).on('data', d => (text += d)).on('end', () => { server.close(); console.log(JSON.stringify(text.match(/\\/[abc]/g).join(''))) })
      s.write('GET /a HTTP/1.1\\r\\nHost: x\\r\\n\\r\\nGET /b HTTP/1.1\\r\\nHost: x\\r\\n\\r\\nGET /c HTTP/1.1\\r\\nHost: x\\r\\nConnection: close\\r\\n\\r\\n')
    })`
  const plain = await run(code)
  const op = plain.events.find(e => e.op.startsWith('request ')).op.replace(plain.file, `${number + 1}.js`)
  assert.equal((await run(code, [{ do: 'late', op, nth: 1, ms: 40 }])).said, '/a/b/c')
})

test('the clock, the time zone, random numbers and folders', async () => {
  const code = `
    const fs = require('fs')
    fs.mkdirSync('d' + process.pid)
    for (const f of 'abc') fs.writeFileSync('d' + process.pid + '/' + f, '')
    console.log(JSON.stringify([new Date().getFullYear(), Date.now() > 4e12, new Date(0).getHours(), new Date() instanceof Date,
      new Date(2020, 1, 1).getDate(), [Math.random(), Math.random()], require('crypto').randomUUID(), fs.readdirSync('d' + process.pid).join('')]))`
  const year = 365.25 * 864e5
  const changes = [{ do: 'date', shift: 100 * year }, { do: 'zone', zone: 'Asia/Tokyo' }, { do: 'random', seed: 5 }, { do: 'list', seed: 0 }]
  const [a, b] = [(await run(code, changes)).said, (await run(code, changes)).said]
  assert.equal(a[0], new Date().getFullYear() + 100)
  assert.deepEqual(a.slice(1, 5), [true, 9, true, 1])
  assert.deepEqual(a[5], b[5])
  assert.equal(a[6], b[6])
  assert.match(a[6], /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/)
  assert.equal(a[7], 'cba')
})
