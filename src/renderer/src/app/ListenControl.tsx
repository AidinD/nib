import { useEffect, useState } from 'react'
import { BOOKMARK_KEY_LABEL, SAVE_KEY_LABEL } from '@shared/replay'
import type { ReplayKeys } from '@shared/replay'
import { listeningState, onListeningChange } from '../lib/replay'
import type { ListeningState } from '../lib/replay'

/*
 * Listen, in the header: off until pressed, and plainly on while it runs.
 *
 * Off it is one button. On it is a strip with a ring, how much is held, the
 * bookmarks, Save and Stop - in the header rather than in a note, because it
 * belongs to no note: it is the machine listening, whatever is open. The
 * taskbar shows a ring as well (main/quick.ts), for when Nib is behind the call.
 *
 * Stop asks first once more than a minute is held: it forgets everything, and
 * a stray click must not cost an hour. Save does not ask - nothing is lost by
 * it, the buffer becomes a recording. See DECISIONS 2026-12-07.
 */

/** Whether the corner box is dismissed - main/corner.ts. */
export function useCornerHidden(): boolean {
  const [hidden, setHidden] = useState(false)
  useEffect(() => {
    let cancelled = false
    void window.nib.corner.hidden().then((value) => {
      if (!cancelled) setHidden(value)
    })
    const off = window.nib.corner.onHidden(setHidden)
    return () => {
      cancelled = true
      off()
    }
  }, [])
  return hidden
}

/** Brings a dismissed corner box back. */
export function ShowCornerButton(): React.JSX.Element {
  return (
    <button
      type="button"
      className="corner-show"
      title="Show the box in the corner of the screen again"
      onClick={() => window.nib.corner.show()}
    >
      Show box
    </button>
  )
}

function held(seconds: number): string {
  const minutes = Math.floor(seconds / 60)
  return minutes >= 1 ? `${minutes} min` : `${seconds} s`
}

export function ListenControl({
  onStart,
  onStop,
  onSave,
  saving,
  flash
}: {
  onStart: () => void
  /** Ask first when there is something to lose - the caller owns the dialog. */
  onStop: () => void
  onSave: () => void
  /** 0..1 while a save is being written, else null. */
  saving: number | null
  /** A short word after a hotkey, so a press made from inside a call is seen to land. */
  flash: string | null
}): React.JSX.Element {
  const [state, setState] = useState<ListeningState>(listeningState)
  const [keys, setKeys] = useState<ReplayKeys>({ save: true, bookmark: true })
  const boxHidden = useCornerHidden()

  useEffect(() => {
    const refresh = (): void => setState(listeningState())
    const off = onListeningChange(refresh)
    // Held time grows with no event to say so.
    const timer = window.setInterval(refresh, 1000)
    return () => {
      off()
      window.clearInterval(timer)
    }
  }, [])

  useEffect(() => {
    void window.nib.replay.keys().then(setKeys)
    return window.nib.replay.onKeys(setKeys)
  }, [])

  if (!state.on) {
    return (
      <button
        type="button"
        className="listen-start"
        title={`Keep the last minutes of the call in memory, to save afterwards (${SAVE_KEY_LABEL})`}
        onClick={onStart}
      >
        Listen
      </button>
    )
  }

  const taken = [!keys.save ? SAVE_KEY_LABEL : null, !keys.bookmark ? BOOKMARK_KEY_LABEL : null].filter(
    (key): key is string => key !== null
  )
  const title = [
    `Listening: the last ${state.minutes} min are kept in memory, nothing is written until you save.`,
    `${SAVE_KEY_LABEL} saves them into the Inbox and transcribes them. ${BOOKMARK_KEY_LABEL} drops a bookmark.`,
    taken.length > 0 ? `${taken.join(' and ')} could not be registered - another program holds it.` : '',
    state.problem !== null ? `Something is wrong: ${state.problem}. Stop and start Listen again.` : ''
  ]
    .filter((line) => line.length > 0)
    .join('\n')

  return (
    <div className={`listen-strip${state.held ? ' is-held' : ''}`} title={title} role="status">
      <span className="listen-ring" />
      <span className="listen-label">
        {saving !== null
          ? `Saving… ${Math.round(saving * 100)}%`
          : flash !== null
            ? flash
            : state.problem !== null
              ? `Listening · ${state.problem}`
              : state.held
              ? 'Listening · paused while recording'
              : `Listening · ${held(state.seconds)}`}
      </span>
      {state.bookmarks > 0 && (
        <span className="listen-marks">
          {state.bookmarks} {state.bookmarks === 1 ? 'bookmark' : 'bookmarks'}
        </span>
      )}
      {(taken.length > 0 || state.problem !== null) && <span className="listen-warn">!</span>}
      {boxHidden && <ShowCornerButton />}
      <button type="button" className="listen-save" disabled={saving !== null || state.seconds < 1} onClick={onSave}>
        Save
      </button>
      <button type="button" className="listen-stop" disabled={saving !== null} onClick={onStop}>
        Stop
      </button>
    </div>
  )
}
