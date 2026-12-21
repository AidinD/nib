import { contextBridge, ipcRenderer } from 'electron'
import type { DrawingDoc, NibIndex, NoteDoc } from '../shared/types'
import type { QuickResult, QuickStart, QuickState } from '../shared/quick-record'
import type { ReplayKeys, ReplayReport } from '../shared/replay'
import type { CornerAction, CornerState } from '../shared/corner'

/**
 * The whole surface the renderer gets. Everything that touches disk happens in
 * the main process; this is the only way across, and it is a fixed list of
 * calls rather than a general "invoke anything" hole.
 */
const api = {
  info: (): Promise<{ version: string; dataDir: string }> => ipcRenderer.invoke('app:info'),

  loadIndex: (): Promise<NibIndex> => ipcRenderer.invoke('index:load'),
  saveIndex: (index: NibIndex): Promise<void> => ipcRenderer.invoke('index:save', index),

  readNote: (id: string): Promise<NoteDoc | null> => ipcRenderer.invoke('note:read', id),
  /** Several notes in one call. What the full-text search reads the bodies with. */
  readNotes: (ids: string[]): Promise<NoteDoc[]> => ipcRenderer.invoke('note:read-many', ids),
  /** Returns the `edited` timestamp the main process stamped on the file. */
  writeNote: (doc: NoteDoc): Promise<number> => ipcRenderer.invoke('note:write', doc),
  deleteNote: (id: string): Promise<void> => ipcRenderer.invoke('note:delete', id),
  /** Write a deleted note back from the main process's hold - false once it has let it go. */
  restoreNote: (id: string): Promise<boolean> => ipcRenderer.invoke('note:restore', id),
  /** The note's Undo has expired: the main process may let its text go. */
  forgetNote: (id: string): Promise<void> => ipcRenderer.invoke('note:forget', id),

  readDrawing: (id: string): Promise<DrawingDoc | null> => ipcRenderer.invoke('drawing:read', id),
  writeDrawing: (doc: DrawingDoc): Promise<void> => ipcRenderer.invoke('drawing:write', doc),
  deleteDrawing: (id: string): Promise<void> => ipcRenderer.invoke('drawing:delete', id),

  /** Store a pasted image and get back the URL to reference it by. */
  writeAsset: (dataUrl: string): Promise<string> => ipcRenderer.invoke('asset:write', dataUrl),

  openSticky: (noteId: string): Promise<void> => ipcRenderer.invoke('sticky:open', noteId),
  closeSticky: (noteId: string): Promise<void> => ipcRenderer.invoke('sticky:close', noteId),

  /** Put text on the system clipboard - see the handler for why not the renderer. */
  copyText: (text: string): Promise<void> => ipcRenderer.invoke('clipboard:write', text),

  minimizeWindow: (): Promise<void> => ipcRenderer.invoke('window:minimize'),
  toggleMaximizeWindow: (): Promise<void> => ipcRenderer.invoke('window:toggle-maximize'),
  closeWindow: (): Promise<void> => ipcRenderer.invoke('window:close'),
  /** Returns the new always-on-top state. */
  toggleAlwaysOnTop: (): Promise<boolean> => ipcRenderer.invoke('window:toggle-always-on-top'),

  /**
   * Fires when a sticky window is closed, so its note can stop being pinned.
   * Returns its own unsubscribe.
   */
  onStickyClosed: (handler: (noteId: string) => void): (() => void) => {
    const listener = (_event: unknown, noteId: string): void => handler(noteId)
    ipcRenderer.on('sticky:closed', listener)
    return () => {
      ipcRenderer.removeListener('sticky:closed', listener)
    }
  },

  /**
   * Fires when the data on disk changed - another window of ours, or an external
   * writer such as Dropbox syncing the folder down. Returns its own unsubscribe.
   */
  /*
   * Recording a meeting to disk.
   *
   * `sendChunk` is fire-and-forget: it runs every few hundred milliseconds for
   * the length of a meeting, and waiting for an answer that carries no
   * information would put an IPC round trip in the capture path.
   */
  startRecording: (noteId: string, channels: number, withLead = false): Promise<string> =>
    ipcRenderer.invoke('recording:start', noteId, channels, withLead),
  sendChunk: (chunk: Uint8Array): void => ipcRenderer.send('recording:chunk', chunk),
  // The listening buffer's minutes a recording begins with - see recorder.ts.
  sendLead: (chunk: Uint8Array): void => ipcRenderer.send('recording:lead', chunk),
  stopRecording: (): Promise<{ path: string; seconds: number; bytes: number } | null> =>
    ipcRenderer.invoke('recording:stop'),
  deleteRecording: (path: string): Promise<void> =>
    ipcRenderer.invoke('recording:delete', path),
  // Whether the audio a block points at is still on disk. The audio is kept
  // until it is discarded on purpose, but a block restored from a saved note can
  // still outlive its file - discarded, swept away with a deleted note, or made
  // back when transcribing deleted it - and clicking it would fail in whisper.
  recordingExists: (path: string): Promise<boolean> =>
    ipcRenderer.invoke('recording:exists', path),

  /*
   * Where the recording stopped being the meeting it is filed as, when the file
   * says so at all - a stretch with nothing on any channel, which a live capture
   * does not produce. Null is the ordinary answer.
   */
  recordingCallEnd: (
    path: string
  ): Promise<{ endsAt: number; silence: number; tail: number; seconds: number } | null> =>
    ipcRenderer.invoke('recording:callEnd', path),
  // Shorten a recording to its first `seconds`. There is no undo, so the caller
  // asks first.
  trimRecording: (path: string, seconds: number): Promise<{ seconds: number; bytes: number }> =>
    ipcRenderer.invoke('recording:trim', path, seconds),

  /**
   * Summarise a meeting. The only call in this app that leaves the machine, and
   * the only one that spends anything.
   */
  /**
   * Give a recording's audio to another note.
   *
   * Renaming the file is the move: its name is the only record of which note
   * owns it, and the startup sweep deletes by that name. Null when there was no
   * file to move, which is an ordinary state for a block whose audio was
   * discarded.
   */
  moveRecording: (path: string, toNoteId: string): Promise<string | null> =>
    ipcRenderer.invoke('recording:move', path, toNoteId),

  /**
   * Which notes are holding audio, and how much.
   *
   * Read off the recordings folder alone - a filename carries the id of the note
   * that owns it - so this costs one directory listing however large the
   * notebook is. A note id nothing recognises is an orphan the next startup
   * sweep will remove, and real bytes until then.
   */
  audioByNote: (): Promise<{ noteId: string; bytes: number; paths: string[] }[]> =>
    ipcRenderer.invoke('recording:audio'),

  summarise: (request: {
    kind?: 'meeting' | 'note'
    /** What kind of conversation it was, which decides which sections exist. */
    conversation?: 'one-to-one' | 'manager' | 'check-in' | 'meeting' | 'status'
    transcript: string
    /** The `src` of each screenshot the transcript numbers, in that order. */
    screenshots?: string[]
    notes: string
    previous?: string
    /** The names the transcript labels its turns with, when it has any. */
    speakers?: { mine: string; theirs: string }
    /** The names of the voices a one-microphone recording was split into. */
    voices?: string[]
    /** The note's own questions, one per prompt line, when it came from a template. */
    prompts?: { id: string; heading: string; question: string; existing: string }[]
    language: 'sv' | 'en'
    model: string
  }): Promise<{
    ok: boolean
    reason?: string
    /** Claude Code is signed out - the banner offers `signInToClaude`. */
    signedOut?: boolean
    model?: string
    costUsd?: number | null
    value?: {
      summary: string
      decisions: string[]
      actions: { text: string; implied: boolean }[]
      questions: string[]
      people: string[]
      lastTime?: string
      nextTime?: string[]
      answers?: { id: string; answer: string }[]
      /** The glossary corrections applied on the way into this summary. */
      corrections?: { heard: string; meant: string }[]
      /** The other person's part, each point quoting them. */
      theirs?: { verdict: 'good' | 'less good'; point: string; quote: string }[]
    }
  }> => ipcRenderer.invoke('summary:run', request),

  /**
   * Open Claude Code's own sign-in window and resolve when it is signed in, or
   * with the reason it is not. Nib never sees the credentials.
   */
  signInToClaude: (): Promise<{ ok: boolean; reason?: string }> => ipcRenderer.invoke('claude:sign-in'),

  /** Whether transcription can run for a language, and if not, why not. */
  transcribeStatus: (
    language: 'sv' | 'en'
  ): Promise<{ ready: boolean; why?: string; root: string }> =>
    ipcRenderer.invoke('transcribe:status', language),

  transcribe: (args: {
    path: string
    language: 'sv' | 'en'
    seconds: number
    /** Separate the voices too - for a recording with one microphone. */
    voices?: boolean
  }): Promise<{
    // `speaker` is there only when the recording had two channels to tell apart:
    // '0' is the microphone, '1' the machine's output, '?' whisper's own doubt.
    // `voice` is there only when `voices` was asked for and two or more were
    // told apart: 1, 2, 3 in the order they first spoke.
    segments: { start: string; end: string; text: string; speaker?: string; voice?: number }[]
    text: string
    /** Present when `voices` was asked for. `why` says why the lines are unlabelled. */
    voices?: { count: number; why?: string; took: number }
    /** For a two-channel call whose voices were not used: why the lines are labelled by channel. */
    call?: { why: string }
  }> => ipcRenderer.invoke('transcribe:run', args),

  /** Whether the voice models are installed, and if not, which file is missing where. */
  voicesStatus: (): Promise<{ ready: boolean; why?: string }> =>
    ipcRenderer.invoke('voices:status'),

  /*
   * The words, ahead of their labels: fired once, when whisper is done and the
   * voices are still being separated. `left` is the estimate, in seconds, of
   * how long the labels will take. See src/main/transcription.ts.
   */
  onTranscribeWords: (
    handler: (words: {
      path: string
      segments: { start: string; end: string; text: string; speaker?: string }[]
      left: number
    }) => void
  ): (() => void) => {
    const listener = (
      _event: unknown,
      words: { path: string; segments: { start: string; end: string; text: string; speaker?: string }[]; left: number }
    ): void => handler(words)
    ipcRenderer.on('transcribe:words', listener)
    return () => {
      ipcRenderer.removeListener('transcribe:words', listener)
    }
  },

  /*
   * Importing a recording made elsewhere. The renderer decodes between the two
   * calls, because it is the side that has an AAC decoder - see main.
   */
  importPick: (
    defaultPath?: string
  ): Promise<{ name: string; extension: string; folder: string; bytes: Uint8Array } | null> =>
    ipcRenderer.invoke('import:pick', defaultPath),
  importWrite: (
    noteId: string,
    samples: Uint8Array
  ): Promise<{ path: string; seconds: number; bytes: number }> =>
    ipcRenderer.invoke('import:write', noteId, samples),

  /** How far along it is, pushed as whisper works through the file. */
  onTranscribeProgress: (handler: (fraction: number) => void): (() => void) => {
    const listener = (_event: unknown, fraction: number): void => handler(fraction)
    ipcRenderer.on('transcribe:progress', listener)
    return () => {
      ipcRenderer.removeListener('transcribe:progress', listener)
    }
  },

  /** The version downloaded and waiting for a restart, or null. */
  pendingUpdate: (): Promise<string | null> => ipcRenderer.invoke('update:pending'),

  installUpdate: (): Promise<void> => ipcRenderer.invoke('update:install'),

  onUpdateReady: (handler: (version: string) => void): (() => void) => {
    const listener = (_event: unknown, version: string): void => handler(version)
    ipcRenderer.on('update:ready', listener)
    return () => {
      ipcRenderer.removeListener('update:ready', listener)
    }
  },

  onIndexChanged: (handler: () => void): (() => void) => {
    const listener = (): void => handler()
    ipcRenderer.on('index:changed', listener)
    return () => {
      ipcRenderer.removeListener('index:changed', listener)
    }
  },

  /*
   * Quick record - the Ctrl+Alt+, prompt. See src/main/quick.ts. The prompt
   * window uses these; the main window only asks whether the key is ours.
   */
  quick: {
    state: (): Promise<QuickState> => ipcRenderer.invoke('quick:state'),
    registered: (): Promise<boolean> => ipcRenderer.invoke('quick:registered'),
    start: (request: QuickStart): Promise<QuickResult> => ipcRenderer.invoke('quick:start', request),
    stop: (): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke('quick:stop'),
    open: (): Promise<void> => ipcRenderer.invoke('quick:open'),
    close: (): void => ipcRenderer.send('quick:close'),
    onReset: (handler: (state: QuickState) => void): (() => void) => {
      const listener = (_event: unknown, state: QuickState): void => handler(state)
      ipcRenderer.on('quick:reset', listener)
      return () => {
        ipcRenderer.removeListener('quick:reset', listener)
      }
    },
    /** Save the listening buffer - the prompt's button while it listens. */
    save: (): Promise<{ ok: boolean; error?: string }> => ipcRenderer.invoke('quick:save'),
    /** What the key would do, for the e2e scripts - only answers under NIB_E2E. */
    e2ePress: (): Promise<void> => ipcRenderer.invoke('e2e:quick-hotkey')
  },

  /*
   * Listening - the buffer of the last minutes. See renderer/src/lib/replay.ts
   * and src/main/replay.ts. The buffer lives in the main window's page; these
   * tell the main process what it is doing, and write a saved buffer to disk as
   * an ordinary recording file.
   */
  replay: {
    report: (report: ReplayReport): void => ipcRenderer.send('replay:report', report),
    /** A save of the buffer started, moved on (0..1), or ended - for the corner box. */
    saving: (saving: boolean, fraction?: number): void => ipcRenderer.send('replay:saving', saving, fraction),
    /** A bookmark was taken, so the corner box can say so. */
    bookmarked: (mark: { count: number; recording: boolean }): void => ipcRenderer.send('replay:bookmarked', mark),
    keys: (): Promise<ReplayKeys> => ipcRenderer.invoke('replay:keys'),
    onKeys: (handler: (keys: ReplayKeys) => void): (() => void) => {
      const listener = (_event: unknown, keys: ReplayKeys): void => handler(keys)
      ipcRenderer.on('replay:keys', listener)
      return () => {
        ipcRenderer.removeListener('replay:keys', listener)
      }
    },
    open: (noteId: string): Promise<string> => ipcRenderer.invoke('replay:open', noteId),
    chunk: (path: string, chunk: Uint8Array): void => ipcRenderer.send('replay:chunk', path, chunk),
    close: (path: string): Promise<{ path: string; seconds: number; bytes: number } | null> =>
      ipcRenderer.invoke('replay:close', path),
    /** A key press, for the e2e scripts - only answers under NIB_E2E. */
    e2ePress: (which: 'save' | 'bookmark'): Promise<void> => ipcRenderer.invoke('e2e:replay-hotkey', which)
  },
  /** The corner box - see src/main/corner.ts. */
  corner: {
    get: (): Promise<CornerState> => ipcRenderer.invoke('corner:get'),
    onState: (handler: (state: CornerState) => void): (() => void) => {
      const listener = (_event: unknown, state: CornerState): void => handler(state)
      ipcRenderer.on('corner:state', listener)
      return () => {
        ipcRenderer.removeListener('corner:state', listener)
      }
    },
    action: (action: CornerAction): void => ipcRenderer.send('corner:action', action),
    /** From the main window: bring a dismissed box back. */
    show: (): void => ipcRenderer.send('corner:show'),
    hidden: (): Promise<boolean> => ipcRenderer.invoke('corner:hidden'),
    /** Whether the box is on screen, for the e2e scripts - only answers under NIB_E2E. */
    e2eVisible: (): Promise<boolean> => ipcRenderer.invoke('e2e:corner-visible'),
    onHidden: (handler: (hidden: boolean) => void): (() => void) => {
      const listener = (_event: unknown, hidden: boolean): void => handler(hidden)
      ipcRenderer.on('corner:hidden', listener)
      return () => {
        ipcRenderer.removeListener('corner:hidden', listener)
      }
    }
  }
}

export type NibApi = typeof api

contextBridge.exposeInMainWorld('nib', api)
