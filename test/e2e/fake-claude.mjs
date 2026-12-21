/**
 * The fake `claude` behind fake-claude.cmd, for test/e2e/sign-in.steps.mjs.
 *
 * Its whole state is files in FAKE_CLAUDE_STATE:
 *   signed-in       present once a login has gone through
 *   login-mode      "succeed" (default) or "close" - what `auth login` does
 *   logins          one line appended per `auth login`, so a test can count windows
 *
 * `-p` answers like a signed-out CLI until `signed-in` exists, then with a
 * summary. `auth status` exits 0 or 1 the way the real one does. `auth login`
 * runs in the window Nib opens: it says what it is, waits a moment so the
 * window is there to be seen, then signs in - or just closes.
 */

import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const state = process.env.FAKE_CLAUDE_STATE
const args = process.argv.slice(2)
const signedIn = () => existsSync(join(state, 'signed-in'))
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

if (args[0] === 'auth' && args[1] === 'status') {
  process.exit(signedIn() ? 0 : 1)
}

if (args[0] === 'auth' && args[1] === 'login') {
  appendFileSync(join(state, 'logins'), `${process.pid}\n`)
  const mode = existsSync(join(state, 'login-mode')) ? readFileSync(join(state, 'login-mode'), 'utf8').trim() : 'succeed'
  console.log(`Fake Claude Code sign-in for Nib's e2e (${mode}).`)
  await sleep(2500)
  if (mode === 'succeed') {
    writeFileSync(join(state, 'signed-in'), '')
    console.log('Login successful.')
    await sleep(500)
  }
  process.exit(0)
}

if (args.includes('-p')) {
  // Drain the prompt; its content does not matter here.
  for await (const _ of process.stdin) {
    // nothing
  }
  if (!signedIn()) {
    console.log(JSON.stringify({ is_error: true, result: 'Failed to authenticate: OAuth session expired and could not be refreshed' }))
    process.exit(1)
  }
  console.log(JSON.stringify({
    is_error: false,
    result: '',
    structured_output: { summary: 'Fake summary after signing in.', decisions: [], actions: [], questions: [], people: [], theirs: [] },
    total_cost_usd: 0
  }))
  process.exit(0)
}

console.error(`fake claude: nothing to do for ${args.join(' ')}`)
process.exit(2)
