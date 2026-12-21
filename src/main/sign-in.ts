import { signIn } from 'keel/claude'

/*
 * Signing Claude Code in again, when a summary found it signed out.
 *
 * The one owner of "a sign-in is under way": however many banners offer the
 * button - one per open note, a second click on the same one - there is one
 * `claude auth login` window, and every caller waits on the same run. A second
 * window would be a second OAuth flow racing the first for the same stored
 * login.
 *
 * Nib never sees a credential. The window is Claude Code's own (see keel's
 * sign-in.mjs for why it has to be a visible one), and the result is only
 * whether `claude auth status` says signed in afterwards.
 */

export interface SignInOutcome {
  ok: boolean
  reason?: string
}

let running: Promise<SignInOutcome> | null = null

export function signInToClaude(): Promise<SignInOutcome> {
  if (running === null) {
    running = signIn({ title: 'Sign in to Claude Code - Nib' }).finally(() => {
      running = null
    })
  }
  return running
}
