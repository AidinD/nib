/**
 * Shared moves for the close-*.steps.mjs scripts: each starts a fresh app, gets
 * it into one state, closes the main window the way its × does, and lets the
 * harness check that the app then quits on its own (`export const closes`) -
 * which an uncaught exception in the main process prevents, by holding the
 * process up behind a native error dialog. 0.25.0 to 0.25.2 did exactly that
 * on every close: "Object has been destroyed", from a key update sent to the
 * page that was going away.
 */

import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

import { check } from './editor.mjs'

export function fakeCaptures(page) {
  return page.eval(`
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
}

/** Close the main window as its × does, without waiting for an answer that will not come. */
export async function closeMain(page) {
  await page.eval(`window.nib.closeWindow(); return true`).catch(() => undefined)
}

/** The recording blocks of every note in the scratch notebook, read from disk. */
export function recordingBlocks(notebook) {
  const index = JSON.parse(readFileSync(join(notebook, 'index.json'), 'utf-8'))
  const found = []
  for (const category of index.categories) {
    for (const note of category.notes) {
      const file = join(notebook, 'notes', `${note.id}.json`)
      if (!existsSync(file)) continue
      const html = JSON.parse(readFileSync(file, 'utf-8')).html ?? ''
      for (const match of html.matchAll(/<div ([^>]*data-recording=[^>]*)>/g)) {
        const attributes = Object.fromEntries(
          [...match[1].matchAll(/data-([a-z-]+)="([^"]*)"/g)].map((pair) => [pair[1], pair[2].replace(/&amp;/g, '&')])
        )
        found.push({ note: note.title, category: category.name, ...attributes })
      }
    }
  }
  return found
}

/** Seconds of audio in a 16-bit WAV, from its size - the header says 44 bytes. */
export function wavSeconds(path, channels = 2) {
  return (statSync(path).size - 44) / (16000 * channels * 2)
}

export { check }
