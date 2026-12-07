import { createHash } from 'crypto'
import { existsSync, promises as fs } from 'fs'
import { basename, dirname, extname, join, normalize, sep } from 'path'
import { pathToFileURL } from 'url'
import { app, BrowserWindow, clipboard, dialog, ipcMain, net, protocol } from 'electron'
import { electronApp, is, optimizer } from '@electron-toolkit/utils'
import type { DrawingDoc, NibIndex, NoteDoc } from '@shared/types'
import { ASSETS_DIR, migrateLegacyData, resolveDataDir } from './data-dir'
import {
  appendLead,
  appendSamples,
  closeAllSavedBuffers,
  deleteRecording,
  isSavingBuffer,
  audioByNote,
  isRecording,
  moveRecording,
  startRecording,
  stopRecording,
  findCallEnd,
  trimRecording,
  sweepRecordings,
  writeImportedRecording
} from './recordings'
import { transcribe, whisperStatus } from 'keel/whisper'
import { labelSegments } from 'keel/diarize'
import { diarizeFile, voicesStatus } from './diarize'
import { describeVerdict, logLabelling, mixFolder, readCallLevels, writeLevelledMix } from './call-levels'
import { labelCall } from '@shared/call-voices'
import { loadScreenshots, readGlossary, summarise } from './summary'
import type { SummaryRequest } from './summary'
import { NoteStorage } from './storage'
import { installUpdateNow, pendingUpdate, startUpdateChecks } from './updater'
import {
  registerQuickRecord,
  showRecordingIndicator,
  stopBeforeClosing,
  unregisterQuickRecord
} from './quick'
import { forgetListening, registerReplay, unregisterReplay, updateReplayKeys } from './replay'
import { cornerWorking, registerCorner } from './corner'
import {
  allWindows,
  closeQuickWindow,
  existingCornerWindow,
  closeStickyWindow,
  createMainWindow,
  existingQuickWindow,
  onMainWindowCreated,
  mainWindows,
  onStickyClosed,
  openStickyWindow
} from './windows'

/**
 * Images pasted into a note are written to the assets folder and referenced
 * through this scheme rather than embedded as base64 in the note file.
 *
 * A note file stays small and diffable that way, and the same image pasted into
 * two notes is stored once. It has to be registered as privileged before the app
 * is ready, so the renderer may load it from a page with a strict CSP.
 */
const ASSET_SCHEME = 'nib-asset'

protocol.registerSchemesAsPrivileged([
  {
    scheme: ASSET_SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true }
  }
])

let storage: NoteStorage | null = null

/**
 * Set once the app is on its way out.
 *
 * Quitting closes every sticky window, and unpinning notes because the app is
 * closing would mean coming back to none of them.
 */
let quitting = false

function store(): NoteStorage {
  if (storage === null) {
    throw new Error('The Nib storage layer was used before the app was ready')
  }
  return storage
}

/** Broadcast that the data on disk changed, so every open window reloads. */
function broadcastIndexChanged(): void {
  for (const window of allWindows()) {
    if (!window.isDestroyed()) {
      window.webContents.send('index:changed')
    }
  }
}

/**
 * Resolve an asset URL to a file inside the assets folder, or null when the path
 * tries to climb out of it. The renderer supplies these paths, so the containment
 * check is not optional.
 */
function resolveAssetPath(url: string): string | null {
  const assetsRoot = join(store().directory, ASSETS_DIR)
  let pathname: string
  try {
    pathname = decodeURIComponent(new URL(url).pathname)
  } catch {
    return null
  }
  const resolved = normalize(join(assetsRoot, pathname))
  if (resolved !== assetsRoot && !resolved.startsWith(assetsRoot + sep)) {
    return null
  }
  return resolved
}

const IMAGE_EXTENSIONS: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/svg+xml': 'svg',
  'image/bmp': 'bmp'
}

/**
 * Write a pasted or dropped image into the assets folder and hand back its URL.
 *
 * The filename is the content hash, so pasting the same image twice writes one
 * file, and re-pasting after an undo cannot produce a second copy.
 */
async function writeAsset(dataUrl: string): Promise<string> {
  const match = /^data:([a-z+/-]+);base64,([A-Za-z0-9+/=]+)$/i.exec(dataUrl)
  if (match === null) {
    throw new Error('Only base64 data URLs can be stored as note assets')
  }
  const [, mime, base64] = match
  const extension = IMAGE_EXTENSIONS[mime.toLowerCase()]
  if (extension === undefined) {
    throw new Error(`Unsupported image type: ${mime}`)
  }

  const bytes = Buffer.from(base64, 'base64')
  const name = `${createHash('sha256').update(bytes).digest('hex').slice(0, 32)}.${extension}`
  const target = join(store().directory, ASSETS_DIR, name)

  // Content-addressed, so an existing file with this name already holds exactly
  // these bytes and rewriting it would be pure churn.
  const exists = await fs
    .access(target)
    .then(() => true)
    .catch(() => false)
  if (!exists) {
    // Temp file plus rename, as with the note files - a half-written image must
    // never be reachable under its final name. No retry loop is needed here: the
    // name is a content hash, so two writers racing produce identical bytes.
    await fs.mkdir(join(store().directory, ASSETS_DIR), { recursive: true })
    const temp = `${target}.${Math.random().toString(36).slice(2)}.tmp`
    await fs.writeFile(temp, bytes)
    await fs.rename(temp, target).catch(async (error) => {
      await fs.unlink(temp).catch(() => undefined)
      throw error
    })
  }

  return `${ASSET_SCHEME}://asset/${name}`
}

/**
 * The orphan sweep, debounced.
 *
 * Every note write is a chance for an image or a drawing to have lost its last
 * reference - deleting a section takes its images with it - but a sweep per
 * keystroke would be absurd. One run a few seconds after the writing stops
 * catches the same files.
 */
let sweepTimer: NodeJS.Timeout | null = null

function scheduleSweep(): void {
  if (sweepTimer !== null) {
    clearTimeout(sweepTimer)
  }
  sweepTimer = setTimeout(() => {
    sweepTimer = null
    void store()
      .sweepOrphans()
      .then(({ assets, drawings }) => {
        if (assets > 0 || drawings > 0) {
          console.log(`Nib swept ${assets} orphaned asset(s) and ${drawings} drawing(s)`)
        }
      })
      .catch((error) => {
        console.error('Failed to sweep orphaned files', error)
      })
  }, 5000)
}

/*
 * Recordings live with the app, not with the notes.
 *
 * The notebook is in a synced folder, and a 45-minute meeting is about 86MB -
 * so writing them there means uploading a temporary file the whole time it is
 * being written, on every machine, for something that is deleted as soon as it
 * has been transcribed. They are scratch, they are local, and they belong in
 * userData.
 */
const recordingsDir = (): string => join(app.getPath('userData'), 'recordings')


function registerIpc(): void {
  // The update strip: asked for on load, in case the download beat the window.
  ipcMain.handle('update:pending', () => pendingUpdate())
  ipcMain.handle('update:install', () => installUpdateNow())

  ipcMain.handle('app:info', () => ({
    version: app.getVersion(),
    dataDir: store().directory
  }))

  ipcMain.handle('index:load', () => store().loadIndex())
  ipcMain.handle('index:save', async (_event, index: NibIndex) => {
    await store().saveIndex(index)
    // The writer already has this state; every OTHER window needs telling.
    broadcastIndexChanged()
    scheduleSweep()
  })

  ipcMain.handle('note:read', (_event, id: string) => store().readNote(id))
  /* Several at once, for the search. See `readNotes`. */
  ipcMain.handle('note:read-many', (_event, ids: string[]) =>
    store().readNotes(Array.isArray(ids) ? ids : [])
  )
  ipcMain.handle('note:write', async (_event, doc: NoteDoc) => {
    const edited = Date.now()
    await store().writeNote({ ...doc, edited })
    scheduleSweep()
    return edited
  })
  ipcMain.handle('note:delete', async (_event, id: string) => {
    await store().deleteNote(id)
    scheduleSweep()
  })

  ipcMain.handle('drawing:read', (_event, id: string) => store().readDrawing(id))
  ipcMain.handle('drawing:write', (_event, doc: DrawingDoc) => store().writeDrawing(doc))
  ipcMain.handle('drawing:delete', (_event, id: string) => store().deleteDrawing(id))

  ipcMain.handle('asset:write', (_event, dataUrl: string) => writeAsset(dataUrl))

  /*
   * Recording a meeting.
   *
   * The samples arrive here as they are captured rather than in one piece at the
   * end - see recordings.ts. `recording:chunk` is `on`, not `handle`: it fires
   * every few hundred milliseconds for the length of a meeting, and a round trip
   * for each one buys nothing when there is no answer to wait for.
   */
  ipcMain.handle('recording:start', async (_event, noteId: string, channels: number, withLead?: boolean) => {
    const path = await startRecording(recordingsDir(), noteId, channels, withLead === true)
    // The taskbar's red dot - for every recording, however it was started.
    showRecordingIndicator(true)
    // Ctrl+Alt+B drops a bookmark in a recording too, listening or not.
    updateReplayKeys()
    return path
  })
  ipcMain.on('recording:chunk', (_event, chunk: Uint8Array) => appendSamples(chunk))
  ipcMain.on('recording:lead', (_event, chunk: Uint8Array) => appendLead(chunk))
  ipcMain.handle('recording:stop', async () => {
    try {
      return await stopRecording()
    } finally {
      showRecordingIndicator(false)
      updateReplayKeys()
    }
  })
  ipcMain.handle('recording:delete', (_event, path: string) => deleteRecording(path))
  ipcMain.handle('recording:exists', (_event, path: string) => existsSync(path))
  /* Renaming the file IS the move - the filename is the only record of which
     note a recording belongs to. See `moveRecording`. */
  ipcMain.handle('recording:move', (_event, path: string, toNoteId: string) =>
    moveRecording(recordingsDir(), path, toNoteId)
  )
  /* Which notes are holding audio, answered by listing one directory - the
     filename carries the note id, so nothing has to be opened. */
  ipcMain.handle('recording:audio', () => audioByNote(recordingsDir()))

  /*
   * Where the call ended, and shortening the file to it.
   *
   * Two calls rather than one because they are two decisions: the app may look,
   * and only the person may cut. See `findCallEnd` for why the file can answer
   * the first at all.
   */
  ipcMain.handle('recording:callEnd', (_event, path: string) => findCallEnd(path))
  ipcMain.handle('recording:trim', (_event, path: string, seconds: number) =>
    trimRecording(path, seconds)
  )

  /*
   * The summary: the one step that leaves the machine.
   *
   * Through keel, which borrows Claude Code's own sign-in - so there is no second
   * credential to store and the spend is the one the user already has.
   */
  /*
   * The glossary is read here rather than in the renderer, because it is a file
   * beside the notebook and this is the side that knows where that is.
   *
   * Read per call, so editing `glossary.txt` takes effect on the next press
   * instead of on the next restart.
   *
   * The screenshots are read here for the same reason, and only through the
   * asset resolver: the renderer names them by `nib-asset:` URL, and nothing
   * else it could send is turned into a file read.
   */
  ipcMain.handle('summary:run', (_event, request: SummaryRequest) =>
    summarise({
      ...request,
      glossary: readGlossary(resolveDataDir()),
      images: loadScreenshots(request.screenshots ?? [], (src) =>
        src.startsWith(`${ASSET_SCHEME}:`) ? resolveAssetPath(src) : null
      )
    })
  )

  /*
   * Turning a recording into text.
   *
   * The work happens in a child process that keel spawns, so a crash in the
   * transcriber cannot take the window with it, and a long meeting does not block
   * anything here. Progress is pushed to the renderer as whisper reports its
   * position - a 45-minute meeting is a few minutes of waiting, and a spinner
   * that cannot say how far along it is turns that into an unknown.
   */
  /*
   * Where THIS app would keep the engine, on top of what keel knows.
   *
   * keel cannot work these out - it has no idea which app is asking - so the two
   * places that belong to Nib are passed in: beside the notebook, for someone who
   * keeps everything in one synced folder, and in the app's own userData, which is
   * where an installed copy would put something it downloaded.
   */
  const whisperRoots = (): string[] => [
    join(resolveDataDir(), 'whisper'),
    join(app.getPath('userData'), 'whisper')
  ]

  /*
   * A two-channel call, labelled by voice - see shared/call-voices.ts.
   *
   * After the words, like the one-microphone voices, and with every failure
   * answered by keeping what whisper already labelled: the separation models may
   * be missing, the file may be one channel (recorded before the recorder kept
   * two), or no voice may be clearly the owner's. In each case the transcript is
   * the channel-labelled one it always was, and the console and the level log say
   * why.
   */
  type Transcribed = Awaited<ReturnType<typeof transcribe>>
  const labelByVoice = async (
    sender: Electron.WebContents,
    path: string,
    seconds: number,
    result: Transcribed
  ): Promise<Transcribed & { voices?: { count: number; took: number }; call?: { why: string } }> => {
    if (!result.segments.some((segment) => segment.speaker !== undefined)) {
      return result
    }
    /*
     * Every way a two-channel call can end without relabelling says why: on the
     * console, in the level log, and on the recording's block - the one a person
     * sees. 0.24.22 fell back on the first real call it met and only the log
     * knew. A one-channel file is not a call and gets no reason; whisper labels
     * no sides in it, which is how it is recognised above.
     */
    let levels: Awaited<ReturnType<typeof readCallLevels>>
    try {
      levels = await readCallLevels(path)
    } catch (error) {
      const why = `the recording could not be read for its levels: ${error instanceof Error ? error.message : String(error)}`
      console.log(`[nib] call kept channel labels: ${why}`)
      return { ...result, call: { why } }
    }
    if (levels === null) {
      return result
    }
    const measured = levels
    const keep = async (why: string): Promise<Transcribed & { call: { why: string } }> => {
      console.log(`[nib] call kept channel labels: ${why}`)
      await logLabelling(path, measured, { voices: 0, mine: [], theirs: [], coherent: false, far: 0, why, leads: [] })
      return { ...result, call: { why } }
    }
    const voicesReady = voicesStatus(whisperRoots())
    if (!voicesReady.ready) {
      return keep(`the voice models are not ready: ${voicesReady.why ?? 'no reason given'}`)
    }
    if (!sender.isDestroyed()) {
      sender.send('transcribe:voices')
    }
    cornerWorking(path, 'Transcribed · separating voices…')
    // Its own folder, emptied first: anything in it is a mix a run that died
    // part-way left behind. See mixFolder.
    const folder = mixFolder(path)
    await fs.rm(folder, { recursive: true, force: true }).catch(() => undefined)
    const mix = join(folder, `mix-${Date.now()}.wav`)
    try {
      const started = Date.now()
      await writeLevelledMix(path, levels, mix)
      const found = await diarizeFile(mix, seconds, whisperRoots())
      const took = Math.round((Date.now() - started) / 1000)
      if (!found.ok) {
        return keep(found.why)
      }
      const placed = labelSegments(result.segments, found.turns)
      const call = labelCall(placed.segments, levels)
      console.log(`[nib] call in ${took}s: ${describeVerdict(call.verdict)}`)
      await logLabelling(path, levels, call.verdict)
      if (call.segments === null) {
        return { ...result, call: { why: call.verdict.why ?? 'no reason given' } }
      }
      return {
        ...result,
        segments: call.segments,
        ...(call.far >= 2 ? { voices: { count: call.far, took } } : {})
      }
    } catch (error) {
      console.error('[nib] call labelling failed', error)
      return keep(`the voice labelling failed: ${error instanceof Error ? error.message : String(error)}`)
    } finally {
      await fs.rm(mix, { force: true }).catch(() => undefined)
    }
  }

  ipcMain.handle('transcribe:status', (_event, language: 'sv' | 'en') =>
    whisperStatus(language, { roots: whisperRoots() })
  )
  ipcMain.handle('voices:status', () => voicesStatus(whisperRoots()))
  ipcMain.handle(
    'transcribe:run',
    async (
      event,
      {
        path,
        language,
        seconds,
        voices
      }: { path: string; language: 'sv' | 'en'; seconds: number; voices?: boolean }
    ) => {
      // The corner box says what is being done with audio already taken - see corner.ts.
      cornerWorking(path, 'Transcribing…')
      let finished = false
      try {
        const done = await transcribeAndLabel(event, path, language, seconds, voices)
        finished = true
        return done
      } finally {
        cornerWorking(path, null, finished ? 'Transcript ready' : undefined)
      }
    }
  )

  async function transcribeAndLabel(
    event: Electron.IpcMainInvokeEvent,
    path: string,
    language: 'sv' | 'en',
    seconds: number,
    voices: boolean | undefined
  ) {
    const result = await transcribe({
      file: path,
      language,
      seconds,
      roots: whisperRoots(),
      onProgress: (fraction) => {
        if (!event.sender.isDestroyed()) {
          event.sender.send('transcribe:progress', fraction)
        }
        cornerWorking(path, `Transcribing… ${Math.round(fraction * 100)}%`)
      }
    })
    if (voices !== true) {
      return await labelByVoice(event.sender, path, seconds, result)
    }

    /*
     * Who spoke, for a recording with one microphone - after the words, never
     * instead of them.
     *
     * The transcript is already complete here, so nothing below can cost it:
     * `diarizeFile` answers every failure with a reason rather than throwing,
     * and the words come back either way - labelled, or unlabelled with the
     * reason beside them. One voice is reported as one voice rather than as
     * "Speaker 1" on every line, which would say something was told apart when
     * nothing was.
     */
    if (!event.sender.isDestroyed()) {
      event.sender.send('transcribe:voices')
    }
    cornerWorking(path, 'Transcribed · separating voices…')
    const started = Date.now()
    const found = await diarizeFile(path, seconds, whisperRoots())
    const took = Math.round((Date.now() - started) / 1000)
    if (!found.ok) {
      console.log(`[nib] voices not separated after ${took}s: ${found.why}`)
      return { ...result, voices: { count: 0, why: found.why, took } }
    }
    const labelled = labelSegments(result.segments, found.turns)
    console.log(`[nib] ${labelled.voices} voice(s) in ${seconds}s of audio, separated in ${took}s`)
    if (labelled.voices < 2) {
      return {
        ...result,
        voices: {
          count: labelled.voices,
          why: labelled.voices === 0 ? 'no voice was found in it' : 'only one voice was heard',
          took
        }
      }
    }
    return { ...result, segments: labelled.segments, voices: { count: labelled.voices, took } }
  }

  /*
   * Bringing in a recording made somewhere else - a phone on the meeting table.
   *
   * Two calls with the renderer in between, because the renderer is the side
   * that can decode AAC: Chromium carries the decoder, so an `.m4a` straight from
   * the phone needs no converter installed anywhere. Main reads the file and
   * later writes the 16 kHz result; nothing about the audio leaves the machine.
   *
   * `NIB_E2E_IMPORT` answers the picker without showing it, for the end-to-end
   * run, which can drive the page but not a native dialog.
   */
  ipcMain.handle('import:pick', async (event, defaultPath?: string) => {
    let file = process.env.NIB_E2E_IMPORT ?? ''
    if (file.length === 0) {
      const window = BrowserWindow.fromWebContents(event.sender)
      const options = {
        title: 'Import a recording',
        defaultPath: typeof defaultPath === 'string' && defaultPath.length > 0 ? defaultPath : undefined,
        properties: ['openFile' as const],
        filters: [
          { name: 'Audio', extensions: ['m4a', 'aac', 'mp3', 'wav', 'ogg', 'opus', 'flac', 'webm', 'mp4', '3gp', 'amr'] },
          { name: 'All files', extensions: ['*'] }
        ]
      }
      const picked = window === null ? await dialog.showOpenDialog(options) : await dialog.showOpenDialog(window, options)
      if (picked.canceled || picked.filePaths.length === 0) {
        return null
      }
      file = picked.filePaths[0]
    }
    const stats = await fs.stat(file)
    // Far beyond any meeting: a 3-hour m4a is about 200 MB. Past this the
    // decode would hold gigabytes, and the honest answer is no.
    if (stats.size > 1024 * 1024 * 1024) {
      throw new Error('That file is over a gigabyte, which is longer than a meeting')
    }
    return {
      name: basename(file),
      extension: extname(file).slice(1).toLowerCase(),
      folder: dirname(file),
      bytes: new Uint8Array(await fs.readFile(file))
    }
  })
  ipcMain.handle('import:write', (_event, noteId: string, samples: Uint8Array) =>
    writeImportedRecording(recordingsDir(), noteId, samples)
  )

  ipcMain.handle('sticky:open', (_event, noteId: string) => {
    openStickyWindow(noteId)
  })
  ipcMain.handle('sticky:close', (_event, noteId: string) => {
    closeStickyWindow(noteId)
  })

  /*
   * The clipboard, through the main process.
   *
   * Not `navigator.clipboard` in the renderer: that needs a secure context and a
   * permission the app would have to grant itself, and it fails by resolving
   * quietly rather than by throwing. Electron's own clipboard has neither
   * problem and is two lines.
   */
  ipcMain.handle('clipboard:write', (_event, text: unknown) => {
    clipboard.writeText(String(text ?? ''))
  })

  // Window controls, because the window is frameless and the header row owns them.
  ipcMain.handle('window:minimize', (event) => {
    BrowserWindow.fromWebContents(event.sender)?.minimize()
  })
  ipcMain.handle('window:toggle-maximize', (event) => {
    const window = BrowserWindow.fromWebContents(event.sender)
    if (window === null) {
      return
    }
    if (window.isMaximized()) {
      window.unmaximize()
    } else {
      window.maximize()
    }
  })
  // A sticky window opens always-on-top; this is how it is turned off again.
  ipcMain.handle('window:toggle-always-on-top', (event) => {
    const window = BrowserWindow.fromWebContents(event.sender)
    if (window === null) {
      return false
    }
    const next = !window.isAlwaysOnTop()
    window.setAlwaysOnTop(next)
    return next
  })
  ipcMain.handle('window:close', (event) => {
    BrowserWindow.fromWebContents(event.sender)?.close()
  })
}

/*
 * Chromium's own occlusion tracking off.
 *
 * On Windows it decides a window is covered - and stops painting its page -
 * from the windows around it. With the corner box (corner.ts) on screen, the
 * main window restored from the taskbar or from the quick prompt's Open note
 * stayed "hidden" to its page: no frames, a window that looked frozen. Found by
 * test/e2e/quick-record.steps.mjs the day the box was added; this switch is the
 * one change that cleared it. What it costs is that a Nib window behind another
 * one keeps painting, which for a note-taking app is nothing.
 */
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion')

void app.whenReady().then(() => {
  electronApp.setAppUserModelId('io.github.aidind.nib')

  migrateLegacyData()
  storage = new NoteStorage(resolveDataDir())

  protocol.handle(ASSET_SCHEME, async (request) => {
    const filePath = resolveAssetPath(request.url)
    if (filePath === null) {
      return new Response('Not found', { status: 404 })
    }
    return net.fetch(pathToFileURL(filePath).toString())
  })

  registerIpc()

  // An external write - Dropbox syncing the folder down from another machine, or
  // a tool editing the index - reaches the renderer the same way our own does.
  store().watchIndex(broadcastIndexChanged)

  /*
   * A notebook written before links were recorded gets them filled in once.
   *
   * After the watcher is set up, so the renderer hears about the rewritten index
   * through the same path as any other external change and reloads on its own -
   * no separate "the migration finished" message to wire up. Failures are logged
   * and dropped: without it backlinks are empty until notes are edited, which is
   * a smaller problem than refusing to start.
   */
  void store()
    .backfillLinks()
    .then((changed) => {
      if (changed) {
        console.log('[nib] filled in note links for a version 1 notebook')
      }
    })
    .catch((error) => console.error('[nib] link backfill failed', error))

  /*
   * Recordings whose note is gone, cleared at startup.
   *
   * This matters more than it used to. Audio is kept until it is discarded on
   * purpose now, so the ordinary case - a transcribed recording on a note still
   * in the notebook - is a file that stays for as long as its note does. What
   * this finds is the one case where nobody can ever discard it: the note was
   * thrown away with the audio still attached, so the block that offered the
   * control went with it. That leaves a file nothing can point at, and 1.9MB a
   * minute is quiet until it is not.
   *
   * At startup rather than at the moment of deletion, which means the file
   * outlives the note until the next launch. That is deliberate: a note deleted
   * by mistake is the case where the audio is worth most, and a sweep that ran
   * on the click would take it before the mistake was noticed.
   */
  void store()
    .loadIndex()
    .then((index) =>
      sweepRecordings(
        recordingsDir(),
        new Set(index.categories.flatMap((category) => category.notes.map((note) => note.id)))
      )
    )
    .then(({ removed, bytes }) => {
      if (removed > 0) {
        console.log(`[nib] removed ${removed} orphaned recording(s), ${Math.round(bytes / 1024 / 1024)}MB`)
      }
    })
    .catch((error) => console.error('[nib] recording sweep failed', error))

  // A call mix left by a run that died part-way is both sides of a call in a
  // file nothing points at; gone at every start. See call-levels.ts.
  void fs.rm(join(app.getPath('userData'), 'call-mix'), { recursive: true, force: true }).catch(() => undefined)

  // A sweep at startup catches anything orphaned by a crash, or by a note
  // deleted on another machine and synced down while this one was closed.
  scheduleSweep()

  app.on('browser-window-created', (_event, window) => {
    optimizer.watchWindowShortcuts(window)
    /*
     * The quick-record prompt is a window too, kept hidden between presses, and
     * a hidden window left as the last one keeps the app running with nothing
     * on screen and no tray to quit from. So whenever a window closes and only
     * the prompt is left, the prompt goes too and the app can quit as before.
     */
    window.on('closed', () => {
      // The corner box likewise: it is never the last thing worth keeping open.
      const prompt = existingQuickWindow()
      const corner = existingCornerWindow()
      const rest = BrowserWindow.getAllWindows().filter(
        (other) => other !== window && !other.isDestroyed()
      )
      if (rest.length > 0 && rest.every((other) => other === prompt || other === corner)) {
        closeQuickWindow()
        corner?.destroy()
      }
    })
  })
  onMainWindowCreated((window) => {
    stopBeforeClosing(window)
    // The listening buffer lives in the main window's page; when that page goes,
    // so does the buffer, and the keys and the ring must not say otherwise.
    window.webContents.on('destroyed', () => {
      if (mainWindows().every((other) => other === window || other.isDestroyed())) {
        forgetListening()
      }
    })
  })

  // A sticky window closing is the note being unpinned - unless the whole app is
  // going down, in which case the pins are exactly what should survive.
  onStickyClosed((noteId) => {
    if (quitting) {
      return
    }
    for (const window of mainWindows()) {
      if (!window.isDestroyed()) {
        window.webContents.send('sticky:closed', noteId)
      }
    }
  })

  // Ctrl+Alt+, - a recording from anywhere. See quick.ts. Before the window,
  // so its question about the key is answered.
  registerReplay(recordingsDir)
  registerCorner()
  registerQuickRecord(async (noteId) => {
    const index = await store().loadIndex()
    for (const category of index.categories) {
      const found = category.notes.find((note) => note.id === noteId)
      if (found !== undefined) {
        return found.title.length > 0 ? found.title : 'Untitled'
      }
    }
    return 'a note'
  })

  createMainWindow()
  startUpdateChecks()


  // Pinning a note is what produces its sticky window, and a pin outlives a
  // restart - so the windows have to come back with it, or a pinned note would
  // quietly stop being sticky until it was toggled again.
  void store()
    .loadIndex()
    .then((index) => {
      for (const category of index.categories) {
        for (const note of category.notes) {
          // Archiving unpins, so the two should never disagree - but the index
          // is a synced file, and a note archived on one machine can arrive here
          // still carrying a pin from before. Archived wins: putting an archived
          // note back on screen at every start is the one way this feature
          // becomes an annoyance.
          if (note.pinned && !note.archived) {
            openStickyWindow(note.id)
          }
        }
      }
    })
    .catch((error) => {
      console.error('Failed to reopen sticky windows', error)
    })

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createMainWindow()
    }
  })
})

app.on('before-quit', (event) => {
  quitting = true

  /*
   * Close the WAV before the process goes.
   *
   * Its header carries two lengths that are only known when recording stops, and
   * a file left with zeroes in them plays as empty and transcribes as silence.
   * Quitting mid-meeting is exactly when someone would most want the recording,
   * so the quit waits for the patch - once, and only while a recording is open.
   */
  if (isRecording() || isSavingBuffer()) {
    event.preventDefault()
    void Promise.all([stopRecording(), closeAllSavedBuffers()]).finally(() => app.quit())
  }
})

app.on('will-quit', () => {
  unregisterQuickRecord()
  unregisterReplay()
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})
