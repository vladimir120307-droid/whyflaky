// Records the race on the page: the same test once for every position of the slider.
//   node page/record.js        (after npm run build)
const fs = require('node:fs')
const path = require('node:path')
const { Lab, failure } = require('../dist')

const root = path.join(__dirname, '..')
const STEP = 4

;(async () => {
  const lab = new Lab(['node', '--test', 'examples/slow-disk.test.js'], root)
  const first = await lab.run()
  const write = first.events.find(e => e.op.startsWith('fs.writeFile '))
  const timer = first.events.find(e => e.op.startsWith('setTimeout '))
  const runs = []
  for (let ms = 0; ms <= 80; ms += STEP) {
    const run = await lab.run(ms ? [{ do: 'late', op: write.op, ms }] : [])
    const [w, t] = [write, timer].map(x => run.events.find(e => e.op === x.op))
    const zero = Math.min(w.start, t.start)
    const at = x => x && +(x - zero).toFixed(1)
    runs.push({ late: ms, write: [at(w.start), at(w.end)], timer: [at(t.start), at(t.end)], ok: run.ok, ...(!run.ok && { message: failure(run).message.replace(/open '.*[\\/](.*?)'$/, "open '$1'") }) })
    console.log(JSON.stringify(runs.at(-1)))
  }
  lab.close()
  fs.writeFileSync(path.join(__dirname, 'runs.json'), JSON.stringify({ node: process.version, runs }).replaceAll('{"late"', '\n{"late"'))
})()
