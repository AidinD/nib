/**
 * Signed out, end to end: the summary's notice offers Sign in, the button opens
 * a login window, and once signed in the summary runs again by itself.
 *
 * Claude Code is the fake in fake-claude.cmd (through KEEL_CLAUDE_BIN), so no
 * real account is touched and no browser opens: it is signed out until its
 * `auth login` runs, and that runs in the same `start /wait` window the real
 * one would. Checked:
 *
 *   - a summary on a signed-out machine says so, with Sign in and what Claude
 *     Code itself said, instead of telling him to go and type a command;
 *   - the window closed without signing in: the notice says that in words,
 *     and the button is still there, now "Try again";
 *   - two asks at once - the button and a second caller - open one window;
 *   - signed in: the notice goes and the summary is in the note, without the
 *     summary being asked for a second time.
 */

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { check } from './editor.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const stateOf = (dir) => `${dir}-claude`

export function env(dir) {
  const state = stateOf(dir)
  rmSync(state, { recursive: true, force: true })
  mkdirSync(state, { recursive: true })
  return { KEEL_CLAUDE_BIN: join(here, 'fake-claude.cmd'), FAKE_CLAUDE_STATE: state }
}

export default async (page) => {
  const state = process.env.FAKE_CLAUDE_STATE
  const logins = () => (existsSync(join(state, 'logins')) ? readFileSync(join(state, 'logins'), 'utf8').trim().split('\n').length : 0)
  const notice = () => page.eval(`return document.querySelector('.signed-out')?.textContent ?? null`)
  const button = () => page.eval(`const b = document.querySelector('.sign-in-button'); return b === null ? null : { text: b.textContent, disabled: b.disabled }`)

  await page.waitFor(`document.querySelector('.card') !== null`, 'the note card')
  await page.eval(`document.querySelector('.card').click(); return true`)
  await page.waitFor(`document.querySelector('.doc-body')?.textContent.includes('Start')`, 'the note open')

  // --- Summarise on a signed-out machine.
  await page.eval(`[...document.querySelectorAll('button')].find((b) => /^Summar/.test(b.textContent.trim())).click(); return true`)
  await page.waitFor(`document.querySelector('.record-go') !== null`, 'the summary panel')
  await page.click('.record-go')
  await page.waitFor(`document.querySelector('.signed-out') !== null`, 'the signed-out notice', 30000)
  const said = await notice()
  check(/signed out on this machine/.test(said) && !/claude auth login/.test(said), `it says signed out, without sending him to a terminal: ${said}`)
  check(/It said: Failed to authenticate: OAuth session expired/.test(said), 'with what Claude Code said')
  check((await button()).text === 'Sign in', 'and a Sign in button')

  // --- The window closed without signing in.
  writeFileSync(join(state, 'login-mode'), 'close')
  await page.click('.sign-in-button')
  await page.waitFor(`document.querySelector('.sign-in-button')?.disabled === true`, 'waiting on the window')
  check(/Finish signing in in the window that opened/.test(await notice()), `while it waits it says where: ${await notice()}`)
  await page.waitFor(`/Not signed in/.test(document.querySelector('.signed-out')?.textContent ?? '')`, 'the closed window reported', 30000)
  check(/closed before signing in had finished/.test(await notice()), `a closed window is said in words: ${await notice()}`)
  const again = await button()
  check(again.text === 'Try again' && !again.disabled, 'and the button is still there')
  check(logins() === 1, `one login window was opened (${logins()})`)

  // --- Signed in, with a second caller asking at the same moment.
  writeFileSync(join(state, 'login-mode'), 'succeed')
  await page.eval(`window.__second = window.nib.signInToClaude(); return true`)
  await page.click('.sign-in-button')
  await page.waitFor(`document.querySelector('.signed-out') === null`, 'the notice gone once signed in', 30000)
  await page.waitFor(`document.querySelector('.doc-body')?.textContent.includes('Fake summary after signing in.')`, 'the summary in the note', 30000)
  check(true, 'signed in, the summary ran again by itself and is in the note')
  check((await page.eval(`return window.__second.then((r) => r.ok)`)) === true, 'the second caller got the same answer')
  check(logins() === 2, `the two asks shared one window (${logins()} in all)`)
}
