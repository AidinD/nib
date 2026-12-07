import { useEffect, useState } from 'react'
import { BOOKMARK_KEY_LABEL, SAVE_KEY_LABEL } from '@shared/replay'
import { clock } from '@shared/corner'
import type { CornerState } from '@shared/corner'

/*
 * The corner box's page (`#corner`): what the main process sends, drawn. See
 * src/main/corner.ts for when it shows and why.
 *
 * Its buttons do nothing here - they tell the main process, which asks the main
 * window, where the capture and the buffer live. A click on the card itself
 * brings Nib forward.
 */
export function CornerBox(): React.JSX.Element {
  const [state, setState] = useState<CornerState | null>(null)
  const [flashing, setFlashing] = useState(false)

  useEffect(() => {
    let cancelled = false
    void window.nib.corner.get().then((first) => {
      if (!cancelled) setState(first)
    })
    const off = window.nib.corner.onState(setState)
    return () => {
      cancelled = true
      off()
    }
  }, [])

  // The pulse restarts for each new confirmation, the same text twice included.
  const flashId = state?.flash?.id ?? 0
  useEffect(() => {
    if (flashId === 0) return
    setFlashing(true)
    const timer = window.setTimeout(() => setFlashing(false), 900)
    return () => window.clearTimeout(timer)
  }, [flashId])

  if (state === null || state.mode === 'off') {
    return <div className="corner-card is-empty" />
  }

  const recording = state.mode === 'recording'
  const badge = recording ? 'Recording' : state.paused ? 'Listening · paused' : 'Listening'
  const detail =
    state.flash !== null
      ? state.flash.text
      : state.work !== null
        ? state.work
        : state.bookmarks > 0
          ? `${state.bookmarks} ${state.bookmarks === 1 ? 'bookmark' : 'bookmarks'}`
          : recording
            ? 'recorded'
            : 'held in memory'

  return (
    <div
      className={`corner-card is-${state.mode}${state.flash !== null ? ' has-flash' : ''}${flashing ? ' is-flashing' : ''}`}
      role="status"
      title="Open Nib"
      onClick={() => window.nib.corner.action('open')}
    >
      <div className="corner-main">
        <div className="corner-badge">
          <span className={recording ? 'corner-dot' : 'corner-ring'} />
          <span>{badge}</span>
        </div>
        <div className="corner-time">{clock(state.seconds)}</div>
        <div className="corner-detail">{detail}</div>
      </div>
      <div className="corner-actions">
        <button
          type="button"
          className="corner-btn corner-bookmark"
          title={`Bookmark this moment (${BOOKMARK_KEY_LABEL})`}
          onClick={(event) => {
            event.stopPropagation()
            window.nib.corner.action('bookmark')
          }}
        >
          <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true">
            <path d="M4 2h8v12l-4-3-4 3z" fill="currentColor" />
          </svg>
        </button>
        {!recording && (
          <button
            type="button"
            className="corner-btn corner-save"
            title={`Save what is held into the Inbox and transcribe it (${SAVE_KEY_LABEL})`}
            disabled={!state.canSave}
            onClick={(event) => {
              event.stopPropagation()
              window.nib.corner.action('save')
            }}
          >
            Save
          </button>
        )}
      </div>
      <button
        type="button"
        className="corner-close"
        title="Hide this box - the capture carries on. Bring it back from Nib (the Listen strip or the recording bar)."
        onClick={(event) => {
          event.stopPropagation()
          window.nib.corner.action('hide')
        }}
      >
        ×
      </button>
    </div>
  )
}
