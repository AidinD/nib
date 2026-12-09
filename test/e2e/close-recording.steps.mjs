/**
 * Closing Nib in the middle of a recording, started while listening: it
 * quits, with no error dialog, and the recording is in its note and on disk.
 *
 * This exists so that a close never costs a recording. The file is read from
 * the scratch notebook after the app has gone (afterQuit), because only then
 * is it certain what the close left behind.
 */
import { check, closeMain, fakeCaptures, recordingBlocks, wavSeconds } from './closing.mjs'
import { existsSync } from 'node:fs'

export const closes = true

export default async (page) => {
  await page.waitFor(`document.querySelector('.card') !== null`)
  await fakeCaptures(page)
  await page.click('.listen-start')
  await page.waitFor(`document.querySelector('.listen-strip') !== null`, 'listening')
  await page.sleep(2000)
  await page.eval(`await window.nib.quick.e2ePress(); return true`)
  const prompt = await page.window('#quick')
  await prompt.waitFor(`document.activeElement?.classList.contains('quick-name')`, 'the prompt')
  await prompt.type('Closed mid-call')
  await prompt.key(13, 'Enter', 'Enter')
  await page.waitFor(`document.querySelector('.recording-bar') !== null`, 'recording')
  await page.sleep(5000)
  check(true, 'recording for five seconds, while listening')
  await closeMain(page)
}

export function afterQuit(notebook) {
  const block = recordingBlocks(notebook).find((found) => found.note === 'Closed mid-call')
  check(block !== undefined, 'the recording was put in its note before the app went')
  check(existsSync(block.recording), 'and its audio is on disk')
  const seconds = wavSeconds(block.recording)
  check(seconds >= 4 && seconds <= 8, `the file holds the recording (${seconds.toFixed(1)}s)`)
}
