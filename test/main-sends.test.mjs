/**
 * The main process sends to a window's page only through `sendToPage`
 * (src/main/windows.ts), which sends only while the page is alive.
 *
 * A send of its own, guarded by `window.isDestroyed()`, looks safe and is not:
 * as a window closes its page goes first, and for that moment the window says
 * it is alive while `send` throws. 0.25.0 to 0.25.2 put a native error dialog
 * in front of the owner on every close that way. The check is on the source,
 * because the moment it happens in is the one no other test stays for.
 */

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const main = fileURLToPath(new URL('../src/main/', import.meta.url))

describe('messages from the main process to a page', () => {
  it('go only through sendToPage', () => {
    const offenders = []
    for (const name of readdirSync(main).filter((file) => file.endsWith('.ts'))) {
      const lines = readFileSync(join(main, name), 'utf-8').split(/\r?\n/)
      lines.forEach((line, index) => {
        const code = line.replace(/\/\/.*$/, '')
        if (/webContents\.send\(/.test(code) && !/^\s*\*/.test(line)) {
          offenders.push(`${name}:${index + 1}: ${line.trim()}`)
        }
      })
    }
    // The one send there is, inside the helper itself.
    assert.deepEqual(
      offenders.map((offender) => offender.split(':')[0]),
      ['windows.ts'],
      `send through sendToPage instead:\n${offenders.join('\n')}`
    )
  })
})
