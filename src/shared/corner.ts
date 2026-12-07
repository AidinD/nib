/*
 * The corner box: a small always-on-top card at the bottom right of the screen
 * while Nib is listening or recording. See src/main/corner.ts and DECISIONS
 * 2026-12-07 (the corner box).
 */

export const CORNER_WIDTH = 280
export const CORNER_HEIGHT = 92
/** Gap from the work area's edges - the screen less the taskbar. */
export const CORNER_MARGIN = 16

export interface CornerState {
  /** A recording wins when both run: it is what is being written. */
  mode: 'recording' | 'listening' | 'off'
  /** Seconds recorded, or held by the buffer. */
  seconds: number
  /** Listening, but a recording holds the buffer. */
  paused: boolean
  bookmarks: number
  /** Save is offered only while the buffer listens and is not held. */
  canSave: boolean
  keys: { save: boolean; bookmark: boolean }
  /** What is being done with audio already taken: saving, transcribing. */
  work: string | null
  /** A short confirmation - "Bookmarked" - with an id, so the same text twice flashes twice. */
  flash: { text: string; id: number } | null
}

export type CornerAction = 'bookmark' | 'save' | 'hide' | 'open'

/** "4:07" under an hour, "1:04:07" over it. */
export function clock(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const rest = String(total % 60).padStart(2, '0')
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, '0')}:${rest}` : `${minutes}:${rest}`
}
