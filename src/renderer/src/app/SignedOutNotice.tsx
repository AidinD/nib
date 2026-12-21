import { useState } from 'react'

/*
 * The notice for a summary that found Claude Code signed out, with the button
 * that signs it in again - and then asks again by itself.
 *
 * Before this the notice said to run `claude auth login` in a terminal, which
 * is a trip out of the app to type a command for something the app can start.
 * Now: Sign in opens Claude Code's own login window (the browser does the
 * rest), the notice says it is waiting, and when the machine is signed in the
 * thing that failed runs again. A window closed early, or one that could not
 * open, leaves the notice up with what happened and the button still there.
 *
 * Only the words around it live here. Whether a sign-in is already under way
 * is the main process's to know (sign-in.ts), so two notices pressing it share
 * one window.
 */

interface SignedOutNoticeProps {
  /** What Claude Code itself said, kept as the small print. */
  reason: string
  /** What to run again once signed in, e.g. "the summary". */
  what: string
  onSignedIn: () => void
  onDismiss: () => void
}

type Step = { kind: 'idle' } | { kind: 'waiting' } | { kind: 'failed'; reason: string }

/** Claude Code's own words, out of keel's message - "(it said: ...)". */
function saidBy(reason: string): string | null {
  return /\(it said: (.*)\)\s*$/s.exec(reason)?.[1] ?? null
}

export function SignedOutNotice({ reason, what, onSignedIn, onDismiss }: SignedOutNoticeProps): React.JSX.Element {
  const [step, setStep] = useState<Step>({ kind: 'idle' })

  const start = async (): Promise<void> => {
    setStep({ kind: 'waiting' })
    const result = await window.nib.signInToClaude()
    if (result.ok) {
      setStep({ kind: 'idle' })
      onSignedIn()
      return
    }
    setStep({ kind: 'failed', reason: result.reason ?? 'Signing in did not finish.' })
  }

  const said = saidBy(reason)
  return (
    <p className="summary-error signed-out" role="alert">
      <span className="signed-out-text">
        {step.kind === 'waiting'
          ? `Finish signing in in the window that opened. ${what[0].toUpperCase()}${what.slice(1)} runs again once you are signed in.`
          : step.kind === 'failed'
            ? `Not signed in: ${step.reason}`
            : `Claude Code is signed out on this machine, so ${what} could not be made. Sign in, and it runs again.`}
        {said !== null && step.kind !== 'waiting' && <small className="signed-out-said">It said: {said}</small>}
      </span>
      <span className="signed-out-actions">
        <button type="button" className="sign-in-button" disabled={step.kind === 'waiting'} onClick={() => void start()}>
          {step.kind === 'waiting' ? 'Signing in…' : step.kind === 'failed' ? 'Try again' : 'Sign in'}
        </button>
        <button type="button" onClick={onDismiss}>
          Dismiss
        </button>
      </span>
    </p>
  )
}
