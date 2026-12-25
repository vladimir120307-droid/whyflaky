#!/usr/bin/env node
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { Lab, failure } from './lab'
import { follow, remember, type Lines } from './moved'
import { name, placeOf, report } from './report'
import { Search, type Options, type Result } from './search'

const HELP = `Finds out why a test fails only sometimes.

  whyflaky node --test test/cart.test.js
  whyflaky npx jest cart
  whyflaky npx vitest run cart

It runs the test many times. Each time something is a little slower, busier or later than usual,
until the test fails. Then it looks for the smallest reason and proves it.

  whyflaky again            repeats the failure that was found last, to check a fix
  whyflaky again --once     the same, once and with all output, for example for a debugger

  --time 60                 how many seconds to look for reasons
  --jobs 4                  how many tests run at the same time
  --proofs 10               how many runs every reason has to survive
  --json                    for other programs
`

/** What `whyflaky again` needs to know. */
interface Memory {
  result: Result
  /** When it was found. */
  time: number
  lines: Lines
}

/** Where the last result is kept, one for every project. */
const memory = path.join(os.tmpdir(), `whyflaky-${createHash('sha1').update(process.cwd()).digest('hex').slice(0, 12)}.json`)

async function main(): Promise<number> {
  const argv = process.argv.slice(2)
  // everything from the first word on belongs to the test
  const valued = new Set(['--time', '--jobs', '--proofs'])
  let first = 0
  while (first < argv.length && argv[first].startsWith('-') && argv[first] !== '--') first += valued.has(argv[first]) ? 2 : 1
  const again = argv[first] === 'again'
  const { values } = parseArgs({
    args: again ? [...argv.slice(0, first), ...argv.slice(first + 1)] : argv.slice(0, first),
    options: {
      time: { type: 'string', default: '60' },
      jobs: { type: 'string' },
      proofs: { type: 'string', default: '10' },
      json: { type: 'boolean' },
      once: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  })
  const command = argv.slice(argv[first] === '--' ? first + 1 : first)
  if (values.help || !command.length) {
    console.log(HELP)
    return values.help ? 0 : 2
  }
  const look = (command: string[]) => search(command, { time: Number(values.time), jobs: values.jobs ? Number(values.jobs) : undefined, proofs: Number(values.proofs) }, !!values.json)
  return again ? repeat(Number(values.proofs), !!values.once, look) : look(command)
}

async function search(command: string[], options: Omit<Options, 'say'>, json: boolean): Promise<number> {
  const lab = new Lab(command)
  const live = process.stderr.isTTY && !json
  const clear = () => live && process.stderr.write('\r\x1b[K')
  const stop = () => {
    clear()
    lab.close()
    process.exit(130)
  }
  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)
  try {
    const result = await new Search(lab, command, {
      ...options,
      say: (text, done, of) => {
        clear()
        if (live) process.stderr.write(`${text}${of ? ` ${done} of ${of}` : ''} \u2026`)
      },
    }).find()
    clear()
    const cwd = process.cwd()
    const kept: Memory = { result, time: Date.now(), lines: remember(result.findings.flatMap(f => f.changes), cwd) }
    fs.writeFileSync(memory, JSON.stringify(kept))
    console.log(json ? JSON.stringify(result, null, 2) : report(result, cwd, !!process.stdout.isTTY && !process.env.NO_COLOR))
    return result.findings.length || result.always ? 1 : 0
  } finally {
    lab.close()
  }
}

/** Does it still fail? */
async function repeat(times: number, once: boolean, look: (command: string[]) => Promise<number>): Promise<number> {
  if (!fs.existsSync(memory)) {
    console.error('Nothing was found here yet. Start with: whyflaky <your test command>')
    return 2
  }
  const { result: last, time, lines }: Memory = JSON.parse(fs.readFileSync(memory, 'utf8'))
  const lab = new Lab(last.command)
  let broken = false
  try {
    for (const f of last.findings) {
      const it = f.op ? name(f.op, f.what) : 'it'
      const changes = follow(f.changes, lines, process.cwd())
      if (changes) {
        // the same day as then, also if it was found last week
        for (const c of changes) if (c.do === 'date') c.shift += time - Date.now()
        if (once) return (await lab.run(changes, { show: true })).ok ? 0 : 1
        lab.jobs = f.jobs ?? 4
        const runs = (await lab.all(Array.from({ length: Math.max(times, lab.jobs) }, () => changes))).filter(r => r !== undefined)
        const failed = runs.filter(r => !r.ok)
        const ops = changes.flatMap(c => ('op' in c && c.op && c.do !== 'date' ? [c.op] : []))
        if (failed.length) {
          console.log(`Still fails: ${failed.length} of ${runs.length} runs. ${failure(failed[0]).message}`)
          broken = true
          continue
        }
        if (ops.every(op => runs.some(r => r.events.some(e => e.op === op)))) {
          console.log(`Passes now: ${runs.length} of ${runs.length} runs, ${f.jobs ? `${lab.jobs} at once` : 'with the same change that made it fail'}. Before, ${f.proof.with.failed} of ${f.proof.with.runs} failed.`)
          continue
        }
      }
      // the operation is gone, and what replaced it may have the same flaw
      console.log(`${it.replace(/^the /, 'The ')} is gone or its line has changed${f.op ? ` (it was ${placeOf(f.op, f.what, process.cwd())})` : ''}. Looking again from the start.`)
      lab.close()
      return await look(last.command)
    }
    return broken ? 1 : 0
  } finally {
    lab.close()
  }
}

main().then(
  code => {
    process.exitCode = code
  },
  error => {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = 2
  },
)
