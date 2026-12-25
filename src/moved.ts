/**
 * Operations are named after lines, and lines move when somebody edits the code. This finds them again by their text.
 */
import fs from 'node:fs'
import path from 'node:path'
import { kindOf, placesOf } from './search'
import type { Change } from './plan'

/** For example { 'src/store.js:14': '  fs.writeFile(file, text, done)' } */
export type Lines = Record<string, string>

const PLACE = /^(.*):(\d+):(\d+)$/

function read(file: string, cwd: string): string[] {
  try {
    return fs.readFileSync(path.resolve(cwd, file), 'utf8').split(/\r?\n/)
  } catch {
    return []
  }
}

const opsOf = (changes: Change[]) => changes.flatMap(c => [...('op' in c && c.op ? [c.op] : []), ...(c.do === 'random' ? (c.fixed ?? []).map(f => f.op) : [])])

/** The text of every line that these changes speak about. */
export function remember(changes: Change[], cwd: string): Lines {
  const lines: Lines = {}
  for (const place of opsOf(changes).flatMap(placesOf)) {
    const [, file, line] = PLACE.exec(place) ?? []
    const text = file && read(file, cwd)[Number(line) - 1]
    if (text !== undefined) lines[`${file}:${line}`] = text
  }
  return lines
}

/** The same operation in the code as it is now, or undefined if one of its lines was changed. */
export function moved(op: string, lines: Lines, cwd: string): string | undefined {
  const places = placesOf(op).map(place => {
    const [, file, line, column] = PLACE.exec(place) ?? []
    const old = lines[`${file}:${line}`]
    if (old === undefined) return place
    const now = read(file, cwd)
    const same = now.flatMap((text, i) => (text.trim() === old.trim() ? [i] : []))
    // the nearest one, if there are several
    const [at] = same.sort((a, b) => Math.abs(a - Number(line) + 1) - Math.abs(b - Number(line) + 1))
    if (at === undefined) return undefined
    const indent = (text: string) => text.length - text.trimStart().length
    return `${file}:${at + 1}:${Number(column) + indent(now[at]) - indent(old)}`
  })
  return places.includes(undefined) ? undefined : `${kindOf(op)} ${places.join(' < ')}`
}

/** The same changes for the code as it is now. */
export function follow(changes: Change[], lines: Lines, cwd: string): Change[] | undefined {
  const result = changes.map(c => {
    if (c.do === 'random' && c.fixed) {
      const fixed = c.fixed.flatMap(f => (op => (op ? [{ ...f, op }] : []))(moved(f.op, lines, cwd)))
      return fixed.length === c.fixed.length ? { ...c, fixed } : undefined
    }
    if (!('op' in c) || !c.op) return c
    const op = moved(c.op, lines, cwd)
    return op && ({ ...c, op } as Change)
  })
  return result.includes(undefined) ? undefined : (result as Change[])
}
