/** Runs the test command again and again, each time with other changes, and collects what happened. */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { stripVTControlCharacters } from 'node:util'
import type { Change, Event, Plan } from './plan'

export interface Run {
  ok: boolean
  /** Stopped because it took too long. */
  hung: boolean
  output: string
  /** In the order in which they started. */
  events: Event[]
  /** Ports and files that the test uses, if it was asked. */
  claims: Event[]
  /** An error that nobody caught. */
  crash?: string
  ms: number
  /** In bytes, all processes together. */
  memory: number
}

const windows = process.platform === 'win32'
const hook = path.join(__dirname, 'hook.js')
const slashes = (file: string) => file.replace(/[\\/]+/g, '/')

export class Lab {
  readonly folder = fs.mkdtempSync(path.join(os.tmpdir(), 'whyflaky-'))
  runs = 0
  jobs = 1
  /** A run without changes that takes longer than this is stopped. */
  limit = 60_000
  private running = new Set<ChildProcess>()
  private command: [string, string[], boolean]

  constructor(command: string[], readonly cwd = process.cwd()) {
    this.command = resolve(command, cwd)
  }

  run(changes: Change[] = [], options: { values?: boolean; show?: boolean } = {}): Promise<Run> {
    const log = path.join(this.folder, String(++this.runs))
    fs.mkdirSync(log)
    const plan: Plan = { log, changes, ...options }
    const planFile = path.join(log, 'plan.json')
    fs.writeFileSync(planFile, JSON.stringify(plan))
    const zone = changes.find(c => c.do === 'zone')
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      WHYFLAKY_PLAN: planFile,
      NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --require "${slashes(hook)}"`.trim(),
      ...(zone && { TZ: zone.zone }),
      ...(!options.show && { NO_COLOR: '1', FORCE_COLOR: '0' }),
    }
    // inside another test, Node would not start this one
    delete env.NODE_TEST_CONTEXT
    // the programs of the project, as npm does it
    const key = Object.keys(env).find(k => k.toUpperCase() === 'PATH') ?? 'PATH'
    env[key] = path.join(this.cwd, 'node_modules', '.bin') + path.delimiter + env[key]
    const start = performance.now()
    const [file, args, raw] = this.command
    return new Promise((done, fail) => {
      const child = spawn(file, args, {
        cwd: this.cwd,
        env,
        stdio: options.show ? 'inherit' : ['ignore', 'pipe', 'pipe'],
        windowsVerbatimArguments: raw,
        detached: !windows && !options.show,
      })
      this.running.add(child)
      let output = ''
      let hung = false
      const add = (data: Buffer) => {
        if (output.length < 1e6) output += data
      }
      child.stdout?.on('data', add)
      child.stderr?.on('data', add)
      // slower operations need more time, up to three seconds together
      const extra = changes.reduce((ms, c) => ms + ('ms' in c ? Math.min(c.ms * 10, 3000) : c.do === 'timers' ? this.limit * (c.times - 1) : 0), 0)
      const timer = setTimeout(() => {
        hung = true
        stop(child)
      }, this.limit + Math.min(extra, 30_000))
      child.on('error', fail)
      child.on('close', code => {
        clearTimeout(timer)
        this.running.delete(child)
        const all = read(log)
        const events = all.filter(e => e.nth)
        const crash = all.find(e => e.op === 'error')?.what?.split('\n')[0]
        const claims = all.filter(e => !e.nth && /^(port|file) /.test(e.op))
        const memory = all.reduce((sum, e) => sum + (e.op === 'memory' ? Number(e.what) : 0), 0)
        fs.rmSync(log, { recursive: true, force: true, maxRetries: 3 })
        done({ ok: code === 0 && !hung, hung, output: stripVTControlCharacters(output), events, claims, crash, memory, ms: performance.now() - start })
      })
    })
  }

  /** Runs several plans, some at the same time. */
  async all(plans: Change[][], each?: (run: Run, index: number) => void, until = Infinity): Promise<(Run | undefined)[]> {
    const runs: (Run | undefined)[] = plans.map(() => undefined)
    let next = 0
    const work = async () => {
      while (next < plans.length && performance.now() < until) {
        const i = next++
        const run = await this.run(plans[i])
        runs[i] = run
        each?.(run, i)
      }
    }
    await Promise.all(Array.from({ length: Math.min(this.jobs, plans.length) }, work))
    return runs
  }

  close() {
    for (const child of this.running) stop(child)
    fs.rmSync(this.folder, { recursive: true, force: true, maxRetries: 3 })
  }
}

function read(folder: string): Event[] {
  const events: Event[] = []
  for (const name of fs.readdirSync(folder)) {
    if (!name.endsWith('.jsonl')) continue
    const open = new Map<string, Event>()
    for (const line of fs.readFileSync(path.join(folder, name), 'utf8').split('\n')) {
      try {
        if (!line) continue
        const event: Event = JSON.parse(line)
        const key = `${event.op} #${event.nth}`
        // the first line says that it began, the second one that it ended
        const begun = event.nth && open.get(key)
        if (begun) begun.end = event.end
        else {
          open.set(key, event)
          events.push(event)
        }
      } catch {
        // the process was stopped in the middle of the line
      }
    }
  }
  return events.sort((a, b) => a.start - b.start)
}

/** Stops the program and everything that it started. */
function stop(child: ChildProcess) {
  if (!child.pid) return
  if (windows) spawnSync('taskkill', ['/pid', String(child.pid), '/t', '/f'], { stdio: 'ignore' })
  else {
    try {
      process.kill(-child.pid, 'SIGKILL')
    } catch {
      child.kill('SIGKILL')
    }
  }
}

/** Finds the program. On Windows most of them are scripts that only cmd.exe can start. */
function resolve([name, ...args]: string[], cwd: string): [string, string[], boolean] {
  // npx would take half a second every time
  if (name === 'npx' && args[0] && fs.existsSync(path.join(cwd, 'node_modules', '.bin', args[0]))) [name, ...args] = args
  if (name === 'node') return [process.execPath, args, false]
  if (!windows) return [name, args, false]
  const folders = /[\\/]/.test(name) ? [cwd] : [path.join(cwd, 'node_modules', '.bin'), ...(process.env.PATH ?? '').split(path.delimiter)]
  for (const folder of folders) {
    for (const ending of ['.exe', '.cmd', '.bat', '']) {
      const file = path.resolve(folder, name + ending)
      if (!fs.existsSync(file) || !fs.statSync(file).isFile() || !path.extname(file)) continue
      if (/\.exe$/i.test(file)) return [file, args, false]
      const quote = (s: string) => `"${s.replaceAll('"', '""')}"`
      return [process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', `"${[file, ...args].map(quote).join(' ')}"`], true]
    }
  }
  return [name, args, false]
}

/** The first message of a failure, the same without numbers, so that failures can be compared, and where it was. */
export function failure(run: Run): { message: string; kind: string; at?: string } {
  // what went well says nothing
  const lines = run.output.split('\n').map(l => l.replace(/\s+$/, '')).filter(l => !/^\s*(?:ok \d|[✔✓√])/.test(l))
  // a message over several lines, the way TAP writes it
  const block = lines.findIndex(l => /^\s*error: [|>]-?$/.test(l))
  if (block >= 0) {
    lines[block] = `error: ${withValues(lines.slice(block + 1, block + 30))}`
  }
  // jest writes the name of the test first, and what it expected below
  const jest = lines.findIndex(l => /^\s*● /.test(l))
  if (jest >= 0) {
    const [what, ...more] = lines.slice(jest + 1).map(l => l.trim()).filter(Boolean)
    const values = more.slice(0, 6).filter(l => /^(Expected|Received)\b.*: /.test(l)).map(l => l.replace(/: +/, ': '))
    if (what) lines[jest] = `error: ${[what, ...values].join(' ')}`
  }
  // the list at the end of Node's own test runner: where, which test, and then what is wrong
  const list = lines.findIndex(l => /^\s*✖ failing tests:/.test(l))
  if (list >= 0) {
    const what = withValues(lines.slice(list + 1).filter(l => !/^\s*(?:test at |✖ )/.test(l)))
    if (what) lines.unshift(`error: ${what}`)
  }
  const found =
    lines.find(l => /^\s*(?:error: |\[?(?:\w*Error|AssertionError)\b[^:]*\]?: )/.test(l) && !/Command failed|test failed$/.test(l)) ??
    lines.find(l => /(?:Error|error|Exception)\b.*: \S/.test(l)) ??
    ava(lines) ??
    lines.find(l => /^\s*(?:✖|●|×|not ok|\d+\) )/.test(l)) ??
    lines.find(l => l.trim() && !/^\s*(?:[ℹ#>─]|TAP version)/.test(l))
  const message = run.hung ? (run.crash ? `${run.crash} (and then the test never ended)` : 'The test never ended.') : plain((found ?? run.crash ?? 'It failed without a message.').trim())
  const kind = message.replace(/(?:[A-Za-z]:)?[\\/][^\s'"]*/g, '<path>').replace(/0x[\da-f]+|\d+(?:\.\d+)?/gi, '#').slice(0, 160)
  // the first line of the project in a stack trace
  const at = lines.map(l => /(?:\(|at |› |^\s+)((?:file:\/\/\/?)?(?:[A-Za-z]:[\\/]|\/|[\w.-]+[\\/])[^():]*:\d+):\d+\)?$/.exec(l)?.[1])
    .find(p => p && !/node_modules|node:internal/.test(p) && !slashes(p).includes(slashes(__dirname)))
  return { message, kind, at }
}

/** The first line, and if it ends with a colon ("Expected values to be strictly equal:") the values below it. */
function withValues(lines: string[]): string {
  const [what = '', ...more] = lines.map(l => l.trim()).filter(Boolean)
  if (!what.endsWith(':')) return what
  const end = more.findIndex(l => /^(?:at |code: |name: )/.test(l))
  const values = more.slice(0, end < 0 ? undefined : end)
  if (!/^\+ actual - expected/.test(values[0])) return values[0] ? `${what} ${values[0]}` : what
  // two values one below the other, or a long list with the differences somewhere inside
  const got = values.slice(1).find(l => /^\+ /.test(l))?.slice(2)
  const wanted = values.find(l => /^- /.test(l))?.slice(2)
  return got && wanted && /^\S/.test(got) && /^\S/.test(wanted) ? `${what} got ${got}, expected ${wanted}` : what.slice(0, -1)
}

/** ava writes the name of the test, a piece of the code, and only then what is wrong. */
function ava(lines: string[]): string | undefined {
  const from = lines.findIndex(l => /^\s*✘ \[fail\]: /.test(l))
  if (from < 0) return undefined
  const title = lines[from].replace(/^\s*✘ \[fail\]: /, '')
  const [what, value] = lines.slice(from + 1).map(l => l.trim()).filter(l => l && l !== '─' && !title.startsWith(l) && !/^\S+:\d+$|^\d+: /.test(l))
  return what?.endsWith(':') && value ? `${what} ${value}` : what
}

/** TAP puts messages into quotes and doubles the backslashes. */
function plain(message: string): string {
  const [, quote, text] = /^error: (['"])(.*)\1$/.exec(message) ?? []
  return quote ? text.replaceAll('\\\\', '\\') : message.replace(/^error: (?:\|-?)?/, '').replace(/^AssertionError \[ERR_ASSERTION\]: /, '')
}

/** The test runner lost its patience. That says little about the reason. */
export const outOfPatience = (run: Run) => run.hung || /[Tt]imeout of \d+ ?ms exceeded|[Tt]imed out in \d+ ?ms|Exceeded timeout of \d+ ?ms|testTimeoutFailure/.test(run.output)
