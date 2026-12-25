/** On which days, at which time and in which time zone does the test fail? */
import { failure, type Run } from './lab'
import type { Finding, Search } from './search'

export interface Days {
  /** An example, in milliseconds since 1970. */
  from: number
  /** The first moment that is fine again. Missing if it stays broken. */
  to?: number
  /** `last` is the last day of every month. */
  again: { day: boolean; week: boolean; month: boolean; last: boolean; year: boolean }
  /** Other days on which it failed too. */
  others: number[]
}

const HOUR = 3_600_000
const DAY = 24 * HOUR

/** Days and times at which programs like to go wrong. */
function moments(now: number): number[] {
  const list: Date[] = []
  const today = new Date(now)
  const at = (months: number, day: number, h: number, m = 0) => new Date(today.getFullYear(), today.getMonth() + months, day, h, m)
  for (const [h, m] of [[0, 5], [3, 0], [6, 0], [12, 0], [18, 0], [23, 55]]) list.push(at(0, today.getDate() + 1, h, m))
  for (let d = 1; d < 7; d++) list.push(at(0, today.getDate() + d, today.getHours()))
  for (let m = 0; m < 13; m++) list.push(at(m, 0 + 32 - new Date(today.getFullYear(), today.getMonth() + m, 32).getDate(), 12), at(m, 1, 12))
  const year = today.getFullYear()
  const leap = [year, year + 1, year + 2, year + 3, year + 4].find(y => new Date(y, 1, 29).getDate() === 29 && new Date(y, 1, 29).getTime() > now)!
  list.push(new Date(leap, 1, 29, 12), new Date(year, 11, 31, 23, 55), new Date(year + 1, 0, 1, 0, 5))
  for (let d = 1; d < 380; d++) {
    const day = at(0, today.getDate() + d, 0)
    const next = at(0, today.getDate() + d + 1, 0)
    if (day.getTimezoneOffset() !== next.getTimezoneOffset()) list.push(at(0, today.getDate() + d, 1, 30), at(0, today.getDate() + d, 12))
  }
  for (const y of [2, 5, 10, 20]) list.push(new Date(year + y, today.getMonth(), Math.min(28, today.getDate()), today.getHours()))
  return [...new Set(list.map(d => d.getTime()))].filter(t => t > now + 60_000).sort((a, b) => a - b)
}

export async function findDates(search: Search, readers: string[]): Promise<Finding[]> {
  const { lab, options } = search
  const findings: Finding[] = []
  const now = Date.now()
  const times = moments(now)
  const at = (time: number, op?: string) => [{ do: 'date' as const, shift: Math.round(time - Date.now()), op }]
  let done = 0
  const say = () => options.say('Trying other days', ++done, times.length)
  const runs = await lab.all(times.map(t => at(t)), say)
  const bad = times.findIndex((_, i) => runs[i] && !runs[i]!.ok)
  if (bad >= 0) {
    const run = runs[bad]!
    const { kind } = failure(run)
    const fails = (r?: Run) => !!r && !r.ok
    const probe = async (list: number[]) => (await lab.all(list.map(t => at(t)))).map(fails)
    /** The moment between two others at which the result changes, to the minute. */
    const border = async (a: number, b: number, first: boolean) => {
      while (b - a > 60_000) {
        const n = Math.max(2, Math.min(lab.jobs, 7))
        const grid = Array.from({ length: n }, (_, i) => a + ((b - a) * (i + 1)) / (n + 1))
        const results = await probe(grid)
        const i = results.findIndex(r => r !== first)
        ;[a, b] = [i === 0 ? a : grid[(i < 0 ? n : i) - 1], i < 0 ? b : grid[i]]
      }
      return Math.floor(b / 60_000) * 60_000
    }
    const before = bad ? times[bad - 1] : now
    const from = await border(before, times[bad], false)
    let to: number | undefined
    let step = HOUR
    let last = times[bad]
    while (step < 400 * DAY) {
      if (!(await probe([last + step]))[0]) {
        to = await border(last, last + step, true)
        break
      }
      last += step
      step *= 3
    }
    const middle = to ? new Date((Math.max(from, times[bad] - DAY) + to) / 2) : new Date(times[bad])
    const later = (years: number, months: number, days: number) =>
      new Date(middle.getFullYear() + years, middle.getMonth() + months, middle.getDate() + days, middle.getHours(), middle.getMinutes()).getTime()
    // the 31st exists only in some months
    const month = [1, 2, 3, 4, 5].map(m => later(0, m, 0)).find(t => new Date(t).getDate() === middle.getDate()) ?? later(0, 2, 0)
    const [day, other, week, thisMonth, year, start] =
      await probe([later(0, 0, 1), later(0, 0, 3), later(0, 0, 7), month, later(1, 0, 0), month - middle.getTime() + from + HOUR])
    const single = await lab.all(readers.slice(0, 12).map(op => at(times[bad], op)))
    const op = readers.find((_, i) => fails(single[i]))
    const middleTime = middle.getTime()
    const isLast = (t: number) => new Date(t + DAY).getDate() === 1
    const lastDays = times.flatMap((t, i) => (isLast(t) && new Date(t).getHours() === 12 ? [fails(runs[i])] : []))
    const found = {
      ...search.base(run),
      reason: 'date',
      changes: at(middleTime, op),
      op,
      kind,
      days: {
        from,
        to,
        again: { day: day && other, week, month: thisMonth && start, last: isLast(middleTime) && lastDays.every(Boolean), year },
        others: times.filter((t, i) => fails(runs[i]) && (t < from || t > (to ?? 0))),
      },
      fails: run.events,
    } as Finding
    findings.push(await search.prove(found))
  }

  const zones = ['UTC', 'America/Los_Angeles', 'Asia/Kolkata', 'Pacific/Kiritimati', 'Pacific/Pago_Pago', 'Europe/Berlin']
  const results = await lab.all(zones.map(zone => [{ do: 'zone' as const, zone }]))
  const wrong = zones.findIndex((_, i) => results[i] && !results[i]!.ok)
  if (wrong >= 0) {
    const run = results[wrong]!
    findings.push(await search.prove({ ...search.base(run), reason: 'zone', changes: [{ do: 'zone', zone: zones[wrong] }], zone: zones[wrong], fails: run.events } as Finding))
  }
  return findings
}
