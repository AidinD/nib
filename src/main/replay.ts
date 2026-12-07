import { globalShortcut, ipcMain } from 'electron'
import { BOOKMARK_ACCELERATOR, SAVE_ACCELERATOR } from '@shared/replay'
import type { ReplayKeys, ReplayReport } from '@shared/replay'
import { appendSavedBuffer, closeSavedBuffer, isRecording, openSavedBuffer } from './recordings'
import { existingQuickWindow, mainWindows } from './windows'
import { inMainWindow, setSavingInPage, showListeningIndicator } from './quick'
import { cornerSaving, refreshCorner } from './corner'

/*
 * Listening, as the main process sees it: the two keys, the taskbar ring, and
 * the file a saved buffer is written to. The buffer itself lives in the main
 * window's page (renderer/src/lib/replay.ts), next to the capture it shares
 * with recording, and tells this side whenever it changes.
 *
 * The keys are registered only while they mean something - Ctrl+Alt+S while the
 * buffer listens, Ctrl+Alt+B while it listens or a recording runs - so Nib does
 * not hold two system-wide keys away from other programs all day for a feature
 * that is off. A key another program already holds is answered false, logged,
 * and said in the app, as quick record's is.
 */

let report: ReplayReport = { listening: false, seconds: 0, bookmarks: 0, held: false }
let reportedAt = Date.now()
const keys: ReplayKeys = { save: false, bookmark: false }

/** The buffer as last reported, its held time moved on by the clock since. */
export function listeningNow(): ReplayReport & { keys: ReplayKeys } {
  const moved = report.listening && !report.held ? (Date.now() - reportedAt) / 1000 : 0
  return { ...report, seconds: Math.round(report.seconds + moved), keys: { ...keys } }
}

function want(accelerator: string, on: boolean, run: () => void): boolean {
  if (!on) {
    if (globalShortcut.isRegistered(accelerator)) {
      globalShortcut.unregister(accelerator)
      console.log(`[replay] unregister ${accelerator}`)
    }
    return false
  }
  if (globalShortcut.isRegistered(accelerator)) {
    return true
  }
  let ok = false
  try {
    ok = globalShortcut.register(accelerator, run)
  } catch (error) {
    console.error(`[replay] ${accelerator} could not be registered`, error)
  }
  console.log(`[replay] register ${accelerator}: ${ok}`)
  return ok
}

async function pressSave(): Promise<void> {
  console.log(`[replay] ${SAVE_ACCELERATOR} pressed`)
  const result = await inMainWindow<{ ok: boolean; error?: string }>('window.__nibReplay.save()')
  console.log(`[replay] save: ${result.ok ? 'saved' : result.error}`)
}

async function pressBookmark(): Promise<void> {
  console.log(`[replay] ${BOOKMARK_ACCELERATOR} pressed`)
  const result = await inMainWindow<{ ok: boolean; error?: string }>('window.__nibReplay.bookmark()')
  console.log(`[replay] bookmark: ${result.ok ? 'dropped' : result.error}`)
}

/** Bring the keys and the ring in line with what is running now. */
export function updateReplayKeys(): void {
  const recording = isRecording()
  keys.save = want(SAVE_ACCELERATOR, report.listening, () => void pressSave())
  keys.bookmark = want(BOOKMARK_ACCELERATOR, report.listening || recording, () => void pressBookmark())
  showListeningIndicator(report.listening)
  refreshCorner()
  for (const window of mainWindows()) {
    if (!window.isDestroyed()) {
      window.webContents.send('replay:keys', { ...keys })
    }
  }
}

export function registerReplay(recordingsDir: () => string): void {
  ipcMain.on('replay:report', (_event, next: ReplayReport) => {
    report = {
      listening: next?.listening === true,
      seconds: Number(next?.seconds) || 0,
      bookmarks: Number(next?.bookmarks) || 0,
      held: next?.held === true
    }
    reportedAt = Date.now()
    updateReplayKeys()
  })
  ipcMain.handle('replay:keys', () => ({ ...keys }))
  ipcMain.on('replay:saving', (_event, saving: boolean, fraction?: number) => {
    setSavingInPage(saving === true)
    cornerSaving(saving === true ? Math.min(1, Math.max(0, Number(fraction) || 0)) : null)
  })

  /*
   * A saved buffer, written as an ordinary recording file - see
   * `openSavedBuffer`. `replay:chunk` is `on` for the same reason
   * `recording:chunk` is.
   */
  ipcMain.handle('replay:open', (_event, noteId: string) => openSavedBuffer(recordingsDir(), noteId, 2))
  ipcMain.on('replay:chunk', (_event, path: string, chunk: Uint8Array) => appendSavedBuffer(path, chunk))
  ipcMain.handle('replay:close', (_event, path: string) => closeSavedBuffer(path))

  // From the Ctrl+Alt+, prompt.
  ipcMain.handle('quick:save', async () => {
    existingQuickWindow()?.hide()
    return inMainWindow<{ ok: boolean; error?: string }>('window.__nibReplay.save()')
  })

  if (process.env['NIB_E2E'] === '1') {
    ipcMain.handle('e2e:replay-hotkey', (_event, which: 'save' | 'bookmark') =>
      which === 'save' ? pressSave() : pressBookmark()
    )
  }
}

/** The main window went away: the buffer went with its page. */
export function forgetListening(): void {
  report = { listening: false, seconds: 0, bookmarks: 0, held: false }
  updateReplayKeys()
}

export function unregisterReplay(): void {
  globalShortcut.unregister(SAVE_ACCELERATOR)
  globalShortcut.unregister(BOOKMARK_ACCELERATOR)
}
