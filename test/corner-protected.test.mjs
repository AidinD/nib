/**
 * The corner box is put on screen only by `showCornerBox` (src/main/windows.ts),
 * which shows it and then has Windows leave it out of screen captures.
 *
 * Shown any other way it is in every screen share, and nothing says so: 0.25.1
 * to 0.25.6 asked for the protection once, before the first show, and never had
 * it. What Windows really answers is measured in test/e2e/corner-share.steps.mjs;
 * this is the half that runs on every `npm test`, and it is on the source
 * because a second place that shows the box is a mistake made there.
 */

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const main = fileURLToPath(new URL('../src/main/', import.meta.url))

/** Every line of code in the main process that matches, as `file: code`. */
function linesWith(pattern) {
  return readdirSync(main)
    .filter((file) => file.endsWith('.ts'))
    .flatMap((name) =>
      readFileSync(join(main, name), 'utf-8')
        .split(/\r?\n/)
        .filter((line) => !/^\s*(\*|\/)/.test(line) && pattern.test(line))
        .map((line) => `${name}: ${line.trim()}`)
    )
}

describe('the corner box and screen captures', () => {
  it('is shown in one place, and protected after the show', () => {
    assert.deepEqual(linesWith(/\.showInactive\(|\.setContentProtection\(/), [
      'windows.ts: window.showInactive()',
      'windows.ts: window.setContentProtection(true)'
    ])
  })
})
