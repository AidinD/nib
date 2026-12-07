/**
 * The corner box under clicks the way Windows delivers them - not CDP's.
 *
 * 0.25.1 shipped a box no real mouse could use: Windows asked it whether a
 * click should activate it, it answered "no, and eat the click", and every
 * press on it was thrown away. corner.steps.mjs clicked it through CDP, which
 * puts the event into the page after that decision, and passed.
 *
 * scripts/win-click.ps1 replays the OS's part as window messages, without
 * moving the pointer: hit test, mouse-activate, and only then the button. Each
 * of the box's controls is clicked that way here, and the card is clicked with
 * the main window minimised to check that it comes back in front.
 */

import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

import { check } from './editor.mjs'

const helper = fileURLToPath(new URL('../../scripts/win-click.ps1', import.meta.url))

function win(...args) {
  const out = execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', helper, ...args.map(String)], { encoding: 'utf-8' })
  return JSON.parse(out.trim().split(/\r?\n/).pop())
}

const fakeCaptures = (page) =>
  page.eval(`
    const ctx = new AudioContext()
    const tone = (f, level) => () => {
      const osc = ctx.createOscillator(); osc.frequency.value = f
      const gain = ctx.createGain(); gain.gain.value = level
      const out = ctx.createMediaStreamDestination()
      osc.connect(gain); gain.connect(out); osc.start()
      return out.stream
    }
    navigator.mediaDevices.getUserMedia = async () => { await ctx.resume(); return tone(220, 0.3)() }
    navigator.mediaDevices.getDisplayMedia = async () => { await ctx.resume(); return tone(330, 0.1)() }
    return true`)

const visible = (page) => page.eval(`return await window.nib.corner.e2eVisible()`)

async function waitVisible(page, want, label, seconds = 10) {
  for (let tries = 0; tries < seconds * 5; tries++) {
    if ((await visible(page)) === want) return
    await page.sleep(200)
  }
  throw new Error(`timed out: ${label}`)
}

/** Click the middle of `selector` in the box, through Windows. */
async function osClick(box, selector) {
  const at = await box.eval(`
    const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect()
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 }`)
  return win('click', 'corner', at.x, at.y)
}

export default async (page) => {
  await page.waitFor(`document.querySelector('.card') !== null`)
  await fakeCaptures(page)
  await page.click('.listen-start')
  await waitVisible(page, true, 'the box on screen')
  const box = await page.window('#corner')
  await box.waitFor(`document.querySelector('.corner-bookmark') !== null`, 'the box drawn')
  await page.sleep(3000)

  // Bookmark.
  const before = await page.eval(`return window.__nibReplay.state().bookmarks`)
  const bookmark = await osClick(box, '.corner-bookmark')
  check(bookmark.delivered, `Windows hands a click on Bookmark to the box (hit ${bookmark.hit}, mouse-activate ${bookmark.mouseActivate})`)
  await page.waitFor(`window.__nibReplay.state().bookmarks === ${before + 1}`, 'the bookmark taken', 5)
  await box.waitFor(`document.querySelector('.corner-detail')?.textContent.startsWith('Bookmarked')`, 'confirmed', 3)
  check(true, 'a click on Bookmark bookmarks, and the box confirms it')

  // Save.
  const notesBefore = await page.eval(`
    const index = await window.nib.loadIndex()
    return index.categories.flatMap(c => c.notes.map(n => n.id))`)
  const save = await osClick(box, '.corner-save')
  check(save.delivered, 'Windows hands a click on Save to the box')
  await page.waitFor(
    `(async () => { const before = new Set(${JSON.stringify(notesBefore)}); const index = await window.nib.loadIndex(); return index.categories.some(c => c.notes.some(n => !before.has(n.id))) })()`,
    'the saved note',
    15
  )
  check(true, 'a click on Save files the buffer in the Inbox')

  // The card brings Nib forward - from minimised.
  await page.eval(`await window.nib.minimizeWindow(); return true`)
  await page.sleep(1000)
  check(win('front').iconic === true, 'the main window is minimised')
  const open = await osClick(box, '.corner-time')
  check(open.delivered, 'Windows hands a click on the card to the box')
  await page.waitFor(`document.visibilityState === 'visible'`, 'the main window back', 5)
  await page.sleep(500)
  const front = win('front')
  check(front.iconic === false && (front.onTop === true || front.overTopmost === true), `a click on the card brings Nib back, in front (${JSON.stringify(front)})`)

  // × puts the box away.
  const close = await osClick(box, '.corner-close')
  check(close.delivered, 'Windows hands a click on × to the box')
  await waitVisible(page, false, 'the box dismissed', 3)
  check(true, 'a click on × hides the box')

  await page.click('.listen-stop')
}
