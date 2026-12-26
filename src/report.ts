/** Says in plain words what was found. */
import fs from 'node:fs'
import path from 'node:path'
import { kindOf, placesOf, type Count, type Finding, type Result } from './search'
import type { Event } from './plan'

export const time = (ms: number) =>
  ms >= 1000 ? `${+(ms / 1000).toFixed(ms < 9950 ? 1 : 0)} s` : ms >= 10 ? `${Math.round(ms)} ms` : `${+ms.toFixed(1)} ms`

/** A name for an operation, for example "the timer of 50 ms". */
export function name(op: string, what?: string): string {
  const kind = kindOf(op)
  // the port of a test server is another one every time
  const of = what ? ` ${what.replace(/(?:https?:\/\/)?(?:localhost|127\.0\.0\.1|\[?::1\]?):\d+(?=\/)/, '')}` : ''
  switch (kind) {
    case 'setTimeout': return `the timer of ${time(Number(what ?? 0))}`
    case 'setInterval': return `the interval of ${time(Number(what ?? 0))}`
    case 'request': return `the request${of}`
    case 'data': return `the data${of}`
    case 'upgrade': return `the upgrade request${of}`
    case 'connect': return `the connection${of}`
    case 'connection': return 'the connection to the server'
    case 'file': return path.relative(process.cwd(), what!).replaceAll('\\', '/')
    case 'child process': return `the program${of}`
    case 'clock': return 'the clock is read'
    case 'http.get': case 'http.request': case 'https.get': case 'https.request': return `the answer to${of}`
    default: return /^fs\./.test(kind) && of ? `${kind} of${of}` : kind + of
  }
}

/** The line that says most: where the operation is, but for a timer the line that names the time, like `sleep(50)`. */
export function placeOf(op: string, what: string | undefined, cwd: string): string {
  const places = placesOf(op).map(p => p.replace(/:\d+$/, ''))
  if (!kindOf(op).startsWith('set')) return places[0]
  const number = new RegExp(`\\b${what}\\b`)
  return places.find(p => what && number.test(code(p, cwd)?.replaceAll('_', '') ?? '')) ?? places.at(-1)!
}

function code(place: string, cwd: string): string | undefined {
  const m = /^(.*):(\d+)$/.exec(place)!
  try {
    return fs.readFileSync(path.resolve(cwd, m[1]), 'utf8').split('\n')[Number(m[2]) - 1]?.trim()
  } catch {
    return undefined
  }
}

const short = (file: string, cwd: string) => {
  const full = file.replace(/^file:\/\/\/?(?=[A-Za-z]:|\/)/, '')
  return (path.isAbsolute(full) ? path.relative(cwd, full) : full).replaceAll('\\', '/')
}

const of = (c: Count) => `${c.failed} of ${c.runs}`
const share = (x: number) => (x >= 0.1 ? `${Math.round(x * 100)}%` : x >= 0.001 ? `${+(x * 100).toPrecision(1)}%` : 'less than 0.1%')

const DATE = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
const TIME = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' })

/** When it fails, for example "every day between 00:00 and 05:00". */
export function when(f: Finding): string {
  const { from, to, again } = f.days!
  if (!to) return `from ${DATE.format(from)} on`
  const more = f.days!.others.map(t => new Date(t)).filter(d => d.getTime() - from < 400 * 86_400_000).slice(0, 4)
  const short = (d: Date) => d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long' })
  // the same day of the next year is no other day
  const others = [...new Set(more.map(short))].filter(day => day !== short(new Date(from)))
  const also = others.length ? `, and also on ${others.join(', ')}` : ''
  const [a, b] = [new Date(from), new Date(to)]
  const span = to - from
  const midnight = (d: Date) => d.getHours() === 0 && d.getMinutes() === 0
  if (again.day && span < 86_400_000) return `every day between ${TIME.format(from)} and ${TIME.format(to)}`
  if (again.day && again.year) return `on any other day than today`
  const last = new Date(to - 1)
  const days = Math.round(span / 86_400_000)
  if (midnight(a) && midnight(b)) {
    if (again.last && days === 1) return 'on the last day of a month'
    if (again.month && b.getDate() === 1) return days === 1 ? `on the ${ordinal(a.getDate())} of a month` : `from the ${ordinal(a.getDate())} of a month to its end`
    if (again.week && days < 7) {
      const day = (d: Date) => d.toLocaleDateString('en-GB', { weekday: 'long' })
      return days === 1 ? `every ${day(a)}` : `every week from ${day(a)} to ${day(last)}`
    }
    const date = (d: Date) => d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', ...(!again.year && { year: 'numeric' }) })
    return `${days === 1 ? `on ${date(a)}` : `from ${date(a)} to ${date(last)}`}${also || (again.year ? ', every year' : '')}`
  }
  return `between ${DATE.format(from)} and ${DATE.format(to)}${also}`
}

const ordinal = (n: number) => n + (n % 100 > 10 && n % 100 < 14 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th')

/** What happens, in one or two sentences. */
export function story(f: Finding): string {
  const it = f.op ? name(f.op, f.what) : ''
  const which = f.nth && f.of && f.of > 1 ? ` (number ${f.nth} of ${f.of})` : ''
  const usually = f.usual !== undefined ? ` Usually it takes ${time(f.usual)}.` : ''
  const rival = f.rival && name(f.rival.op, f.rival.what)
  const first = !f.rival ? '' : /^set(Timeout|Interval)/.test(f.rival.op) ? ` Then ${rival} goes off first.`
    : f.rival.point === 'start' ? ` Then ${rival} begins too early.` : ` Then ${rival} is done first.`
  const arrives = /^(data|request|upgrade|connection|worker \w+|fs\.watch) /.test(f.op ?? '')
  switch (f.reason) {
    case 'slow': return arrives ? `The test fails when ${it}${which} arrives ${time(f.needs!)} later than usual.${first}`
      : `The test fails when ${it}${which} takes longer than ${time(f.needs!)}.${usually}${first}`
    case 'busy': return `The test fails when the computer is busy for ${time(f.needs!)} just before ${it}${which}.`
    case 'pieces': return `The test fails when ${it}${which} arrives in two pieces. A network may cut it anywhere.`
    case 'order': return 'The test fails when the folder is listed in another order. The order is different on every system.'
    case 'fast': return f.op ? `The test fails when everything else is faster than ${it}${which}.${first}` : 'The test fails when timers take longer than everything else.'
    case 'early': return 'The test fails when timers go off a millisecond early, and Node sometimes does that.'
    case 'date': return `The test fails ${when(f)}.`
    case 'zone': return `The test fails in the time zone ${f.zone}.`
    case 'random': {
      const n = f.numbers!
      if (!f.op) return `The test fails for ${share(n.share)} of all random numbers.`
      if (n.range) return `The test fails when Math.random() is between ${+n.range[0].toPrecision(3)} and ${+n.range[1].toPrecision(3)}. That is ${share(n.share)} of all numbers.`
      return `The test fails for some random numbers, for example ${+n.example.toPrecision(6)}. ${n.share ? `That is about ${share(n.share)} of them.` : 'They are very rare.'}`
    }
    case 'together': return `The test fails when it runs several times at once. ${!f.op ? 'The runs share something: a port, a file or a database.' : kindOf(f.op) === 'port' ? `All of them want the port ${f.what}.` : `All of them write to ${name(f.op, f.what)}.`}`
    case 'several': return `The test fails when ${f.changes.length} things are slower at the same time.`
  }
}

/** Two operations as bars on one line of time, 40 characters wide. */
export function lanes(f: Finding, events: Event[]): [string, string] | undefined {
  if (!f.rival || !f.op) return undefined
  const get = (op: string, nth: number) => events.find(e => e.op === op && e.nth === nth)
  const a = get(f.op, f.nth ?? 1)
  const b = get(f.rival.op, f.rival.nth)
  if (!a || !b) return undefined
  const begin = Math.min(a.start, b.start)
  const all = [f.passes, f.fails].flatMap(list => {
    const x = list.find(e => e.op === f.op && e.nth === (f.nth ?? 1))
    const y = list.find(e => e.op === f.rival!.op && e.nth === f.rival!.nth)
    const zero = Math.min(x?.start ?? Infinity, y?.start ?? Infinity)
    return [x?.end, y?.end].filter(t => t !== undefined).map(t => t - zero)
  })
  const scale = 38 / Math.max(...all, 0.001)
  const bar = (e: Event) => {
    const from = Math.min(39, Math.round((e.start - begin) * scale))
    const to = e.end === undefined ? 40 : Math.max(from + 1, Math.round((e.end - begin) * scale))
    return ' '.repeat(from) + '\u2501'.repeat(to - from) + (e.end === undefined ? '\u2026' : '\u25cf')
  }
  return [bar(a), bar(b)]
}

export function report(result: Result, cwd: string, color: boolean): string {
  const paint = (n: number) => (s: string) => (color ? `\x1b[${n}m${s}\x1b[0m` : s)
  const [bold, dim, red, green, yellow] = [1, 2, 31, 32, 33].map(paint)
  const lines: string[] = ['']
  const { normal } = result
  if (result.always) {
    lines.push(bold('This test is not flaky: it fails every time.'), '', `  ${red(result.always)}`, '')
    return lines.join('\n')
  }
  lines.push(dim(`${result.runs} runs in ${Math.round(result.seconds)} s. Without any change ${normal.failed ? `${of(normal)} failed` : `all ${normal.runs} passed`}.`), '')
  if (!result.findings.length) {
    lines.push(bold('No reason found.'), 'The test passed with slow files, slow answers, a busy computer, other days and other random numbers.', '')
    return lines.join('\n')
  }
  const line = (place: string) => {
    const text = code(place, cwd)
    return `    ${yellow(place)}${text ? `  ${text.slice(0, 100)}` : ''}`
  }
  result.findings.forEach((f, i) => {
    lines.push(bold(`${result.findings.length > 1 ? `${i + 1}. ` : ''}${story(f)}`), '')
    const ops: [string | undefined, string?][] = f.reason === 'several' ? f.changes.map(c => ['op' in c ? c.op : undefined]) : [[f.op, f.what], [f.rival?.op, f.rival?.what]]
    const places = ops.flatMap(([op, what]) => (op ? [[placeOf(op, what, cwd), placesOf(op).at(-1)!.replace(/:\d+$/, '')]] : []))
    // the same line twice says nothing: then the lines that called it, too
    const twins = new Set(places.map(([p]) => p)).size < places.length
    lines.push(...[...new Set(places.flatMap(([p, caller]) => (twins ? [p, caller] : [p])))].map(line))
    if (f.op || f.changes.length > 1) lines.push('')
    const [a, b] = [lanes(f, f.passes), lanes(f, f.fails)]
    if (a && b && f.op && f.rival) {
      const names = [name(f.op, f.what), name(f.rival.op, f.rival.what)].map(n => n.replace(/^the /, '')).map(n => (n.length > 24 ? n.slice(0, 23) + '\u2026' : n).padEnd(24))
      lines.push(`    ${green('passes')}  ${names[0]}  ${a[0]}`, `            ${dim(names[1])}  ${dim(a[1])}`)
      lines.push(`    ${red('fails')}   ${names[0]}  ${b[0]}`, `            ${dim(names[1])}  ${dim(b[1])}`, '')
    }
    lines.push(`    ${red(f.message.slice(0, 200))}`)
    if (f.at) lines.push(`    ${dim(`at ${short(f.at, cwd)}`)}`)
    if (f.seen) lines.push(`    ${dim('The same message came up without any change.')}`)
    const { proof } = f
    lines.push('', `    Proof: ${of(proof.with)} runs fail like this, ${of(proof.without)} without it${proof.restored ? `, ${of(proof.restored)} if the other one waits too` : ''}.`, '')
  })
  lines.push(dim('Fixed it? "whyflaky again" repeats exactly this and tells you.'), '')
  return lines.join('\n')
}
