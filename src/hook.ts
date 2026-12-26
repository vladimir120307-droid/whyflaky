/**
 * Runs inside the tests, before anything else. It writes down which operation started and ended when, and changes
 * what the plan says. Nothing is changed without a plan.
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import child_process from 'node:child_process'
import crypto from 'node:crypto'
import dns from 'node:dns'
import fs from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import { syncBuiltinESMExports } from 'node:module'
import net from 'node:net'
import path from 'node:path'
import timers from 'node:timers'
import timersPromises from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import vm from 'node:vm'
import workers from 'node:worker_threads'
import zlib from 'node:zlib'
import type { Change, Event, Plan } from './plan'

type Any = any
type Fn = (...args: Any[]) => Any

interface Op extends Event {
  /** The place alone, without the kind. */
  place: string
  /** What the code around it goes back to. */
  outer?: Origin
  late: number
  answer: number
  busy: number
  split?: 'middle' | 'body'
}

/** Which line of the tests everything that happens now goes back to. `inside` hides the single steps of a longer operation. */
interface Origin {
  place: string
  inside?: boolean
}

const wait = setTimeout
const now = performance.now.bind(performance)
const soon = setImmediate
const { openSync, readFileSync, writeSync } = fs
const origin = new AsyncLocalStorage<Origin | undefined>()
const plan: Plan = JSON.parse(readFileSync(process.env.WHYFLAKY_PLAN!, 'utf8'))
const changes = new Map<string, Extract<Change, { op: string }>[]>()
for (const c of plan.changes) if ('op' in c && c.op) changes.set(c.op, [...(changes.get(c.op) ?? []), c as Any])
const only = <K extends Change['do']>(kind: K) => plan.changes.find((c): c is Extract<Change, { do: K }> => c.do === kind)
const slower = only('timers')?.times ?? 1
const early = only('early') ? 1 : 0

// ---------------------------------------------------------------- where it was called

const RUNNERS = new Set(['vitest', 'vite', 'vite-node', 'mocha', 'ava', 'tap', 'tape', 'c8', 'nyc', 'tsx', 'ts-node', 'esbuild',
  'rollup', 'rolldown', 'tinypool', 'npm', 'pirates', 'v8-to-istanbul', 'playwright', 'playwright-core', 'why-is-node-running'])
const RUNNER = /^(jest|@jest|@vitest|@tapjs|@babel|@swc|@swc-node|@ava|@playwright|jasmine|babel|istanbul|expect$)/
const places = new Map<string, string | undefined>()

/** `src/store.js:14:12` for your code, `+runner` or `*package/file.js:3:1` for the code of others. */
function read(line: string): string | undefined {
  const m = /(?:\(|at (?:async )?)((?:file:\/\/|[A-Za-z]:[\\/]|\/).+?):(\d+):(\d+)\)?$/.exec(line)
  if (!m) return undefined
  const file = m[1].startsWith('file://') ? fileURLToPath(m[1].replace(/\?.*$/, '')) : m[1]
  const parts = file.split(/[\\/]node_modules[\\/]/)
  if (parts.length === 1) return `${path.relative(process.cwd(), file).replaceAll('\\', '/')}:${m[2]}:${m[3]}`
  const inside = parts.at(-1)!.replaceAll('\\', '/')
  const name = /^(@[^/]+\/)?[^/]+/.exec(inside)![0]
  return RUNNERS.has(name) || RUNNER.test(name) ? '+' : `*${inside}:${m[2]}:${m[3]}`
}

/** @param own only operations that your code or a package asked for, not what Node does on its own */
function place(own = false): string | null {
  const store = origin.getStore()
  if (store?.inside) return null
  const limit = Error.stackTraceLimit
  Error.stackTraceLimit = 60
  // as text, so that the line numbers already went through the source maps of the test runner
  const stack: unknown = new Error().stack
  Error.stackTraceLimit = limit
  if (typeof stack !== 'string') return null
  const mine: string[] = []
  let other: string | undefined
  let first = true
  for (const line of stack.split('\n').slice(1)) {
    if (line.includes(__dirname)) continue
    if (line.includes('at async ')) break
    if (first && own && line.includes('node:')) return null
    first = false
    if (!places.has(line)) places.set(line, read(line))
    const p = places.get(line)
    if (!p) continue
    if (p === '+') {
      if (!mine.length) return null
      break
    }
    if (p[0] === '*') {
      if (mine.length) break
      other ??= p.slice(1)
    } else if (p.replace(/:\d+$/, '') !== mine.at(-1)?.replace(/:\d+$/, '') && mine.push(p) === 3) break
  }
  if (mine.length) return mine.join(' < ')
  if (own && !other) return null
  return store?.place ?? (other ? `node_modules/${other}` : null)
}

// ---------------------------------------------------------------- what happened

const counts = new Map<string, number>()
let lines: string[] = []
let written = 0
const file = path.join(plan.log, `${process.pid}-${workers.threadId}.jsonl`)

/** Begun, but not written down yet. */
const fresh = new Set<Op>()
let planned = false
let log: number | undefined

// at once, because some test runners stop their processes without a warning
function flush() {
  planned = false
  for (const op of fresh) note(op)
  if (lines.length) writeSync((log ??= openSync(file, 'a')), lines.join(''))
  lines = []
}

function flushSoon() {
  if (!planned) soon(flush).unref()
  planned = true
}

/** With its end if there is one. A line with an end takes the place of the one without. */
function note(op: Op, end?: number) {
  fresh.delete(op)
  if (++written > 40000) return
  const { op: name, nth, start, what } = op
  lines.push(JSON.stringify({ op: name, nth, start, end, what }) + '\n')
}

// what went wrong, even if the test runner never gets to say it
process.on('uncaughtExceptionMonitor', error => {
  lines.push(JSON.stringify({ op: 'error', nth: 0, start: time(), what: String(error?.stack ?? error).slice(0, 2000) }) + '\n')
  flush()
})
process.on('exit', () => {
  lines.push(JSON.stringify({ op: 'memory', nth: 0, start: time(), what: String(process.memoryUsage.rss()) }) + '\n')
  flush()
})

const time = () => performance.timeOrigin + now()

function begin(kind: string, what?: unknown, at: string | null = place()): Op | undefined {
  if (!at) return undefined
  const name = `${kind} ${at}`
  const nth = (counts.get(name) ?? 0) + 1
  counts.set(name, nth)
  const op: Op = { op: name, nth, start: time(), place: at, late: 0, answer: 0, busy: 0, outer: origin.getStore() }
  if (what !== undefined && what !== '') op.what = String(what).slice(0, 120)
  for (const c of changes.get(name) ?? []) {
    if ('nth' in c && c.nth !== undefined && c.nth !== nth) continue
    if (c.do === 'late' || c.do === 'answer' || c.do === 'busy') op[c.do] = c.ms
    if (c.do === 'split') op.split = c.at
  }
  fresh.add(op)
  flushSoon()
  return op
}

const cell = new Int32Array(new SharedArrayBuffer(4))

/** The answer is there: hand it over, later if the plan says so. */
function finish(op: Op, hand: () => void) {
  if (op.answer) {
    const ms = op.answer
    op.answer = 0
    wait(() => finish(op, hand), ms)
    return
  }
  if (op.busy) Atomics.wait(cell, 0, 0, op.busy)
  note(op, time())
  flushSoon()
  origin.run(op.outer, hand)
}

// ---------------------------------------------------------------- the parts of Node that take time

/** The new function takes the place of the old one and looks the same, `util.promisify` included. */
function replace(object: Any, name: string, make: (original: Fn) => Fn) {
  const original = object[name]
  if (typeof original !== 'function') return
  const changed = make(original)
  for (const key of Reflect.ownKeys(original)) {
    if (key === 'prototype') changed.prototype = original.prototype
    else Object.defineProperty(changed, key, { ...Object.getOwnPropertyDescriptor(original, key), configurable: true })
  }
  const old = Object.getOwnPropertyDescriptor(object, name)
  Object.defineProperty(object, name, { configurable: true, enumerable: old?.enumerable ?? true, writable: true, value: changed })
}

const label = (arg: unknown) => (typeof arg === 'string' || arg instanceof URL ? path.basename(String(arg)) : undefined)

/** Functions that call back. */
function callback(object: Any, name: string, kind: string) {
  replace(object, name, original => function (this: Any, ...args) {
    const last = args.length - 1
    const back = args[last]
    const op = typeof back === 'function' ? begin(kind, label(args[0])) : undefined
    if (!op) return original.apply(this, args)
    args[last] = function (this: Any, ...answer: Any[]) {
      finish(op, () => back.apply(this, answer))
    }
    const start = () => origin.run({ place: op.place, inside: true }, () => original.apply(this, args))
    if (!op.late) return start()
    wait(() => {
      try {
        start()
      } catch (e) {
        back(e)
      }
    }, op.late)
    return undefined
  })
}

/** Functions that return a promise. */
function promise(object: Any, name: string, kind: string, what: (args: Any[]) => unknown = args => label(args[0]), inside = true) {
  replace(object, name, original => function (this: Any, ...args) {
    const op = begin(kind, what(args))
    if (!op) return original.apply(this, args)
    const start = () => origin.run({ place: op.place, inside }, () => original.apply(this, args))
    return (op.late ? new Promise(done => wait(done, op.late)).then(start) : Promise.resolve(start())).then(
      value => new Promise(done => finish(op, () => done(value))),
      error => new Promise((_, fail) => finish(op, () => fail(error))),
    )
  })
}

/** Events of an object, always in the same order. */
function events(object: Any, names: string[], begins: (event: string, args: Any[]) => Op | undefined) {
  const emit = object.emit
  let queue: (() => void)[] = []
  const next = () => {
    queue[0]?.()
  }
  object.emit = function (this: Any, event: string, ...args: Any[]) {
    if (!names.includes(event) || !this.listenerCount(event)) return emit.call(this, event, ...args)
    const op = begins(event, args)
    if (!op) return emit.call(this, event, ...args)
    op.answer += op.late
    const run = () => finish(op, () => {
      emit.call(this, event, ...args)
      queue.shift()
      next()
    })
    if (queue.push(run) === 1) next()
    return true
  }
}

function installTimers() {
  const delay = (op: Op, ms: unknown) => {
    const n = Number(ms)
    return Math.max((n >= 1 ? n : 1) * slower - (n > 1 ? early : 0), 1) + op.late
  }
  for (const name of ['setTimeout', 'setInterval'] as const) {
    const make = (original: Fn): Fn => function (this: Any, fn, ms, ...args) {
      const op = typeof fn === 'function' ? begin(name, ms ?? 0, place(true)) : undefined
      if (!op) return original.call(this, fn, ms, ...args)
      let again = false
      return original.call(this, function (this: Any, ...a: Any[]) {
        const tick = again ? begin(name, op.what, op.place) : op
        again = true
        if (tick) finish(tick, () => fn.apply(this, a))
      }, delay(op, ms), ...args)
    }
    replace(timers, name, make)
    globalThis[name] = timers[name] as Any
  }
  replace(timers, 'setImmediate', original => function (this: Any, fn, ...args) {
    const op = typeof fn === 'function' ? begin('setImmediate', undefined, place(true)) : undefined
    if (!op) return original.call(this, fn, ...args)
    const run = function (this: Any, ...a: Any[]) {
      finish(op, () => fn.apply(this, a))
    }
    return op.late ? wait(run, op.late, ...args) : original.call(this, run, ...args)
  })
  globalThis.setImmediate = timers.setImmediate
  for (const name of ['setTimeout', 'setImmediate'] as const) {
    replace(timersPromises, name, original => function (this: Any, ...args) {
      const op = begin(name, name === 'setTimeout' ? args[0] ?? 0 : undefined, place(true))
      if (!op) return original.apply(this, args)
      if (name === 'setTimeout') args[0] = delay(op, args[0])
      return original.apply(this, args).then((v: Any) => new Promise(done => finish(op, () => done(v))))
    })
    Object.defineProperty(timers[name], promisify.custom, { configurable: true, value: timersPromises[name] })
  }
}

function installFiles() {
  for (const name of Object.keys(fs)) if (`${name}Sync` in fs && name !== 'exists') callback(fs, name, `fs.${name}`)
  for (const name of Object.keys(fs.promises)) {
    if (name !== 'constants' && name !== 'watch' && name !== 'opendir') promise(fs.promises, name, `fs.${name}`)
  }
  for (const name of ['createReadStream', 'createWriteStream']) {
    replace(fs, name, original => function (this: Any, ...args) {
      const at = place()
      return at ? origin.run({ place: at }, () => original.apply(this, args)) : original.apply(this, args)
    })
  }
  let handles = false
  const { open: openFile } = fs.promises
  fs.promises.open = async function (...args: Any[]) {
    const handle = await (openFile as Fn)(...args)
    if (!handles) {
      handles = true
      const type = Object.getPrototypeOf(handle)
      for (const name of ['read', 'write', 'readFile', 'writeFile', 'appendFile', 'stat', 'truncate', 'sync', 'datasync', 'close']) {
        promise(type, name, `file.${name}`, () => undefined)
      }
    }
    return handle
  } as Any
  replace(fs, 'watch', original => function (this: Any, ...args) {
    const at = place()
    const watcher = original.apply(this, args)
    if (at) events(watcher, ['change'], (_, a) => begin('fs.watch', a[1], at))
    return watcher
  })
  const all = only('list')
  const list = (names: Any, at?: string) =>
    Array.isArray(names) && at && all && (!all.op || all.op === `fs.readdir ${at}`) ? shuffle(names, all.seed) : names
  replace(fs, 'readdirSync', original => function (this: Any, ...args) {
    const op = begin('fs.readdir', label(args[0]))
    const names = list(original.apply(this, args), op?.place)
    if (op) finish(op, () => {})
    return names
  })
  replace(fs, 'readdir', original => function (this: Any, ...args) {
    const back = args.at(-1)
    const at = all && place()
    if (at && typeof back === 'function') args[args.length - 1] = (e: Any, names: Any) => back(e, list(names, at))
    return original.apply(this, args)
  })
  replace(fs.promises, 'readdir', original => function (this: Any, ...args) {
    const at = all && place()
    const answer = original.apply(this, args)
    return at ? answer.then((names: Any) => list(names, at)) : answer
  })
}

function shuffle<T>(list: T[], seed: number): T[] {
  if (seed === 0) return list.reverse()
  const next = numbers(seed)
  for (let i = list.length - 1; i > 0; i--) {
    const k = Math.floor(next() * (i + 1))
    ;[list[i], list[k]] = [list[k], list[i]]
  }
  return list
}

const sockets = Symbol('whyflaky')

function installNetwork() {
  // where a connection or a server was opened
  const remember = (object: Any, name: string) => replace(object, name, original => function (this: Any, ...args) {
    const at = place()
    if (at) this[sockets] ??= at
    return at ? origin.run({ place: at }, () => original.apply(this, args)) : original.apply(this, args)
  })
  for (const module of [http, https, net] as Any[]) {
    replace(module, 'createServer', original => function (this: Any, ...args) {
      const server = original.apply(this, args)
      server[sockets] = place() ?? undefined
      return server
    })
  }
  // the moment at which a connection is there
  const types = new Set<Any>()
  replace(net.Socket.prototype, 'connect', original => function (this: Any, ...args) {
    const at = place()
    if (!at) return original.apply(this, args)
    this[sockets] ??= at
    const result = origin.run({ place: at }, () => original.apply(this, args))
    const type = this._handle && Object.getPrototypeOf(this._handle)
    if (type && !types.has(type)) {
      types.add(type)
      for (const name of ['connect', 'connect6']) {
        replace(type, name, connect => function (this: Any, request, ...where) {
          const store = origin.getStore()
          const op = store && begin('connect', `to ${where.join(':')}`, store.place)
          const done = request.oncomplete
          if (op) {
            op.answer += op.late
            request.oncomplete = function (this: Any, ...answer: Any[]) {
              finish(op, () => done.apply(this, answer))
            }
          }
          return connect.call(this, request, ...where)
        })
      }
    }
    return result
  })
  remember(net.Server.prototype, 'listen')

  // data that arrives. Everything on one connection stays in order.
  const push = net.Socket.prototype.push
  const waiting = new WeakMap<net.Socket, (() => void)[]>()
  net.Socket.prototype.push = function (this: Any, chunk: Any, encoding?: Any) {
    const at: string | undefined = this[sockets] ?? this.server?.[sockets] ?? origin.getStore()?.place
    const from = this.server ? `for the server${this.localPort ? ` on port ${this.localPort}` : ''}` : this.remotePort ? `from ${this.remoteAddress}:${this.remotePort}` : undefined
    const op = at && chunk?.length ? begin('data', from, at) : undefined
    const queue = waiting.get(this) ?? []
    if (!op && !queue.length) return push.call(this, chunk, encoding)
    const cut = !op?.split ? 0 : op.split === 'middle' ? chunk.length >> 1 : Buffer.from(chunk).indexOf('\r\n\r\n') + 4
    const pieces = cut > 3 || (cut && op?.split === 'middle') ? [chunk.subarray(0, cut), chunk.subarray(cut)].filter(p => p.length) : [chunk]
    if (op) op.answer += op.late
    if (op && !op.answer && !op.split && !queue.length) {
      let more = true
      finish(op, () => (more = push.call(this, chunk, encoding)))
      return more
    }
    waiting.set(this, queue)
    const next = () => queue[0]?.()
    const hand = (piece: Any, last: boolean) => {
      if (!this.destroyed) {
        push.call(this, piece, encoding)
        if (piece === null) this.read(0)
      }
      if (last) {
        queue.shift()
        next()
      }
    }
    queue.push(() => {
      const run = () => {
        hand(pieces[0], pieces.length === 1)
        if (pieces.length > 1) wait(() => hand(pieces[1], true), 20)
      }
      if (op) finish(op, run)
      else run()
    })
    if (queue.length === 1) next()
    return true
  }

  for (const [module, name] of [[http, 'http'], [https, 'https']] as const) {
    for (const call of ['request', 'get'] as const) {
      replace(module, call, original => function (this: Any, ...args) {
        const op = begin(`${name}.${call}`)
        if (!op) return original.apply(this, args)
        const request = origin.run({ place: op.place }, () => original.apply(this, args))
        op.what = `${request.method} ${request.host}${request.path}`
        let first = true
        events(request, ['response'], () => {
          if (!first) return undefined
          first = false
          return op
        })
        return request
      })
    }
  }
  const emit: Fn = net.Server.prototype.emit
  const requests = new WeakMap<net.Socket, (() => void)[]>()
  for (const type of [net.Server.prototype, http.Server.prototype, https.Server.prototype] as Any[]) {
    type.emit = function (this: Any, event: string, ...args: Any[]) {
      let op: Op | undefined
      if (this[sockets] && this.listenerCount(event)) {
        if (event === 'request' || event === 'upgrade') op = begin(event, `${args[0].method} ${args[0].url}`, this[sockets])
        else if (event === 'connection' && !('requestTimeout' in this)) op = begin(event, '', this[sockets])
      }
      // requests on one connection stay in order
      const queue = event === 'request' ? (requests.get(args[0].socket) ?? []) : []
      if (!op && !queue.length) return emit.call(this, event, ...args)
      if (event === 'request') requests.set(args[0].socket, queue)
      const next = () => queue[0]?.()
      const hand = () => {
        emit.call(this, event, ...args)
        queue.shift()
        next()
      }
      if (op) op.answer += op.late
      if (queue.push(() => (op ? finish(op, hand) : hand())) === 1) next()
      return true
    }
  }
  promise(globalThis, 'fetch', 'fetch', ([url]) => (typeof url === 'string' ? url : url?.url ?? url?.href), false)
  for (const name of ['json', 'text', 'arrayBuffer', 'blob', 'bytes']) promise(Response.prototype, name, `response.${name}`, () => undefined)
  for (const name of Object.keys(dns)) if (/^(lookup|resolve|reverse)/.test(name)) callback(dns, name, `dns.${name}`)
  for (const name of Object.keys(dns.promises)) if (/^(lookup|resolve|reverse)/.test(name)) promise(dns.promises, name, `dns.${name}`)
}

function installRest() {
  for (const [module, name] of [[zlib, 'zlib'], [crypto, 'crypto']] as [Any, string][]) {
    for (const key of Object.keys(module)) {
      const slow = `${key}Sync` in module || ['randomBytes', 'randomFill', 'randomInt'].includes(key)
      if (slow && typeof module[key] === 'function') callback(module, key, `${name}.${key}`)
    }
  }
  const spawn = child_process.ChildProcess.prototype as Any
  replace(spawn, 'spawn', original => function (this: Any, options) {
    const op = begin('child process', options?.file && path.basename(options.file))
    if (!op) return original.call(this, options)
    const result = origin.run({ place: op.place }, () => original.call(this, options))
    const exit = this._handle?.onexit
    op.answer += op.late
    if (exit) this._handle.onexit = (...args: Any[]) => finish(op, () => exit(...args))
    return result
  })
  workers.Worker = new Proxy(workers.Worker, {
    construct(type, args, self) {
      const at = place()
      const worker = Reflect.construct(type, args, self)
      if (at) events(worker, ['message', 'exit'], event => begin(`worker ${event}`, undefined, at))
      return worker
    },
  })
}

// ---------------------------------------------------------------- the clock and random numbers

/** A small random number generator: mulberry32. */
function numbers(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const date = only('date')
const random = only('random')
const next = random && numbers(random.seed)

function changeRealm(realm: Any) {
  if (date || plan.values) {
    const Real = realm.Date
    const now = Real.now
    const read = () => {
      const op = begin('Date', undefined, place(true))
      if (op) finish(op, () => {})
      return now() + (date && (!date.op || date.op === op?.op) ? date.shift : 0)
    }
    const Changed: Any = new Proxy(Real, {
      construct: (target, args, type): Any => Reflect.construct(target, args.length ? args : [read()], type === Changed ? target : type),
      apply: () => new Real(read()).toString(),
      get: (target, key) => (key === 'now' ? read : target[key]),
    })
    Real.prototype.constructor = Changed
    realm.Date = Changed
  }
  if (next || plan.values) {
    const real = realm.Math.random
    realm.Math.random = function random_() {
      const op = begin('Math.random', undefined, place(true))
      const value = random?.fixed?.find(f => f.op === op?.op && (f.nth === undefined || f.nth === op.nth))?.value ?? (next && op ? next() : real())
      if (op) {
        op.what = String(value)
        finish(op, () => {})
      }
      return value
    }
  }
}

/** Code that measures time also notices when the computer was busy in between. */
let looks = 0
function readsClock(object: Any, name: string) {
  replace(object, name, original => function (this: Any, ...args) {
    // finding out who asks takes a moment, and some programs ask all the time
    if (looks < 2000) {
      const at = place(true)
      const op = at && !at.startsWith('node_modules/') ? begin('clock', undefined, at) : undefined
      looks += op ? 10 : 1
      if (op) finish(op, () => {})
    }
    return original.apply(this, args)
  })
}

function installValues() {
  const change = (realm: Any) => {
    changeRealm(realm)
    if (!date && !plan.values) readsClock(realm.Date, 'now')
  }
  change(globalThis)
  readsClock(performance, 'now')
  readsClock(process, 'hrtime')
  readsClock(process.hrtime, 'bigint')
  // Jest gives every test file a world of its own
  replace(vm, 'createContext', original => function (this: Any, ...args) {
    const context = original.apply(this, args)
    change(vm.runInContext('this', context))
    return context
  })
  const bytes = (n: number) => Uint8Array.from({ length: n }, () => Math.floor(next!() * 256))
  if (next) {
    replace(crypto, 'randomBytes', original => function (this: Any, size, back) {
      if (back || !place()) return original.call(this, size, back)
      return Buffer.from(bytes(size))
    })
    const uuid = (original: Fn): Fn => function (this: Any, ...args) {
      if (!place()) return original.apply(this, args)
      const b = Buffer.from(bytes(16))
      b[6] = (b[6] & 15) | 64
      b[8] = (b[8] & 63) | 128
      return b.toString('hex').replace(/(.{8})(.{4})(.{4})(.{4})(.{12})/, '$1-$2-$3-$4-$5')
    }
    replace(crypto, 'randomUUID', uuid)
    replace(Object.getPrototypeOf(globalThis.crypto), 'randomUUID', uuid)
  }
}

/** Ports and files that another run of the same test would want as well. */
function installClaims() {
  if (!plan.values) return
  const claim = (kind: string, what: unknown) => {
    const at = place()
    if (!at || !what) return
    lines.push(JSON.stringify({ op: `${kind} ${at}`, nth: 0, start: time(), what: String(what) }) + '\n')
    flushSoon()
  }
  replace(net.Server.prototype, 'listen', original => function (this: Any, ...args) {
    claim('port', typeof args[0] === 'object' ? args[0]?.port : args[0])
    return original.apply(this, args)
  })
  // the path is the first argument, or the second one
  const writers = { writeFile: 0, appendFile: 0, truncate: 0, unlink: 0, rm: 0, rmdir: 0, mkdir: 0, rename: 1, copyFile: 1, cp: 1, open: 0 }
  for (const [name, index] of Object.entries(writers)) {
    for (const [object, key] of [[fs, name], [fs, `${name}Sync`], [fs.promises, name]] as [Any, string][]) {
      replace(object, key, original => function (this: Any, ...args) {
        const target = args[index]
        const reads = name === 'open' && (typeof args[1] !== 'string' || args[1] === 'r')
        if (!reads && (typeof target === 'string' || target instanceof URL)) claim('file', target instanceof URL ? fileURLToPath(target) : path.resolve(target))
        return original.apply(this, args)
      })
    }
  }
}

installTimers()
installFiles()
installNetwork()
installRest()
installValues()
installClaims()
syncBuiltinESMExports()
