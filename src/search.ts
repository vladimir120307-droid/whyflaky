/** Looks for the smallest change that makes the test fail, and proves that it is the reason. */
import os from 'node:os'
import { Lab, failure, outOfPatience, type Run } from './lab'
import { findDates, type Days } from './dates'
import { findNumbers, type Numbers } from './numbers'
import type { Change, Event } from './plan'

export interface Count {
  failed: number
  runs: number
}

/** Something that has to happen in the right order, but does not have to. */
export interface Rival {
  op: string
  nth: number
  what?: string
  /** What has to wait: its beginning or its end. */
  point: 'start' | 'end'
}

export interface Finding {
  reason: 'slow' | 'busy' | 'pieces' | 'order' | 'fast' | 'early' | 'date' | 'zone' | 'random' | 'together' | 'several'
  /** Makes it fail. */
  changes: Change[]
  op?: string
  nth?: number
  /** How often the operation happens in one run. */
  of?: number
  what?: string
  /** How long it usually takes, and from when on the test fails. In milliseconds. */
  usual?: number
  needs?: number
  /** What comes first when it should come second. */
  rival?: Rival
  days?: Days
  zone?: string
  numbers?: Numbers
  /** How many runs at once. */
  jobs?: number
  message: string
  /** Where the test noticed it. */
  at?: string
  kind: string
  /** The same message was seen without any change. */
  seen: boolean
  proof: { with: Count; without: Count; restored?: Count }
  /** One run of each kind, for the picture. */
  passes: Event[]
  fails: Event[]
}

export interface Result {
  command: string[]
  runs: number
  seconds: number
  /** Without any change. */
  normal: Count
  /** Fails every time or has nothing to look at. */
  always?: string
  findings: Finding[]
}

export interface Options {
  /** How many seconds to look. */
  time: number
  jobs?: number
  proofs: number
  say: (text: string, done?: number, of?: number) => void
}

export const kindOf = (op: string) => op.replace(/ (?:\S+:\d+:\d+)(?: < .*)?$/, '')
export const placesOf = (op: string) => op.slice(kindOf(op).length + 1).split(' < ')
/** Asking what time it is takes no time, but the time before it can be long. */
const isClock = (op: string) => op.startsWith('clock ')
/** Steps inside Node. Your own call says more. */
const isInner = (op: string) => /^(data|connect|connection|upgrade|request|dns\.\w+|file\.\w+|worker \w+) /.test(op)
/** Started by a package, without any line of yours. */
const isForeign = (op: string) => placesOf(op).every(p => p.startsWith('node_modules/'))
const isTimer = (op: string) => /^set(Timeout|Interval|Immediate) /.test(op)
const id = (e: { op: string; nth: number }) => `${e.op} #${e.nth}`
const median = (list: number[]) => list.sort((a, b) => a - b)[list.length >> 1] ?? 0

type Single = Extract<Change, { op: string; nth?: number }>

export class Search {
  readonly normal: Run[] = []
  private until = Infinity
  private readonly start = performance.now()

  constructor(readonly lab: Lab, readonly command: string[], readonly options: Options) {}

  async find(): Promise<Result> {
    const { lab, options } = this
    options.say('Running the test as it is')
    const first = await lab.run()
    this.normal.push(first)
    lab.limit = Math.min(60_000, first.ms * 3 + 6000)
    if (!first.ok) {
      for (let i = 0; i < 4; i++) this.normal.push(await lab.run())
      if (this.normal.every(r => !r.ok)) return this.result([], failure(first).message)
    }

    // several at the same time, if there is room and if they do not get in each other's way
    const room = Math.min(os.availableParallelism() / 2, (os.freemem() * 0.6) / Math.max(first.memory, 60e6), 12)
    lab.jobs = Math.max(1, Math.floor(options.jobs ?? room))
    const findings: Finding[] = []
    const crowd = async () => present(await lab.all(Array.from({ length: Math.max(lab.jobs, 6) }, () => [])))
    const crowded = await crowd()
    this.normal.push(...crowded)
    if (lab.jobs > 1 && this.normal.slice(1).some(r => !r.ok)) {
      const jobs = lab.jobs
      lab.jobs = 1
      const alone = present(await lab.all(Array.from({ length: 6 }, () => [])))
      this.normal.push(...alone)
      let together = crowded.filter(r => !r.ok)
      let sure = together.length > 1
      if (alone.every(r => r.ok) && together.length === 1) {
        // Only once. Two at a time do not always meet, so look again with four. If they get in each other's way,
        // many of them fail. If only a few do, the computer was busy.
        lab.jobs = Math.max(4, jobs)
        const more = await crowd()
        this.normal.push(...more)
        together = more.filter(r => !r.ok)
        sure = together.length * 3 >= more.length
      }
      if (sure && alone.every(r => r.ok)) {
        findings.push(await this.together(together, Math.max(lab.jobs, jobs), alone))
        lab.jobs = 1
      } else lab.jobs = Math.max(1, jobs >> 1)
    }

    lab.limit = Math.min(60_000, 2 * Math.max(...this.normal.filter(r => r.ok).map(r => r.ms)) + 1500)
    this.until = performance.now() + options.time * 1000
    const failing = await this.disturb()
    findings.push(...(await this.explain(failing)))
    // the failure that everybody knows is explained, or there is no time left
    if (findings.some(f => f.seen && f.proof.with.failed === f.proof.with.runs) || (findings.length && this.hurry)) return this.result(findings)
    const values = await lab.run([], { values: true })
    const readers = (kind: string) => [...new Set(values.events.filter(e => kindOf(e.op) === kind && !isForeign(e.op)).map(e => e.op))]
    if (readers('Date').length) findings.push(...(await findDates(this, readers('Date'))).filter(f => convincing(f.proof)))
    if (readers('Math.random').length) findings.push(...(await findNumbers(this)).filter(f => convincing(f.proof)))
    return this.result(findings)
  }

  private result(findings: Finding[], always?: string): Result {
    const rank = (f: Finding) => (f.seen ? 0 : 1000) + (f.proof.with.failed < f.proof.with.runs ? 500 : 0) + Math.min(400, (f.needs ?? 10) - (f.usual ?? 0))
    return {
      command: this.command,
      runs: this.lab.runs,
      seconds: (performance.now() - this.start) / 1000,
      normal: count(this.normal),
      always,
      findings: findings.sort((a, b) => rank(a) - rank(b)),
    }
  }

  /** Fails only next to other runs of the same test. What do they all want? */
  private async together(runs: Run[], jobs: number, alone: Run[]): Promise<Finding> {
    const [a, b] = await Promise.all([1, 2].map(() => this.lab.run([], { values: true })))
    const both = a.claims.filter(x => b.claims.some(y => y.op === x.op && y.what === x.what))
    // a port first, then a file, then a folder
    const rank = (e: Event) => (e.op.startsWith('port ') ? 0 : both.some(o => o.what!.startsWith(e.what!) && o.what !== e.what) ? 2 : 1)
    const [claim] = both.sort((x, y) => rank(x) - rank(y))
    return { ...this.base(runs[0]), reason: 'together', changes: [], jobs, op: claim?.op, what: claim?.what, proof: { with: { failed: runs.length, runs: Math.max(jobs, 6) }, without: count(alone) }, fails: runs[0].events }
  }

  base(run: Run) {
    const { message, kind, at } = failure(run)
    return { message, kind, at, seen: this.normal.some(r => !r.ok && failure(r).kind === kind), passes: this.typical.events }
  }

  /** The passing run that shows most. A process that is stopped early does not get to write everything down. */
  get typical(): Run {
    const size = (r: Run) => new Set(r.events.filter(e => e.end).map(id)).size
    return this.normal.filter(r => r.ok).reduce((best, r) => (size(r) > size(best) ? r : best))
  }

  get timeLeft() {
    return this.until - performance.now()
  }

  /** Explaining may take as long again as looking. After that it has to be quick and rough. */
  private get hurry() {
    return this.timeLeft < -this.options.time * 1000
  }

  // ---------------------------------------------------------------- finding something that makes it fail

  /** Every operation on its own, a bit slower than usual, and a few things that concern all of them. */
  private async disturb(): Promise<{ changes: Change[]; run: Run }[]> {
    const { events } = this.typical
    const ops = new Map<string, number>()
    for (const e of events) ops.set(e.op, Math.max(ops.get(e.op) ?? 0, e.nth))
    // operations that happen often get less, so that the test does not run out of time
    const share = (op: string, ms: number) => Math.max(2, Math.round(Math.min(ms, 3000 / ops.get(op)!)))
    // your own code first, then the packages
    const names = [...ops.keys()].sort((a, b) => Number(isForeign(a)) - Number(isForeign(b)))
    const work = names.filter(op => !isTimer(op) && !isClock(op))
    const plans: Change[][] = [[{ do: 'early' }], [{ do: 'timers', times: 4 }]]
    if (work.some(op => op.startsWith('fs.readdir '))) for (const seed of [0, 1, 2]) plans.push([{ do: 'list', seed }])
    for (const ms of [300, 40]) {
      for (const op of work) plans.push([{ do: 'late', op, ms: share(op, ms) }])
      for (const op of names) plans.push([{ do: 'busy', op, ms: share(op, ms) }])
      if (ms === 300) for (const op of work) if (/^data /.test(op)) plans.push([{ do: 'split', op, at: 'middle' }], [{ do: 'split', op, at: 'body' }])
    }
    for (const op of work) if (/^(fs|file|crypto|zlib|dns)\./.test(op)) plans.push([{ do: 'answer', op, ms: share(op, 300) }])
    for (let i = 0; i < Math.min(12, work.length - 1); i++) {
      plans.push(work.filter(() => Math.random() < 0.5).map(op => ({ do: 'late', op, ms: share(op, [300, 40][i % 2]) })))
    }

    const failing: { changes: Change[]; run: Run }[] = []
    let done = 0
    await this.lab.all(plans, (run, i) => {
      if (!run.ok) failing.push({ changes: plans[i], run })
      this.options.say(`Looking at ${names.length} places`, ++done, plans.length)
    }, this.until)
    return failing
  }

  // ---------------------------------------------------------------- finding out why

  /** One finding for every message: the operation that needs the least delay. */
  private async explain(failing: { changes: Change[]; run: Run }[]): Promise<Finding[]> {
    const size = (c: Change[]) => c.length * 1e4 + Math.max(...c.map(x => ('ms' in x ? x.ms : 0)))
    const cost = (f: Finding) => (f.needs ?? 0) - (f.usual ?? 0) + (f.reason === 'busy' ? 20 : 0) + (f.op && isInner(f.op) ? 20 : 0)
    const kinds = Map.groupBy(failing, f => failure(f.run).kind)
    const seen = (kind: string) => this.normal.some(r => !r.ok && failure(r).kind === kind)
    const order = [...kinds].sort(([a, x], [b, y]) =>
      Number(seen(b)) - Number(seen(a)) || Number(outOfPatience(x[0].run)) - Number(outOfPatience(y[0].run)) || y.length - x.length)
    const findings: Finding[] = []
    for (const [kind, list] of order.slice(0, 4)) {
      if (findings.length && this.hurry) break
      // every operation once, with the smallest delay that was enough, and larger ones in case that was luck
      const ops = Map.groupBy(list.sort((a, b) => size(a.changes) - size(b.changes)), ({ changes: [c, ...more] }) =>
        more.length ? 'several' : 'op' in c ? `${c.do === 'answer' ? 'late' : c.do} ${c.op}` : c.do)
      const measure = async (tries: { changes: Change[]; run: Run }[]) => {
        for (const f of tries.slice(0, 3)) {
          const found = await this.measure(f.changes, f.run)
          if (found) return found
        }
        return undefined
      }
      const slow = [...ops.entries()].filter(([k]) => /^(late|busy) /.test(k)).map(([, f]) => f)
      const other = [...ops.entries()].filter(([k]) => !/^(late|busy|split) |^several$/.test(k)).map(([, f]) => f)
      const rest = [...ops.entries()].filter(([k]) => /^(split |several$)/.test(k)).map(([, f]) => f)
      // the same cause with another message
      const [first] = slow[0]?.[0].changes ?? []
      if (first && 'op' in first && findings.some(f => f.op === first.op)) continue
      const measured: Finding[] = []
      for (const f of slow) {
        if (measured.length === 3 || (measured.length && this.hurry)) break
        this.options.say(`Looking for the smallest cause of "${kind.slice(0, 40)}"`)
        const found = await measure(f)
        if (found) measured.push(found)
      }
      let explained = false
      for (const f of measured.sort((a, b) => cost(a) - cost(b))) {
        const found = await this.complete(f)
        if (!convincing(found.proof)) continue
        findings.push(found)
        explained = true
        break
      }
      // data in pieces and several delays at once only matter if one delay does not explain it
      for (const f of [...other, ...(explained ? [] : rest)]) {
        const found = await measure(f)
        if (found) {
          const proven = await this.complete(found)
          if (convincing(proven.proof)) {
            findings.push(proven)
            break
          }
        }
      }
      if (findings.some(f => f.seen)) break
    }
    return findings
  }

  /** Makes sure that it is no coincidence, and finds out how little is enough. */
  private async measure(changes: Change[], run: Run): Promise<Finding | undefined> {
    const { lab } = this
    const fails = this.same(run)
    if (!fails(await lab.run(changes)) && !fails(await lab.run(changes))) return undefined
    for (let i = changes.length - 1; i >= 0 && changes.length > 1; i--) {
      const less = changes.filter((_, k) => k !== i)
      if (fails(await lab.run(less))) changes = less
    }
    const found = { ...this.base(run), changes, fails: run.events } as Finding
    if (changes.length > 1) return { ...found, reason: 'several' }
    const [c] = changes
    if (c.do === 'timers') return this.fast(found, c.times, fails)
    if (c.do === 'early') return { ...found, reason: 'early' }
    if (c.do === 'list') {
      const list = run.events.find(e => e.op.startsWith('fs.readdir '))
      return { ...found, reason: 'order', op: list?.op, nth: 1, what: list?.what }
    }
    let single = c as Single
    const { events } = this.typical
    const mine = events.filter(e => e.op === single.op)
    if (mine.length > 1) {
      const tries = mine.slice(0, 12).map(e => ({ ...single, nth: e.nth, ...('ms' in single && { ms: Math.max(single.ms, 40) }) }))
      const runs = await lab.all(tries.map(t => [t]))
      const hit = tries.findIndex((_, i) => fails(runs[i]))
      if (hit >= 0) single = tries[hit]
    }
    const nth = single.nth ?? 1
    Object.assign(found, {
      reason: single.do === 'busy' ? 'busy' : single.do === 'split' ? 'pieces' : 'slow',
      changes: [single],
      op: single.op,
      nth: single.nth,
      of: mine.length,
      what: mine.find(e => e.nth === nth)?.what,
    })
    if (!('ms' in single)) return found

    let pass = 0
    let fail = single.ms
    for (let round = 0; round < 6 && fail - pass > Math.max(1, fail * (this.hurry ? 0.3 : 0.05)); round++) {
      const steps = Math.max(1, Math.min(lab.jobs, 7))
      const grid = Array.from({ length: steps }, (_, i) => pass + ((fail - pass) * (i + 1)) / (steps + 1))
      const runs = await lab.all(grid.map(ms => [{ ...single, ms } as Change]))
      const at = runs.findIndex(fails)
      if (at >= 0) [fail, found.fails] = [grid[at], runs[at]!.events]
      const before = at < 0 ? steps - 1 : at - 1
      if (before >= 0) {
        pass = grid[before]
        if (runs[before]!.ok) found.passes = runs[before]!.events
      }
    }
    const times = this.normal.filter(r => r.ok).flatMap(r => r.events.filter(e => e.op === single.op && e.nth === nth && e.end).map(e => e.end! - e.start))
    found.usual = median(times)
    found.needs = isTimer(single.op) || single.do === 'busy' ? fail : found.usual + fail
    found.changes = [{ ...single, ms: fail }]
    return found
  }

  /** Finds out what was overtaken, and proves the whole story. */
  private async complete(found: Finding): Promise<Finding> {
    const [c] = found.changes
    if (found.changes.length > 1 || !('ms' in c)) return this.prove(found)
    const fails = (r?: Run) => !!r && !r.ok
    // a bit more than just enough, so that it does not depend on luck
    const margins = [c.ms * 1.3 + 15, c.ms * 2 + 40, c.ms * 3 + 100].map(Math.ceil)
    for (;;) {
      const change = { ...(c as Single), ms: margins.shift()! } as Single & { ms: number }
      if (margins.length && !(await this.lab.all([1, 2, 3, 4].map(() => [change]))).every(fails)) continue
      found.changes = [change]
      if (change.do !== 'busy') found.rival ??= await this.rival(found, change, change.nth ?? 1)
      const proven = await this.prove(found)
      if (!margins.length || proven.proof.with.failed >= proven.proof.with.runs * 0.9) return proven
    }
  }

  /** The same failure again? A test that never fails on its own fails because of the change, whatever it says. */
  private same(run: Run) {
    const { kind } = failure(run)
    const solid = this.normal.every(r => r.ok)
    return (r?: Run) => !!r && !r.ok && (solid || failure(r).kind === kind || (outOfPatience(r) && outOfPatience(run)))
  }

  /**
   * What was second in the runs that pass and first in the runs that fail? It overtook the slow operation, or
   * something that comes after it. If the test passes again when it has to wait as well, it is the one.
   */
  private async rival(found: Finding, change: Single & { ms: number }, nth: number): Promise<Rival | undefined> {
    const points = (events: Event[]) => {
      const zero = events[0]?.start ?? 0
      return new Map(events.flatMap(e => [[`${id(e)} start`, e.start - zero], [`${id(e)} end`, (e.end ?? Infinity) - zero]] as [string, number][]))
    }
    const fail = points(found.fails)
    const tried = new Set<string>()
    // The run that only just passed shows the least. If it was too close, the two have changed places in it already:
    // the file is there, but nobody has been told yet. Then a usual run has to do.
    for (const passes of new Set([found.passes, this.typical.events])) {
      const pass = points(passes)
      const slow = passes.filter(e => fail.has(`${id(e)} end`) && !isClock(e.op)).map(e => `${id(e)} end`)
      const rivals: (Rival & { gap: number })[] = []
      for (const e of found.fails) {
        if ((e.op === change.op && e.nth === nth) || !pass.has(`${id(e)} start`) || isClock(e.op) || tried.has(id(e))) continue
        for (const point of ['start', 'end'] as const) {
          const me = `${id(e)} ${point}`
          // the narrowest escape
          const gaps = slow.filter(o => o !== me && pass.get(o)! < pass.get(me)! && fail.get(o)! > fail.get(me)!).map(o => fail.get(o)! - fail.get(me)!)
          if (gaps.length) rivals.push({ op: e.op, nth: e.nth, what: e.what, point, gap: Math.min(...gaps) })
        }
      }
      // two of a kind are the easiest to understand
      const rank = (r: Rival) => (kindOf(r.op) === kindOf(change.op) && r.point === 'end' ? 0 : isTimer(r.op) ? 1 : isInner(r.op) ? 3 : 2)
      rivals.sort((a, b) => rank(a) - rank(b) || a.gap - b.gap)
      const tries = [...new Map(rivals.map(r => [id(r), r])).values()].slice(0, this.hurry ? 4 : 10)
      const runs = await this.lab.all(tries.map(r => [change, { do: 'late', op: r.op, nth: r.nth, ms: change.ms * 2 } as Change]))
      for (const [i, r] of tries.entries()) {
        tried.add(id(r))
        if (!runs[i]?.ok) continue
        const more = await this.lab.all([1, 2, 3].map(() => [change, { do: 'late', op: r.op, nth: r.nth, ms: change.ms * 2 } as Change]))
        if (!more.every(m => m?.ok)) continue
        found.passes = passes
        return { op: r.op, nth: r.nth, what: r.what, point: r.point }
      }
    }
    return undefined
  }

  /** Everything else was faster than a timer. Which one? */
  private async fast(found: Finding, times: number, fails: (r?: Run) => boolean): Promise<Finding> {
    found.reason = 'fast'
    const { events } = this.typical
    const timers = events.filter(e => isTimer(e.op) && e.end).slice(0, 24)
    const tries = timers.map(e => ({ do: 'late' as const, op: e.op, nth: e.nth, ms: Math.max(30, Number(e.what ?? 1) * (times - 1)) }))
    const runs = await this.lab.all(tries.map(t => [t]))
    const hit = tries.findIndex((_, i) => fails(runs[i]))
    if (hit < 0) return found
    const { op, nth, what } = timers[hit]
    return { ...found, op, nth, what, fails: runs[hit]!.events, rival: await this.rival({ ...found, fails: runs[hit]!.events }, tries[hit], nth) }
  }

  /** Several runs with the cause, without it, and with the order restored. */
  async prove(found: Finding): Promise<Finding> {
    const proofs = this.hurry ? Math.ceil(this.options.proofs / 2) : this.options.proofs
    const jobs = this.lab.jobs
    this.lab.jobs = Math.max(1, Math.ceil(jobs / 2))
    const { rival, changes } = found
    const restored: Change[] | undefined = rival && changes[0] && 'ms' in changes[0]
      ? [...changes, { do: 'late', op: rival.op, nth: rival.nth, ms: changes[0].ms * 2 }]
      : undefined
    // a run that never ends costs a lot of time
    const plans = Array.from({ length: /never ended/.test(found.message) ? Math.ceil(proofs / 2) : proofs }, () => [changes, [], ...(restored ? [restored] : [])]).flat()
    const runs = await this.lab.all(plans)
    this.lab.jobs = jobs
    const of = (plan: Change[]) => count(present(runs.filter((_, i) => plans[i] === plan)))
    const without = present(runs.filter((_, i) => plans[i] !== changes && plans[i] !== restored))
    this.normal.push(...without)
    // what it says most of the time
    const failed = present(runs.filter((r, i) => plans[i] === changes && r && !r.ok))
    const [usual] = [...Map.groupBy(failed, r => failure(r).kind).values()].sort((a, b) => b.length - a.length)
    return { ...found, ...(usual && { ...this.base(usual[0]), passes: found.passes }), proof: { with: of(changes), without: count(without), ...(restored && { restored: of(restored) }) } }
  }
}

const convincing = ({ with: a, without: b }: Finding['proof']) => a.failed / a.runs >= 0.7 && a.failed / a.runs - b.failed / b.runs >= 0.5
export const present = <T>(list: (T | undefined)[]): T[] => list.filter((x): x is T => x !== undefined)
export const count = (runs: Run[]): Count => ({ failed: runs.filter(r => !r.ok).length, runs: runs.length })
