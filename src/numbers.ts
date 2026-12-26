/** Which random number makes the test fail? */
import { failure, type Run } from './lab'
import { present, type Finding, type Search } from './search'
import type { Change } from './plan'

export interface Numbers {
  /** One that fails. */
  example: number
  /** All of these fail. Missing if they are spread out. */
  range?: [number, number]
  /** How many of all random numbers fail, from 0 to 1. */
  share: number
}

export async function findNumbers(search: Search): Promise<Finding[]> {
  const { lab, options } = search
  const seeds = Array.from({ length: 40 }, (_, i) => i + 1)
  let done = 0
  const runs = await lab.all(seeds.map(seed => [{ do: 'random', seed }]), () => options.say('Trying other random numbers', ++done, seeds.length))
  const good = seeds.findIndex((_, i) => runs[i]?.ok)
  let bad = seeds.findIndex((_, i) => runs[i] && !runs[i]!.ok)
  if (good < 0) return []
  const drawn = (run: Run) => run.events.filter(e => e.op.startsWith('Math.random ')).map(e => ({ op: e.op, nth: e.nth, value: Number(e.what) }))
  const plan = (fixed: { op: string; nth?: number; value: number }[]): Change[] => [{ do: 'random', seed: seeds[good], fixed }]
  const failed = present(runs).filter(r => !r.ok).length

  // the numbers of a run that fails, one at a time in a run that passes
  let culprit: { op: string; nth?: number; value: number } | undefined
  let run: Run | undefined
  const first = (tries: { op: string; nth?: number; value: number }[], results: (Run | undefined)[]) => {
    const i = tries.findIndex((_, k) => results[k] && !results[k]!.ok)
    if (i >= 0) [culprit, run] = [tries[i], results[i]]
  }
  if (bad >= 0) {
    const tries = drawn(runs[bad]!).slice(0, 40)
    first(tries, await lab.all(tries.map(t => plan([t]))))
  } else {
    // nothing so far: the ends of the range, and numbers that are round
    const ops = [...new Set(drawn(runs[good]!).map(d => d.op))].slice(0, 10)
    const tries = ops.flatMap(op => [0, 0.5, 0.25, 0.1, 1 - 2 ** -53, 0.001, 0.999].map(value => ({ op, value })))
    first(tries, await lab.all(tries.map(t => plan([t]))))
  }
  if (!culprit || !run) {
    if (bad < 0) return []
    const found = { ...search.base(runs[bad]!), reason: 'random', changes: [{ do: 'random', seed: seeds[bad] }], fails: runs[bad]!.events } as Finding
    found.numbers = { example: NaN, share: failed / seeds.length }
    return [await search.prove(found)]
  }

  const { op, nth, value } = culprit
  const probe = async (values: number[]) => (await lab.all(values.map(v => plan([{ op, nth, value: v }])))).map(r => !!r && !r.ok)
  const grid = Array.from({ length: 40 }, (_, i) => (i + 0.3819) / 40)
  const hits = await probe(grid)
  const some = hits.filter(Boolean).length
  // then it is not the number but that it comes twice, and that does not happen
  if (some === grid.length) return []
  // every seed was one try more, if the number is drawn only once
  const once = drawn(runs[good]!).filter(d => d.op === op).length === 1
  const numbers: Numbers = { example: value, share: once ? (some + failed) / (grid.length + seeds.length) : some / grid.length }
  /** The number between two others at which the result changes. */
  const border = async (a: number, b: number) => {
    const [start] = await probe([a])
    for (let i = 0; i < 4; i++) {
      const steps = Array.from({ length: 7 }, (_, k) => a + ((b - a) * (k + 1)) / 8)
      const at = (await probe(steps)).findIndex(r => r !== start)
      ;[a, b] = [at === 0 ? a : steps[(at < 0 ? 7 : at) - 1], at < 0 ? b : steps[at]]
    }
    return b
  }
  const below = grid.findLastIndex((g, i) => g < value && !hits[i])
  const above = grid.findIndex((g, i) => g > value && !hits[i])
  const inside = grid.every((g, i) => !hits[i] || ((below < 0 || g > grid[below]) && (above < 0 || g < grid[above])))
  if (inside && (some > 0 || value === 0 || value > 0.99)) {
    const from = below < 0 ? 0 : await border(grid[below], value)
    const to = above < 0 ? 1 : await border(value, grid[above])
    if (to > from) {
      numbers.range = [from, to]
      numbers.share = to - from
    }
  }
  const found = {
    ...search.base(run),
    reason: 'random',
    changes: plan([{ op, nth, value }]),
    op,
    nth,
    kind: failure(run).kind,
    numbers,
    fails: run.events,
  } as Finding
  return [await search.prove(found)]
}
