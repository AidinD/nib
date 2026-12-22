import { join } from 'path'
import { BrowserWindow, shell } from 'electron'
import { is } from '@electron-toolkit/utils'

const preload = join(__dirname, '../preload/index.mjs')

/**
 * Shared window setup: the same preload bridge, no node integration in the
 * renderer, and external links opened in the real browser rather than swallowed
 * by a frameless app window with no way back.
 */
function baseWebPreferences(): Electron.WebPreferences {
  return {
    preload,
    sandbox: false,
    contextIsolation: true,
    nodeIntegration: false,
    /*
     * Swedish first, then English.
     *
     * The spell checker defaults to the app's own locale, which is English - so
     * a notebook written in Swedish came up with a red line under almost every
     * word, and the one language it could not check was the one being used. Both
     * are listed because notes here mix them freely.
     */
    spellcheck: true
  }
}

/**
 * Which dictionaries the spell checker uses.
 *
 * Set per window rather than once at startup because a sticky window can be the
 * first one opened, and a session's languages are only honoured from the point
 * they are set - the window already loaded keeps the locale it started with.
 */
function setDictionaries(window: BrowserWindow): void {
  try {
    window.webContents.session.setSpellCheckerLanguages(['sv', 'en-US'])
  } catch {
    // An unavailable dictionary throws rather than degrading; English on its own
    // is better than no window.
  }
}

/**
 * Let the window capture the machine's own audio output.
 *
 * The far end of a meeting comes out of the speakers, not the microphone, so a
 * recording that only takes the mic gets half a conversation. Windows can hand
 * back a loopback of what is being played, and Electron exposes it here - in the
 * main process, because `getDisplayMedia` in the renderer cannot choose a source
 * on its own.
 *
 * `useSystemPicker: false` and no video source: this is not screen sharing and
 * must never look like it. Nothing is captured but audio, and the renderer's
 * request is answered without a picker appearing.
 */
function allowLoopbackAudio(window: BrowserWindow): void {
  window.webContents.session.setDisplayMediaRequestHandler(
    (_request, callback) => {
      callback({ audio: 'loopback' })
    },
    { useSystemPicker: false }
  )
}

function openLinksExternally(window: BrowserWindow): void {
  window.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url)
    return { action: 'deny' }
  })
}

/**
 * Load the renderer, from the dev server when one is running and from the built
 * files otherwise. `hash` is what tells one window type from another: the main
 * window gets none, a sticky window gets `#sticky/<noteId>`.
 */
function loadRenderer(window: BrowserWindow, hash = ''): void {
  const devServer = process.env['ELECTRON_RENDERER_URL']
  if (is.dev && devServer !== undefined) {
    void window.loadURL(`${devServer}${hash.length > 0 ? `/#${hash}` : ''}`)
  } else {
    void window.loadFile(join(__dirname, '../renderer/index.html'), {
      hash: hash.length > 0 ? hash : undefined
    })
  }
}

/** Called with every main window made - see `stopBeforeClosing` in quick.ts. */
let mainWindowHook: ((window: BrowserWindow) => void) | null = null

export function onMainWindowCreated(hook: (window: BrowserWindow) => void): void {
  mainWindowHook = hook
}

/**
 * The main window: 1240x780 and frameless, per the design spec - no title bar
 * and no window buttons, because the header row does that job.
 */
export function createMainWindow(): BrowserWindow {
  const window = new BrowserWindow({
    width: 1240,
    height: 780,
    minWidth: 900,
    minHeight: 560,
    show: false,
    frame: false,
    backgroundColor: '#1b1c1f',
    autoHideMenuBar: true,
    webPreferences: baseWebPreferences()
  })

  window.once('ready-to-show', () => {
    window.show()
  })
  mainWindowHook?.(window)
  openLinksExternally(window)
  setDictionaries(window)
  // Only the main window: a sticky note is not where a meeting is recorded.
  allowLoopbackAudio(window)
  loadRenderer(window)
  return window
}

/**
 * Sticky windows, one per pinned note, keyed by note id so asking twice focuses
 * the existing window instead of opening a second copy of the same note.
 */
const stickyWindows = new Map<string, BrowserWindow>()

/**
 * Called when a sticky window closes, so the note can stop being pinned.
 *
 * A sticky window IS the note's pin - closing the window and leaving the card
 * marked sticky would be a lie. This has to come from the window's own `closed`
 * event rather than from the × button, so that Alt+F4 and every other way of
 * closing a window is covered too.
 */
let stickyClosedHandler: ((noteId: string) => void) | null = null

export function onStickyClosed(handler: (noteId: string) => void): void {
  stickyClosedHandler = handler
}

/** 280x320, always on top, frameless - the drag strip in the window does that job. */
export function openStickyWindow(noteId: string): BrowserWindow {
  const existing = stickyWindows.get(noteId)
  if (existing !== undefined && !existing.isDestroyed()) {
    existing.focus()
    return existing
  }

  // Fanned out from the top-right of the primary display so a second sticky does
  // not land exactly on top of the first.
  const offset = stickyWindows.size * 28

  const window = new BrowserWindow({
    width: 280,
    height: 320,
    x: undefined,
    y: undefined,
    show: false,
    frame: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    backgroundColor: '#26282c',
    webPreferences: baseWebPreferences()
  })

  window.setPosition(window.getPosition()[0] + offset, window.getPosition()[1] + offset)
  window.once('ready-to-show', () => {
    window.show()
  })
  window.on('closed', () => {
    stickyWindows.delete(noteId)
    stickyClosedHandler?.(noteId)
  })
  openLinksExternally(window)
  setDictionaries(window)
  loadRenderer(window, `sticky/${noteId}`)

  stickyWindows.set(noteId, window)
  return window
}

export function closeStickyWindow(noteId: string): void {
  const window = stickyWindows.get(noteId)
  if (window !== undefined && !window.isDestroyed()) {
    window.close()
  }
}

/**
 * The quick-record prompt - Ctrl+Alt+, from anywhere. See quick.ts.
 *
 * One, made the first time the key is pressed and then kept, hidden, so the
 * next press shows it at once instead of loading a page while you wait.
 */
let quickWindow: BrowserWindow | null = null

export function quickRecordWindow(): BrowserWindow {
  if (quickWindow !== null && !quickWindow.isDestroyed()) {
    return quickWindow
  }
  const window = new BrowserWindow({
    width: 440,
    height: 176,
    show: false,
    frame: false,
    resizable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    fullscreenable: false,
    minimizable: false,
    maximizable: false,
    backgroundColor: '#1b1c1f',
    webPreferences: baseWebPreferences()
  })
  window.setAlwaysOnTop(true, 'screen-saver')
  // Clicking anywhere else puts it away, as Jot's does: it is a prompt, not a
  // window to manage. The recording it started carries on regardless.
  window.on('blur', () => {
    if (window.isVisible()) {
      window.hide()
    }
  })
  window.on('closed', () => {
    quickWindow = null
  })
  loadRenderer(window, 'quick')
  quickWindow = window
  return window
}

export function existingQuickWindow(): BrowserWindow | null {
  return quickWindow !== null && !quickWindow.isDestroyed() ? quickWindow : null
}

export function closeQuickWindow(): void {
  if (quickWindow !== null && !quickWindow.isDestroyed()) {
    quickWindow.destroy()
  }
  quickWindow = null
}

/**
 * The corner box - see corner.ts. Made when a capture first starts, then kept,
 * hidden, like the quick prompt.
 *
 * Focusable, though it is shown without taking focus. 0.25.1 made it
 * unfocusable, so a click would not take the keyboard from the call - and no
 * click reached it at all: Windows asks a window whether a click should
 * activate it (WM_MOUSEACTIVATE), Chromium answers MA_NOACTIVATEANDEAT for one
 * that cannot be activated, and Windows throws the press away. Measured on the
 * box: 4, against 1 for the main window. So a click on it now activates it, as a
 * click on any window does; Ctrl+Alt+B and Ctrl+Alt+S are the way to act
 * without leaving the call's window. test/e2e/corner-click.steps.mjs clicks it
 * the way Windows does, which the CDP clicks in corner.steps.mjs never could.
 *
 * Kept out of screen captures by `showCornerBox` below, not here: asked for on
 * a window that has not been shown, it does nothing. It can be dismissed as
 * well, for the screen it covers.
 */
let cornerWindow: BrowserWindow | null = null

export function cornerBoxWindow(width: number, height: number): BrowserWindow {
  if (cornerWindow !== null && !cornerWindow.isDestroyed()) {
    return cornerWindow
  }
  const window = new BrowserWindow({
    width,
    height,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: false,
    movable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    fullscreenable: false,
    minimizable: false,
    maximizable: false,
    title: 'Nib',
    webPreferences: { ...baseWebPreferences(), spellcheck: false, backgroundThrottling: false }
  })
  window.setAlwaysOnTop(true, 'screen-saver')
  window.on('closed', () => {
    cornerWindow = null
  })
  loadRenderer(window, 'corner')
  cornerWindow = window
  return window
}

/**
 * Put the corner box on screen, without taking focus and left out of screen
 * captures. The only way it is shown.
 *
 * It is for the person at this screen, and presenting is exactly when it must
 * not be in the picture. The order is the point: `setContentProtection` before
 * the show does nothing, and hiding the window drops it, so it is asked for
 * after every show. Measured from Windows on this window: display affinity 0
 * (in the picture) each time it came up when it was asked for once at creation,
 * as 0.25.1 to 0.25.6 did. Electron reports neither.
 */
export function showCornerBox(window: BrowserWindow): void {
  window.showInactive()
  window.setContentProtection(true)
}

export function existingCornerWindow(): BrowserWindow | null {
  return cornerWindow !== null && !cornerWindow.isDestroyed() ? cornerWindow : null
}

/** Every window that is not a sticky, the quick prompt or the corner box - today that is just the main window. */
export function mainWindows(): BrowserWindow[] {
  const sticky = new Set(stickyWindows.values())
  return BrowserWindow.getAllWindows().filter(
    (window) => !sticky.has(window) && window !== quickWindow && window !== cornerWindow
  )
}

/**
 * Send to a window's page - only while it still has one.
 *
 * Every message from the main process to a window goes through here, and that
 * is the rule this exists to keep: nothing is sent to a page that is gone. A
 * window outlives its page by a moment as it closes - the webContents is
 * destroyed first, and fires 'destroyed' while `window.isDestroyed()` is still
 * false - and `send` on it throws "Object has been destroyed". Uncaught in the
 * main process, that is a native error dialog, and 0.25.0 to 0.25.2 showed it
 * on every close: the main window's 'destroyed' forgot the listening buffer,
 * which updated the keys, which told the main window - the one going. The
 * windows' own checks looked at the window, never at its page.
 *
 * `test/main-sends.test.mjs` fails if a `webContents.send` appears anywhere
 * else in the main process.
 */
export function sendToPage(
  window: BrowserWindow | null | undefined,
  channel: string,
  ...args: unknown[]
): boolean {
  if (window === null || window === undefined || window.isDestroyed() || window.webContents.isDestroyed()) {
    return false
  }
  window.webContents.send(channel, ...args)
  return true
}

/** Every open window, used to broadcast "the data on disk changed". */
export function allWindows(): BrowserWindow[] {
  return BrowserWindow.getAllWindows()
}
