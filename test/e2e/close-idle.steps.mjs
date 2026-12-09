/**
 * Closing Nib with nothing running: it quits, with no error dialog.
 *
 * This exists so that the plainest close stays clean - 0.25.0 to 0.25.2 showed
 * "A JavaScript error occurred in the main process" on it, installed. The
 * harness, not this file, checks that the app quit (see closing.mjs).
 */
import { closeMain } from './closing.mjs'

export const closes = true

export default async (page) => {
  await page.waitFor(`document.querySelector('.card') !== null`)
  await closeMain(page)
}
