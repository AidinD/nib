/*
 * Listening - the buffer of the last minutes - as the main process and the
 * windows both need to know it. The buffer itself is in the main window's page:
 * src/renderer/src/lib/replay.ts. See DECISIONS 2026-12-07.
 */

/**
 * Save the buffer, from anywhere. Registered only while the buffer is listening,
 * so it holds the key away from other programs only while it means something.
 *
 * On a Swedish keyboard Ctrl+Alt is AltGr, so these are AltGr+S and AltGr+B as
 * well - neither has a character on that layout (AltGr+E and AltGr+M do).
 */
export const SAVE_ACCELERATOR = 'Control+Alt+S'
export const SAVE_KEY_LABEL = 'Ctrl+Alt+S'

/** A bookmark at this moment - while listening, or during a recording. */
export const BOOKMARK_ACCELERATOR = 'Control+Alt+B'
export const BOOKMARK_KEY_LABEL = 'Ctrl+Alt+B'

/** What the main window tells the main process whenever listening changes. */
export interface ReplayReport {
  listening: boolean
  /** Seconds held when this was sent. */
  seconds: number
  bookmarks: number
  /** A recording holds the capture. */
  held: boolean
}

/** Which of the two keys could be registered - false when another program holds one. */
export interface ReplayKeys {
  save: boolean
  bookmark: boolean
}

/**
 * A saved buffer's note title: the day and the span of wall-clock time it
 * covers - from when its oldest audio was heard, which is not "now minus its
 * length" when a recording held the buffer in between.
 */
export function replayTitle(startMs: number, endMs: number): string {
  const pad = (n: number): string => String(n).padStart(2, '0')
  const end = new Date(endMs)
  const start = new Date(Math.min(startMs, endMs))
  const day = `${start.getFullYear()}-${pad(start.getMonth() + 1)}-${pad(start.getDate())}`
  const at = (d: Date): string => `${pad(d.getHours())}:${pad(d.getMinutes())}`
  return `${day} ${at(start)}–${at(end)}`
}
