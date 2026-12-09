/**
 * Closing Nib while a save of the listening buffer is still being written: it
 * waits for the save, then quits with no error dialog, and the saved buffer is
 * in its Inbox note and on disk.
 *
 * This exists so that a close never costs a save that was asked for. Read from
 * the scratch notebook after the app has gone (afterQuit).
 */
import { check, closeMain, fakeCaptures, recordingBlocks, wavSeconds } from './closing.mjs'
import { existsSync } from 'node:fs'

export const closes = true

export default async (page) => {
  await page.waitFor(`document.querySelector('.card') !== null`)
  await fakeCaptures(page)
  await page.click('.listen-start')
  await page.waitFor(`document.querySelector('.listen-strip') !== null`, 'listening')
  await page.sleep(20000)
  // Started, not awaited: the close comes while it is being written.
  await page.eval(`window.__nibReplay.save(); return true`)
  await page.waitFor(`window.__nibReplay.saving()`, 'the save under way', 5)
  check(true, 'a save of twenty seconds is under way')
  await closeMain(page)
}

export function afterQuit(notebook) {
  const block = recordingBlocks(notebook).find((found) => found.source === 'listening')
  check(block !== undefined, `the saved buffer was put in its Inbox note before the app went (${block?.note})`)
  check(existsSync(block.recording), 'and its audio is on disk')
  const seconds = wavSeconds(block.recording)
  check(seconds >= 18 && seconds <= 24, `the file holds what was heard (${seconds.toFixed(1)}s)`)
}
