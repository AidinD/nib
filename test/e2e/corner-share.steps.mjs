/**
 * The corner box is left out of screen captures every time it is on screen.
 *
 * Asked of Windows, not of Electron: 0.25.1 to 0.25.6 called
 * `setContentProtection(true)` once, before the box was ever shown, and Windows
 * had it as an ordinary window (display affinity 0) all along - on the screen
 * of everybody the person was presenting to. The call reports nothing, so only
 * the window's own affinity can tell. Every way the box comes up is measured,
 * because hiding it drops the protection too.
 *
 * It is read through scripts/win-click.ps1. What Teams or Zoom do with a
 * window marked this way is theirs, and not tested here.
 */

import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

import { check } from './editor.mjs'

const helper = fileURLToPath(new URL('../../scripts/win-click.ps1', import.meta.url))
/** WDA_EXCLUDEFROMCAPTURE. */
const LEFT_OUT = 17

function protection() {
  const out = execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', helper, 'protection'], { encoding: 'utf-8' })
  return JSON.parse(out.trim().split(/\r?\n/).pop())
}

async function waitVisible(page, want, label) {
  for (let tries = 0; tries < 50; tries++) {
    if ((await page.eval(`return await window.nib.corner.e2eVisible()`)) === want) return
    await page.sleep(200)
  }
  throw new Error(`timed out: ${label}`)
}

export default async (page) => {
  await page.waitFor(`document.querySelector('.card') !== null`)
  await page.eval(`
    const ctx = new AudioContext()
    const silence = async () => { await ctx.resume(); return ctx.createMediaStreamDestination().stream }
    navigator.mediaDevices.getUserMedia = silence
    navigator.mediaDevices.getDisplayMedia = silence
    return true`)

  const measured = []
  const measure = async (when) => {
    await waitVisible(page, true, `the box on screen ${when}`)
    const answer = protection()
    console.log(`  affinity ${answer.affinity ?? answer.why} ${when}`)
    measured.push({ when, affinity: answer.affinity })
  }

  await page.click('.listen-start')
  await measure('the first time it is shown')
  await page.sleep(2500)
  await measure('while it stays up')

  const box = await page.window('#corner')
  await box.waitFor(`document.querySelector('.corner-close') !== null`, 'the box drawn')
  await box.click('.corner-close')
  await waitVisible(page, false, 'the box dismissed')
  await page.eval(`window.nib.corner.show(); return true`)
  await measure('brought back after ×')

  await page.click('.listen-stop')
  await waitVisible(page, false, 'the box gone with the capture')
  await page.click('.listen-start')
  await measure('for the next capture')
  await page.click('.listen-stop')

  const seen = measured.filter(({ affinity }) => affinity !== LEFT_OUT)
  check(seen.length === 0, `Windows leaves the box out of screen captures every time (${JSON.stringify(measured)})`)
}
