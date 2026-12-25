/**
 * What is different in one run of the test. Every change is something that also happens on its own: a slow disk,
 * a busy computer, a cable that delivers in two pieces, another day.
 *
 * An operation is named after its kind and the lines of your code that started it, for example
 * `fs.writeFile src/store.js:14:12`.
 */
export type Change =
  /** The operation starts later than usual, so its effect and its answer come later. Timers go off later. */
  | { do: 'late'; op: string; nth?: number; ms: number }
  /** Only the answer comes later. */
  | { do: 'answer'; op: string; nth?: number; ms: number }
  /** The computer is busy with something else just before the answer is handled. */
  | { do: 'busy'; op: string; nth?: number; ms: number }
  /** Data arrives in two pieces, cut in the middle or between the head and the body of an HTTP message. */
  | { do: 'split'; op: string; nth?: number; at: 'middle' | 'body' }
  /** A folder is listed in another order. */
  | { do: 'list'; op?: string; seed: number }
  /** All timers take this many times longer, which means that everything else is faster. */
  | { do: 'timers'; times: number }
  /** Timers go off a millisecond early. Node does that: github.com/nodejs/node/issues/26578 */
  | { do: 'early' }
  /** The clock shows another time, in milliseconds from now. */
  | { do: 'date'; shift: number; op?: string }
  | { do: 'zone'; zone: string }
  /** Random numbers start from this seed. `fixed` replaces single ones. */
  | { do: 'random'; seed: number; fixed?: { op: string; nth?: number; value: number }[] }

export interface Plan {
  /** The folder for the list of events. */
  log: string
  changes: Change[]
  /** Also write down who reads the clock, who asks for random numbers, and which ports and files the test wants. */
  values?: boolean
}

/** One operation, as it happened. Times are in milliseconds since 1970. */
export interface Event {
  op: string
  nth: number
  start: number
  /** Missing if the test was over first. */
  end?: number
  /** For example the file name or the address. */
  what?: string
}
