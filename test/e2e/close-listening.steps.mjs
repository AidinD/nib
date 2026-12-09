/**
 * Closing Nib while it listens, with the corner box up: it quits, with no
 * error dialog, and the box goes with it.
 *
 * This exists so that a close with the buffer and the box alive stays clean:
 * forgetting the buffer as its page went is what sent to the dead page.
 * The harness checks that the app quit (see closing.mjs).
 */
import { check, closeMain, fakeCaptures } from './closing.mjs'

export const closes = true

export default async (page) => {
  await page.waitFor(`document.querySelector('.card') !== null`)
  await fakeCaptures(page)
  await page.click('.listen-start')
  await page.waitFor(`document.querySelector('.listen-strip') !== null`, 'listening')
  await page.sleep(3000)
  check(await page.eval(`return await window.nib.corner.e2eVisible()`), 'listening, with the corner box up')
  await closeMain(page)
}
