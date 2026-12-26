import { drawBody, drawShadow, drawTrack, setScale } from './race.js'

const $ = id => document.getElementById(id)
const { runs, node } = await (await fetch('runs.json')).json()
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches
const SLOW = 45 // a millisecond of the test takes this many on the page
const DISK = { shirt: '#f4f1ea', short: '#1d2b4f', skin: '#c98f6b', shoe: '#f2c230', hair: '#2a1a12' }
const TIMER = { shirt: '#f2b91d', short: '#17181c', skin: '#8a5a3c', shoe: '#e9e4da', hair: '#15100d' }

const ground = $('ground').getContext('2d')
const people = $('people').getContext('2d')
let shade
let size = {}

function layout() {
  const w = $('track').clientWidth
  const lane = Math.round(Math.min(136, Math.max(84, w * 0.106)))
  const small = w < 760
  const titles = small ? ['YOUR TEST', 'IS A RACE'] : ['YOUR TEST IS A RACE']
  const h = lane * (titles.length + 2) + 14
  const scale = Math.min(devicePixelRatio, 2)
  const start = small ? 62 : Math.round(w * 0.105)
  size = { w, h, lane, scale, start, finish: Math.round(w * (small ? 0.8 : 0.82)), y: [0.42, 1.42].map(i => 7 + lane * (titles.length + i)), metre: lane * 0.41 }
  setScale(size.metre)
  for (const c of [ground.canvas, people.canvas]) {
    c.width = w * scale
    c.height = h * scale
    c.style.height = `${h}px`
  }
  shade = new OffscreenCanvas(w * scale, h * scale).getContext('2d')
  for (const c of [ground, people, shade]) c.setTransform(scale, 0, 0, scale, 0, 0)

  drawTrack(ground, w, h, Array.from({ length: titles.length + 3 }, (_, i) => 7 + i * lane), c => {
    c.textAlign = 'center'
    c.textBaseline = 'alphabetic'
    titles.forEach((text, i) => {
      let px = lane * 0.92
      c.font = `800 ${px}px Stencil`
      px *= Math.min(1, (w * 0.93) / c.measureText(text).width)
      c.font = `800 ${px}px Stencil`
      c.fillText(text, w / 2, 7 + lane * i + lane / 2 + px * 0.355)
    })
    // start, finish and the numbers of the lanes, the way runners see them
    const top = 7 + titles.length * lane
    c.fillRect(start, top, 5, lane * 2)
    c.fillRect(size.finish, top, 5, lane * 2)
    c.font = `800 ${lane * 0.6}px Stencil`
    for (const i of [0, 1]) {
      c.save()
      c.translate(start * (small ? 0.42 : 0.55), top + lane * (i + 0.5))
      c.rotate(Math.PI / 2)
      c.fillText(String(i + 1), 0, lane * 0.21)
      c.restore()
    }
  })
  for (const [i, id] of ['disk', 'timer'].entries()) $(id).style.cssText = `left:${start + 18}px; top:${7 + lane * (titles.length + i) + 9}px`
}

let race // { run, from }

/** Where a runner is after `t` milliseconds of the test, if the finish is reached after `end`. */
function place(t, end) {
  const { start, finish, metre, w } = size
  const way = finish - start + metre * 0.2
  const u = t / end
  if (u < 0) return { x: start - metre * 0.35, effort: 0 }
  if (u < 1) return { x: start - metre * 0.35 + (way + metre * 0.35) * Math.pow(u, 1.12), effort: Math.min(1, 0.35 + (u * end) / 7) }
  // running out
  const out = 1 - Math.exp(-(t - end) / 14)
  return { x: finish + metre * 0.2 + out * (w - finish) * 0.52, effort: 1 - out }
}

function frame(now) {
  const { w, h, y, metre } = size
  const t = (now - race.from) / SLOW
  const { run } = race
  const both = [[run.write, DISK], [run.timer, TIMER]].map(([[from, to], colors], i) => {
    const p = place(t - from, to - from)
    return { ...p, y: y[i], phase: (p.x / metre / 4.3) * 2 * Math.PI, colors }
  })
  people.clearRect(0, 0, w, h)
  shade.clearRect(0, 0, w, h)
  shade.strokeStyle = '#2a0b05'
  for (const r of both) drawShadow(shade, r.x, r.y, r.phase, r.effort)
  people.globalAlpha = 0.52
  people.filter = 'blur(1px)'
  people.drawImage(shade.canvas, 0, 0, w, h)
  people.filter = 'none'
  people.globalAlpha = 1
  for (const r of both) drawBody(people, r.x, r.y, r.phase, r.effort, r.colors)

  // the test looks at the file when the timer goes off
  if (!race.over && t >= run.timer[1]) {
    race.over = true
    $('sign').className = run.ok ? 'passes' : 'fails'
    $('sign').textContent = run.ok ? 'PASSES' : 'FAILS'
    $('why').textContent = run.ok ? 'The file was there first.' : run.message
  }
  if (t < Math.max(run.timer[1], run.write[1]) + 70) return requestAnimationFrame(frame)
  race.done = true
  if (show.length) setTimeout(() => show.length && start(show.shift()), 900)
}

/** What the page shows until somebody takes the slider. */
const show = calm ? [] : [15, 0, 11]

function start(i) {
  const run = runs[i]
  $('slider').value = i
  $('ms').textContent = `${run.late} ms`
  $('times').textContent = `File written after ${Math.round(run.write[1])} ms, timer after ${Math.round(run.timer[1])} ms.`
  $('sign').className = ''
  $('sign').textContent = '\u00a0'
  $('why').textContent = '\u00a0'
  const fresh = !race || race.done
  race = { run, from: calm ? -1e6 : performance.now() + 250 }
  if (calm || fresh) requestAnimationFrame(frame)
}

await Promise.all(['800 90px Stencil', '16px Mono'].map(f => document.fonts.load(f)))
layout()
$('slider').max = runs.length - 1
$('dots').replaceChildren(...runs.map(r => Object.assign(document.createElement('i'), { className: r.ok ? '' : 'bad' })))
$('node').textContent = node
$('slider').addEventListener('input', e => {
  show.length = 0
  start(Number(e.target.value))
})
addEventListener('resize', () => {
  if (size.w !== $('track').clientWidth) layout()
})
start(0)
