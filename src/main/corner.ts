import { ipcMain, screen } from 'electron'
import { CORNER_HEIGHT, CORNER_MARGIN, CORNER_WIDTH } from '@shared/corner'
import type { CornerAction, CornerState } from '@shared/corner'
import { currentRecording, isRecording, recordedSeconds } from './recordings'
import { cornerBoxWindow, existingCornerWindow, mainWindows } from './windows'
import { listeningNow } from './replay'
import { inMainWindow } from './quick'

/*
 * The corner box: while Nib listens or records, a small card at the bottom
 * right of the screen says so - which one, how long, how many bookmarks - and
 * confirms a bookmark the moment it is taken. Asked for after the first real
 * use of Listen: Ctrl+Alt+B pressed from inside a call gave no sign at all that
 * anything had happened, because the only place that said so was Nib's own
 * header, behind the call.
 *
 * Modelled on PomPom's pinned mini widget (frameless, transparent, always on
 * top, bottom right of the work area), with three differences: it is shown
 * without taking focus, it is kept out of screen captures, and it can be dismissed - × on the
 * box - and brought back from the Listen strip or the recording bar. Dismissing
 * it changes nothing about the capture. The dismissal lasts until the capture
 * stops; the next one shows the box again.
 *
 * A bookmark while it is dismissed shows it for two seconds and puts it away
 * again. It is invisible to a screen share either way, and a bookmark that
 * cannot be seen to land is the problem this box exists to solve.
 *
 * All of it is decided here, in the main process, from what it already knows:
 * the buffer's last report, the recording's bytes, the save's progress, the
 * transcriptions running. The box's page only draws what it is sent.
 */

const FLASH_MS = 2500

let hidden = false
let peekUntil = 0
let wasCapturing = false
let flash: CornerState['flash'] = null
let flashId = 0
let flashTimer: ReturnType<typeof setTimeout> | null = null
let ticker: ReturnType<typeof setInterval> | null = null
/** The page's progress through decoding a save, 0..1, or null when none runs. */
let saving: number | null = null
/** Transcriptions running, by recording path, with what each is doing. */
const working = new Map<string, string>()
/** Bookmarks in the recording running now - the page says how many as each lands. */
let recordingMarks = 0
let recordingPath: string | null = null

function capturing(): boolean {
  return listeningNow().listening || isRecording()
}

function state(): CornerState {
  const listening = listeningNow()
  const recording = isRecording()
  const path = currentRecording()?.path ?? null
  if (path !== recordingPath) {
    recordingPath = path
    recordingMarks = 0
  }
  const work =
    saving !== null
      ? `Saving… ${Math.round(saving * 100)}%`
      : working.size > 0
        ? [...working.values()][working.size - 1]
        : null
  return {
    mode: recording ? 'recording' : listening.listening ? 'listening' : 'off',
    seconds: recording ? recordedSeconds() : listening.seconds,
    paused: listening.listening && listening.held,
    bookmarks: recording ? recordingMarks : listening.bookmarks,
    canSave: listening.listening && !listening.held && saving === null,
    keys: listening.keys,
    work,
    flash
  }
}

/** Whether the box is dismissed - for the strip's "show the box" button. */
export function cornerHidden(): boolean {
  return hidden
}

function tellMainWindows(): void {
  for (const window of mainWindows()) {
    if (!window.isDestroyed()) {
      window.webContents.send('corner:hidden', hidden)
    }
  }
}

function place(window: Electron.BrowserWindow): void {
  const { workArea } = screen.getPrimaryDisplay()
  window.setBounds({
    x: workArea.x + workArea.width - CORNER_WIDTH - CORNER_MARGIN,
    y: workArea.y + workArea.height - CORNER_HEIGHT - CORNER_MARGIN,
    width: CORNER_WIDTH,
    height: CORNER_HEIGHT
  })
}

function push(): void {
  const window = existingCornerWindow()
  if (window !== null) {
    window.webContents.send('corner:state', state())
  }
}

/** Bring the box in line with what is running now. Cheap; called on every change. */
export function refreshCorner(): void {
  const on = capturing()
  if (!on && wasCapturing && hidden) {
    // The dismissal is for this capture; the next one shows the box again.
    hidden = false
    tellMainWindows()
  }
  wasCapturing = on
  const visible = on && (!hidden || Date.now() < peekUntil)
  const existing = existingCornerWindow()
  if (visible) {
    const window = existing ?? cornerBoxWindow(CORNER_WIDTH, CORNER_HEIGHT)
    if (!window.isVisible()) {
      place(window)
      window.showInactive()
    }
    if (ticker === null) {
      ticker = setInterval(push, 1000)
    }
    push()
  } else {
    if (existing?.isVisible() === true) {
      existing.hide()
    }
    if (ticker !== null) {
      clearInterval(ticker)
      ticker = null
    }
  }
}

function setHidden(next: boolean): void {
  if (hidden === next) {
    return
  }
  hidden = next
  peekUntil = 0
  console.log(`[corner] ${hidden ? 'dismissed' : 'shown again'}`)
  tellMainWindows()
  refreshCorner()
}

/** A short confirmation on the box - shown for a moment even when it is dismissed. */
function confirm(text: string): void {
  flash = { text, id: ++flashId }
  if (flashTimer !== null) {
    clearTimeout(flashTimer)
  }
  if (hidden) {
    peekUntil = Date.now() + FLASH_MS
  }
  flashTimer = setTimeout(() => {
    flash = null
    flashTimer = null
    refreshCorner()
  }, FLASH_MS)
  refreshCorner()
}

/** The page's save of the buffer: its progress, or null when it is done. */
export function cornerSaving(fraction: number | null): void {
  saving = fraction
  push()
}

/** A transcription's progress - the text to show - or null when it is done. */
export function cornerWorking(path: string, text: string | null, done?: string): void {
  if (text === null) {
    working.delete(path)
    if (done !== undefined && capturing()) {
      confirm(done)
      return
    }
  } else {
    working.set(path, text)
  }
  push()
}

/*
 * Nib in front, from a click on the box.
 *
 * A real click activates the box first, which gives Nib the right to take the
 * foreground, and focus() is then enough. Without that right - a click Windows
 * did not count as the last input, say - Windows refuses the focus and only
 * flashes the taskbar button, and a window that was behind the call stays
 * there. So it is also lifted to the top of the ordinary windows: on top for
 * an instant and back, unless the person pinned it on top themselves.
 */
function openMain(): void {
  const window = mainWindows()[0]
  if (window === undefined || window.isDestroyed()) {
    return
  }
  if (window.isMinimized()) {
    window.restore()
  }
  window.show()
  if (!window.isAlwaysOnTop()) {
    window.setAlwaysOnTop(true)
    window.setAlwaysOnTop(false)
  }
  window.moveTop()
  window.focus()
}

export function registerCorner(): void {
  ipcMain.handle('corner:get', () => state())
  ipcMain.handle('corner:hidden', () => hidden)
  ipcMain.on('corner:show', () => setHidden(false))
  ipcMain.on('corner:action', (_event, action: CornerAction) => {
    switch (action) {
      case 'hide':
        setHidden(true)
        return
      case 'open':
        openMain()
        return
      case 'bookmark':
        void inMainWindow('window.__nibReplay.bookmark()')
        return
      case 'save':
        void inMainWindow('window.__nibReplay.save()')
        return
    }
  })
  if (process.env['NIB_E2E'] === '1') {
    // Whether the box is on screen: its page cannot tell, a hidden window's included.
    ipcMain.handle('e2e:corner-visible', () => existingCornerWindow()?.isVisible() === true)
  }
  // The page took a bookmark - from a key, the strip, the recording bar or the box.
  ipcMain.on('replay:bookmarked', (_event, mark: { count: number; recording: boolean }) => {
    state() // brings recordingMarks to the recording running now
    if (mark?.recording === true) {
      recordingMarks = Number(mark.count) || recordingMarks + 1
    }
    const count = mark?.recording === true ? recordingMarks : Number(mark?.count) || 0
    console.log(`[corner] bookmark ${count} confirmed`)
    confirm(count > 1 ? `Bookmarked · ${count}` : 'Bookmarked')
  })
}
