#!/usr/bin/env node
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { Lab, failure } from './lab'
import { report } from './report'
import { Search, type Result } from './search'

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
  if (again) return repeat(Number(values.proofs), !!values.once)

  const lab = new Lab(command)
  const live = process.stderr.isTTY && !values.json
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
      time: Number(values.time),
      jobs: values.jobs ? Number(values.jobs) : undefined,
      proofs: Number(values.proofs),
      say: (text, done, of) => {
        clear()
        if (live) process.stderr.write(`${text}${of ? ` ${done} of ${of}` : ''} \u2026`)
      },
    }).find()
    clear()
    fs.writeFileSync(memory, JSON.stringify(result))
    console.log(values.json ? JSON.stringify(result, null, 2) : report(result, process.cwd(), !!process.stdout.isTTY && !process.env.NO_COLOR))
    return result.findings.length || result.always ? 1 : 0
  } finally {
    lab.close()
  }
}

/** Does it still fail? */
async function repeat(times: number, once: boolean): Promise<number> {
  if (!fs.existsSync(memory)) {
    console.error('Nothing was found here yet. Start with: whyflaky <your test command>')
    return 2
  }
  const last: Result = JSON.parse(fs.readFileSync(memory, 'utf8'))
  const lab = new Lab(last.command)
  try {
    let broken = 0
    for (const f of last.findings.filter(f => f.changes.length)) {
      // the lines may have moved since then
      if (once) return (await lab.run(f.changes, { show: true })).ok ? 0 : 1
      lab.jobs = 4
      const runs = await lab.all(Array.from({ length: times }, () => f.changes))
      const failed = runs.filter(r => r && !r.ok)
      console.log(`${failed.length ? 'Still fails' : 'Passes now'}: ${failed.length} of ${times} runs failed.${failed[0] ? ` ${failure(failed[0]).message}` : ''}`)
      if (failed.length) broken++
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
