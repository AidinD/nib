import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { NibIndex, NoteMeta } from '@shared/types'
import { CanvasEditor } from './CanvasEditor'
import { ConfirmModal } from './ConfirmModal'
import { ImageViewer } from './ImageViewer'
import { collectImages } from '../lib/lightbox'
import { applyBlockShortcut, applyDividerShortcut, applyInlineShortcut, insertDivider } from '../lib/markdown'
import { DatePicker, formatDate, shiftDate } from './DatePicker'
import { NotePicker, listNotes } from './NotePicker'
import { RecordPanel, RecordingBar } from './RecordPanel'
import { ImportPanel } from './ImportPanel'
import { VoiceRename } from './VoiceRename'
import { SummaryPanel, SUMMARY_MODELS } from './SummaryPanel'
import type { SummarySource } from './SummaryPanel'
import { SignedOutNotice } from './SignedOutNotice'
import { conversationOf, guessConversation } from '@shared/conversation'
import type { ConversationKind } from '@shared/conversation'
import type { Language } from './RecordPanel'
import type { Recorder } from '../lib/recorder'
import { startRecording } from '../lib/recorder'
import { decodeStore, takeListening } from '../lib/replay'
import { otherLanguage, rememberLanguage } from '../lib/language'
import type { NoteChoice } from './NotePicker'
import { SlashMenu, matchCommands } from './SlashMenu'
import type { SlashCommand } from './SlashMenu'
import {
  activeFormats,
  HIGHLIGHTS,
  TEXT_COLORS,
  paintRange,
  paintSelector,
  paintWrapper,
  readCaretMarks,
  unwrap,
  wordBounds,
  applyCanvasBlocks,
  applyColumnBlocks,
  columnCell,
  columnCells,
  columnsRow,
  insertLine,
  isBlankLine,
  isSolidBlock,
  nothingBeyond,
  listCommand,
  tidyColumnCells,
  unwrapColumns,
  COLS_MAX,
  COLS_MIN,
  clock,
  lineSeconds,
  applyRecordingBlocks,
  recordingParts,
  movedLine,
  withMovedRecording,
  withoutRecording,
  applyNextTimeSections,
  applySummaryBlocks,
  applyTimeMarks,
  dropUnlabelledMarks,
  settleSplitMark,
  applyTranscriptBlocks,
  transcriptHtml,
  transcriptForRecording,
  transcriptLineAt,
  transcriptSpeakers,
  transcriptVoices,
  transcriptsWithScreenshots,
  renameVoice,
  voiceNames,
  insertSummary,
  withSummary,
  notePrompts,
  putTranscript,
  withTranscript,
  forgetStaleTranscribing,
  ownNotes,
  htmlToText,
  applyImageWidths,
  applyNoteLinks,
  noteLinkHtml,
  noteTitles,
  normaliseBlocks,
  leaveEmptyItem,
  normaliseLists,
  keepingCaret,
  caretAtStartOf,
  caretOffsetInLine,
  placeCaretInLine,
  blockAtSelection,
  bodyHasDrawing,
  bodyHasImage,
  buildPreview,
  deriveTitle,
  extractAlerts,
  extractLinks,
  imageWidth,
  isSummaryHeading,
  newId,
  noteTrail,
  placeRecording,
  relativeTime,
  sanitizeHtml,
  textWithTasks,
  timeLabel,
  wordCount
} from '../lib/notes'
import type { CaretMarks } from '../lib/notes'
import { itemsInSelection, taskAtPoint, toggleTask } from '../lib/tasks'
import { outdentNested, outdentTopLevel } from '../lib/list-outdent'
import type { UndoOutdent } from '../lib/list-outdent'

/** How long after the last keystroke the note is written to disk. */
const SAVE_DELAY = 600

/**
 * The strip of margin to the left of every line, where its alert marker is drawn
 * and where a click on that marker lands. In the margin rather than inside the
 * line, so showing the marker on hover cannot shift the text sideways.
 */
/*
 * How far into the margin a click still means "flag this line".
 *
 * Narrower than the gutter itself, which is 26px: the flag is drawn between 2 and
 * 18, and the six pixels immediately left of the text are where you click to put
 * the caret at the start of a line. Those six used to toggle an action point, so
 * a normal click in a normal place quietly flagged something - which is how this
 * notebook came to have three or four nobody meant to set.
 */
const ALERT_GUTTER = 20

/** The lines that can carry an alert - kept in step with ALERT_BLOCKS in notes.ts. */
/*
 * Which model writes the summary.
 *
 * Haiku, because compressing a transcript into a fixed structure is extraction
 * rather than reasoning, and the difference between tiers barely shows. Where a
 * larger model earns its cost is reading between the lines - an implied promise,
 * what a disagreement was actually about - so this is the one line to change when
 * a meeting is worth more than the default.
 */
const SUMMARY_MODEL = 'claude-haiku-4-5'

const ALERT_LINES = 'p, h1, h2, h3, h4, li, blockquote'

interface EditorProps {
  index: NibIndex
  note: NoteMeta | null
  /** Measure - the editor column width, adjustable per the design spec. */
  measure: number
  /** Whether the "mentioned in" list under the note is expanded. */
  mentionsOpen: boolean
  /** Flip that, for every note - it is a reading preference, not a note's state. */
  onToggleMentions: () => void
  /** An alert to scroll to and flash once the note is loaded. */
  focusAlertId: string | null
  onAlertFocused: () => void
  onSaved: (noteId: string, patch: Partial<NoteMeta>) => void
  /**
   * Something changed what is in the recordings folder.
   *
   * Called rather than watched. The folder only changes when this app records,
   * transcribes away, trims, discards or moves something - all of which happen
   * here - so a watcher for a directory only we write to is machinery that can
   * go wrong for no gain.
   */
  onAudioChanged: () => void
  onTogglePin: (note: NoteMeta) => void
  onCycleFlag: (note: NoteMeta) => void
  /** Follow a link to another note - the list and the sidebar go there too. */
  onOpenNote: (noteId: string) => void
  /**
   * Filled in by the editor: how the quick-record hotkey starts and stops a
   * recording without the record panel. See src/main/quick.ts.
   */
  recordingControl?: React.MutableRefObject<RecordingControl | null>
}

/** Starting and stopping a recording from outside the editor - Ctrl+Alt+,. */
export interface RecordingControl {
  /**
   * Start recording into this note, which need not be the one on screen yet -
   * `lead` seconds back into the listening buffer, when it is on.
   */
  start: (noteId: string, language: Language, lead?: number) => Promise<{ ok: true } | { ok: false; error: string }>
  stop: () => Promise<{ ok: boolean; error?: string }>
  /** The note being recorded into, or null. */
  recordingNoteId: () => string | null
  /** A bookmark in the running recording - false when nothing is recording. */
  bookmark: () => boolean
  /** The listening buffer, saved into this note as a recording and transcribed. */
  saveListening: (
    noteId: string,
    language: Language,
    onProgress?: (fraction: number) => void
  ) => Promise<{ ok: true; seconds: number; partial?: string } | { ok: false; error: string }>
}

/** What a recording block can carry besides its audio. */
export interface RecordingExtra {
  /** Seconds into the file - Ctrl+Alt+B. */
  bookmarks?: number[]
  /** Where it came from, when not from Record: a saved listening buffer. */
  source?: 'listening'
}

function withExtra(block: HTMLElement, extra: RecordingExtra | undefined): void {
  if (extra?.bookmarks !== undefined && extra.bookmarks.length > 0) {
    block.dataset.bookmarks = extra.bookmarks.join(',')
  }
  if (extra?.source !== undefined) {
    block.dataset.source = extra.source
  }
}

type SaveState = 'saved' | 'dirty' | 'saving'

export function Editor({
  index,
  note,
  measure,
  mentionsOpen,
  onToggleMentions,
  focusAlertId,
  onAlertFocused,
  onSaved,
  onAudioChanged,
  onTogglePin,
  onCycleFlag,
  onOpenNote,
  recordingControl
}: EditorProps): React.JSX.Element {
  const bodyRef = useRef<HTMLDivElement | null>(null)
  const [title, setTitle] = useState('')
  const [saveState, setSaveState] = useState<SaveState>('saved')
  const [words, setWords] = useState(0)
  const [selectedImage, setSelectedImage] = useState<HTMLImageElement | null>(null)
  /** The picture open in the viewer: every picture in the note, and which one. */
  const [viewer, setViewer] = useState<{ sources: string[]; index: number } | null>(null)
  /*
   * The column row the caret was last put in, if any.
   *
   * Held as an element, like the selected image, and for the same reason: what
   * the toolbar above the document acts on is a thing in the document, not a
   * copy of it. It is set by a click inside a row and cleared by a click outside
   * one, so the controls for a row are only ever up while you are in it.
   */
  const [columnRow, setColumnRow] = useState<HTMLElement | null>(null)
  /*
   * Where the row's strip floats, measured from the row itself.
   *
   * An overlay at the row's top-right corner, never a block in the flow: in the
   * flow it pushed the whole note down when the caret entered a row and pulled
   * it back up when the caret left, so the text jumped under the person writing
   * it. Re-measured when anything could have moved the row - a scroll, a resize,
   * the body growing as it is typed into.
   */
  const documentRef = useRef<HTMLDivElement | null>(null)
  const [stripAt, setStripAt] = useState<{ top: number; right: number } | null>(null)
  const placeStrip = useCallback(() => {
    const page = documentRef.current
    if (columnRow === null || page === null || !columnRow.isConnected) {
      setStripAt(null)
      return
    }
    // The strip is a child of `.document`, which is not positioned, so it is
    // placed against the same ancestor `.document` itself is.
    const outer = (page.offsetParent ?? page).getBoundingClientRect()
    const row = columnRow.getBoundingClientRect()
    const next = {
      top: Math.round(Math.max(0, row.top - outer.top - STRIP_RISE)),
      right: Math.round(Math.max(0, outer.right - row.right))
    }
    setStripAt((current) =>
      current !== null && current.top === next.top && current.right === next.right ? current : next
    )
  }, [columnRow])
  useLayoutEffect(() => {
    placeStrip()
    if (columnRow === null) {
      return
    }
    const again = (): void => placeStrip()
    window.addEventListener('scroll', again, true)
    window.addEventListener('resize', again)
    const watcher = new ResizeObserver(again)
    if (bodyRef.current !== null) {
      watcher.observe(bodyRef.current)
    }
    watcher.observe(columnRow)
    return () => {
      window.removeEventListener('scroll', again, true)
      window.removeEventListener('resize', again)
      watcher.disconnect()
    }
  }, [columnRow, placeStrip])
  /*
   * Which formatting the caret is standing in, as toolbar button ids.
   *
   * So the toolbar answers "what is this line" as well as offering to change it.
   * Without it the buttons are write-only: whether a line is a heading or a
   * paragraph, or a word bold, has to be read off the text itself, which is
   * exactly the question a toolbar exists to answer at a glance.
   *
   * Derived from the document on every selection change, never accumulated. A
   * remembered "bold is on" is a second copy of what the note already says, and
   * it drifts - press bold, click into a plain line, and the button is still lit
   * over text that is not bold.
   */
  const [caret, setCaret] = useState<CaretMarks | null>(null)
  /** Which swatch row is open, if either. */
  const [palette, setPalette] = useState<'color' | 'tint' | null>(null)
  /*
   * Re-read the marks under the caret.
   *
   * The comparison is not an optimisation detail. `selectionchange` fires on
   * every arrow key and every character, and setting state each time would
   * re-render the whole editor panel while typing; returning the same array when
   * nothing changed lets React stop there instead. Moving along one paragraph
   * changes nothing, which is the common case.
   */
  const refreshFormats = useCallback(() => {
    const root = bodyRef.current
    if (root === null) {
      return
    }
    const next = readCaretMarks(root)
    setCaret((current) =>
      JSON.stringify(current) === JSON.stringify(next) ? current : next
    )
  }, [])

  /*
   * The buttons the caret lights up.
   *
   * Derived rather than stored beside the marks: two states for one fact is how
   * they come to disagree, and the marks are the fact - the swatch row needs the
   * colour's NAME, not just that there is one.
   */
  const formats = useMemo(() => (caret === null ? [] : activeFormats(caret)), [caret])
  // The drawing currently open over the document, if any.
  const [openDrawingId, setOpenDrawingId] = useState<string | null>(null)
  /*
   * The slash menu, when it is up.
   *
   * `query` is read back out of the document on every keystroke rather than
   * accumulated here, so backspacing over the query narrows the menu again and
   * deleting the slash itself closes it - no second copy of the text to keep in
   * step.
   */
  const [slash, setSlash] = useState<{
    at: { left: number; top: number }
    query: string
    active: number
  } | null>(null)
  /*
   * The date picker, when it is up.
   *
   * The highlighted day lives here rather than in the component for the same
   * reason the slash menu's does: the picker takes no focus, so the arrow keys
   * arrive at the document and are routed on from the editor's key handler.
   */
  const [picker, setPicker] = useState<{
    at: { left: number; top: number }
    cursor: Date
  } | null>(null)
  /*
   * Recording a meeting into this note.
   *
   * `panel` is the pre-flight - language and levels - and `recording` is the run
   * itself. They are separate because the first can be cancelled and the second
   * cannot: once audio is being captured, closing a panel must not quietly throw
   * a meeting away.
   */
  const [panel, setPanel] = useState(false)
  /** The import pre-flight - a recording made on a phone, brought in as a file. */
  const [importing, setImporting] = useState(false)
  /** A voice being named: which transcript, which voice, and where to ask. */
  const [renaming, setRenaming] = useState<{
    transcript: HTMLElement
    voice: string
    name: string
    at: { left: number; top: number }
  } | null>(null)
  const [summarising, setSummarising] = useState(false)

  /** The transcript waiting on a yes - held by element, since it is about to go. */
  const [pendingDrop, setPendingDrop] = useState<HTMLElement | null>(null)
  /** The recording whose audio is waiting on a yes. Held the same way, and for a
   *  worse reason: the file is about to leave the disk, where undo cannot reach. */
  const [pendingAudioDrop, setPendingAudioDrop] = useState<HTMLElement | null>(null)
  const [pendingTrim, setPendingTrim] = useState<HTMLElement | null>(null)
  const [summaryPanel, setSummaryPanel] = useState(false)
  /** Which tier to use. Per note rather than a setting: it is a judgement about
   *  this meeting, not a preference about all of them. */
  const [summaryModel, setSummaryModel] = useState<string>(SUMMARY_MODELS[0].id)
  /**
   * What kind of conversation the summary should assume, once it is overridden.
   *
   * Null until somebody picks, so the guess follows the note: switching from a
   * 1-1 to a catch-up without touching this must not summarise the second as
   * the first. A choice sticks only for as long as the panel that made it.
   */
  const [conversation, setConversation] = useState<ConversationKind | null>(null)
  /** How many transcripts the note holds - what the panel offers depends on it. */
  const [transcriptCount, setTranscriptCount] = useState(0)
  /*
   * The last transcript removed, and where it was.
   *
   * A ref rather than state: putting it back is a DOM operation and nothing on
   * screen renders from it. Cleared by the next edit, so this can never be the
   * answer to a Ctrl+Z that meant something else.
   */
  const undone = useRef<{
    node: HTMLElement
    parent: HTMLElement | null
    before: ChildNode | null
  } | null>(null)
  /*
   * How to take the last paint back off, if that is still what Ctrl+Z means.
   *
   * A closure rather than a description of the change: painting and clearing are
   * each other's opposite, so one field holds either. It exists because the
   * wrappers are placed by hand - see the note on `insertHTML` in notes.ts - and
   * Chromium's undo stack only holds Chromium's own commands. Without this,
   * Ctrl+Z after colouring a word would skip the colour entirely and undo
   * whatever was typed before it, which is worse than doing nothing.
   *
   * Cleared by the next real edit, in the `beforeinput` listener, so it can never
   * be the answer to a Ctrl+Z that meant something else.
   */
  const undoPaint = useRef<(() => void) | null>(null)
  /*
   * How to take the last Shift+Tab back - or the last Backspace that took a
   * bullet off - if that is still what Ctrl+Z means.
   *
   * Both move the item by hand - see lib/list-outdent.ts for why the
   * browser's own `outdent` could not be undone safely - so the browser's undo
   * stack does not hold it. Cleared by the next real edit, like the two above,
   * and by any other list move, so it only ever answers the Ctrl+Z straight
   * after it.
   */
  const undoOutdent = useRef<{ undo: UndoOutdent; line: HTMLElement; offset: number | null } | null>(
    null
  )
  const [summaryError, setSummaryError] = useState<string | null>(null)
  /*
   * Set when the summary failed because Claude Code is signed out: what to ask
   * again once the notice's Sign in has gone through. Keyed to the note that
   * asked, so a sign-in finished after moving to another note summarises
   * nothing - the notice is gone with the note anyway.
   */
  const [summaryRetry, setSummaryRetry] = useState<{
    noteId: string
    source: SummarySource
    model: string
    conversationKind: ConversationKind
  } | null>(null)
  /*
   * `noteId` is the note the recording was started in, and where it goes when
   * it stops - whatever is open by then. Before, the block went into the note
   * on screen at Stop, so leaving the meeting's note for another one during the
   * meeting filed the recording under the wrong note while its audio file still
   * carried the first one's id. A recording started from Ctrl+Alt+, makes that
   * the ordinary case: the Inbox note is where it was started, and the note you
   * go and write in meanwhile is usually a different one.
   */
  const [recording, setRecording] = useState<{
    recorder: Recorder
    language: Language
    noteId: string
  } | null>(null)

  /*
   * The note picker, when `/link` is up.
   *
   * `spaced` is decided when the picker OPENS, while the caret is still in the
   * document - by the time a note has been chosen, focus is in the picker's own
   * search field and the document's selection says nothing useful.
   */
  const [linker, setLinker] = useState<{
    at: { left: number; top: number }
    spaced: boolean
  } | null>(null)
  /**
   * The recording block waiting for somewhere to go, and where the picker opens.
   *
   * A separate piece of state from `linker` even though both raise the same
   * picker: what they do with the answer has nothing in common, and one state
   * with a mode is how a picked note ends up being inserted as a link into a
   * note it was supposed to be moved to.
   */
  const [moving, setMoving] = useState<{
    block: HTMLElement
    at: { left: number; top: number }
  } | null>(null)
  /** Where a recording just went, so its disappearance is not read as a delete. */
  const [moved, setMoved] = useState<{
    noteId: string
    title: string
    transcript: boolean
    marks: number
  } | null>(null)
  const saveTimer = useRef<number | null>(null)
  // The note the body element currently holds, so a save that lands after a
  // switch can never write one note's text into another note's file.
  const loadedId = useRef<string | null>(null)
  /**
   * The note whose body is actually in the element - set when the read lands,
   * not when it is asked for. `loadedId` moves first, so between the two the
   * body still holds the previous note; anything that writes into the body by
   * note id (a stopped recording) has to ask this one.
   */
  const shownId = useRef<string | null>(null)
  /*
   * The audio paths going through whisper right now.
   *
   * A ref rather than state: nothing renders from it, and it has to be readable
   * by a callback that started minutes ago. It does two jobs. It refuses a second
   * run on the same file - which is what actually broke a day of 1-1s, because
   * two whispers holding a 1.08 GB model each on an 8 GB card starve the third
   * into `CUDA error: out of memory` - and it tells the load-time cleanup which
   * `working` blocks are telling the truth.
   */
  const transcribing = useRef<Set<string>>(new Set())
  /*
   * What each running transcription last said, by recording path - so a note
   * opened while its audio is in whisper shows that, instead of "click to
   * transcribe". A save from Ctrl+Alt+S is transcribed with its note closed,
   * and the first one in real use showed the click for a minute while the
   * transcript was being made behind it.
   */
  const progressShown = useRef<Map<string, string>>(new Map())
  const showRunning = useCallback((root: HTMLElement, phase: 'state' | 'text') => {
    for (const block of root.querySelectorAll<HTMLElement>('[data-recording]')) {
      const path = block.dataset.recording
      if (path === undefined || !transcribing.current.has(path)) {
        continue
      }
      if (phase === 'state') {
        block.dataset.state = 'working'
      } else {
        const text = progressShown.current.get(path)
        if (text !== undefined) {
          block.textContent = text
        }
      }
    }
  }, [])
  // The `edited` stamp of what is currently in the body. Anything newer on disk
  // came from somewhere else - this note's sticky window, or another machine.
  const loadedEdited = useRef(0)
  // The last selection that was inside the body. See `withSelection`.
  const savedRange = useRef<Range | null>(null)
  /*
   * The title as typed, kept in a ref as well as in state.
   *
   * The state is what renders; this is what saves. A debounced save captures the
   * closure it was scheduled from, and that closure holds the title from BEFORE
   * the keystroke that scheduled it - so the file ended up one character behind
   * whatever was on screen, every time. Reading the ref makes the save see the
   * present. The body never had the problem: it is read from the DOM.
   */
  const titleRef = useRef('')

  const category = index.categories.find((c) => c.id === note?.categoryId)

  const save = useCallback(async () => {
    const element = bodyRef.current
    if (note === null || element === null || loadedId.current !== note.id) {
      return
    }
    if (saveTimer.current !== null) {
      window.clearTimeout(saveTimer.current)
      saveTimer.current = null
    }

    setSaveState('saving')
    const html = sanitizeHtml(element.innerHTML)
    const typed = titleRef.current.trim()
    const resolvedTitle = typed.length > 0 ? typed : deriveTitle(html)

    const edited = await window.nib.writeNote({
      id: note.id,
      categoryId: note.categoryId,
      subId: note.subId,
      title: resolvedTitle,
      html,
      created: note.created,
      edited: Date.now()
    })

    loadedEdited.current = edited
    onSaved(note.id, {
      title: resolvedTitle,
      preview: buildPreview(html),
      edited,
      hasImage: bodyHasImage(html),
      hasDrawing: bodyHasDrawing(html),
      alerts: extractAlerts(html),
      links: extractLinks(html)
    })
    setSaveState('saved')
    // No `title` in the dependencies on purpose: the ref carries it, and a new
    // save closure per keystroke is what re-scheduled the stale one.
  }, [note, onSaved])

  /** Load the note body whenever the open note changes. */
  useEffect(() => {
    const element = bodyRef.current
    if (note === null || element === null) {
      loadedId.current = null
      return
    }
    let cancelled = false
    loadedId.current = note.id
    shownId.current = null
    setSelectedImage(null)
    setColumnRow(null)
    setCaret(null)
    setPalette(null)
    setSlash(null)
    setPicker(null)
    setLinker(null)
    setSummaryError(null)
    setSummaryRetry(null)
    undoOutdent.current = null

    void window.nib.readNote(note.id).then((doc) => {
      if (cancelled || bodyRef.current === null) {
        return
      }
      const html = sanitizeHtml(doc?.html ?? '')
      bodyRef.current.innerHTML = html
      shownId.current = note.id
      applyImageWidths(bodyRef.current)
      applyCanvasBlocks(bodyRef.current)
      // Before applyRecordingBlocks, which writes the label FROM the state:
      // corrected after it, the state was right and the block still said
      // "transcribing…" - measured, on the first run of this test.
      //
      // `working` is a fact about this second, not about the note. It reaches
      // disk anyway, because setting it mutates the body and the next save
      // takes it, and left there it is permanent: the transcribe click refuses
      // a block already marked working. The live set spares a block whose audio
      // really is going through whisper right now.
      forgetStaleTranscribing(bodyRef.current, transcribing.current)
      showRunning(bodyRef.current, 'state')
      applyRecordingBlocks(bodyRef.current)
      showRunning(bodyRef.current, 'text')
      applyTranscriptBlocks(bodyRef.current)
      applyTimeMarks(bodyRef.current)
      applySummaryBlocks(bodyRef.current)
      applyNextTimeSections(bodyRef.current)
      void markLostRecordings(bodyRef.current)
      normaliseBlocks(bodyRef.current)
      normaliseLists(bodyRef.current)
      // After the unwrapping, not before: what a row needs putting right is
      // decided from the cells it actually still has.
      applyColumnBlocks(bodyRef.current)
      applyNoteLinks(bodyRef.current, noteTitles(index))
      setTranscriptCount(bodyRef.current.querySelectorAll('[data-transcript]').length)
      const loadedTitle = doc?.title ?? note.title
      titleRef.current = loadedTitle
      setTitle(loadedTitle)
      setWords(wordCount(html))
      setSaveState('saved')
      loadedEdited.current = doc?.edited ?? note.edited

      /*
       * The index's list of action points is corrected against the body.
       *
       * The body is the truth: the marker is an attribute on a line, and the
       * index's copy is derived from it on save. They can drift - a note whose
       * last flag was cleared and whose index write did not land keeps a row for
       * an action point that no longer exists anywhere in the text. It then shows
       * up under "Needs you" with nothing to find, which is the worst kind of
       * reminder: one you cannot answer.
       *
       * Only the metadata is written, never the body, and only when they actually
       * differ - so opening a note is not an edit and `edited` does not move.
       */
      const inBody = extractAlerts(html)
      if (JSON.stringify(inBody) !== JSON.stringify(note.alerts)) {
        onSaved(note.id, { alerts: inBody })
      }
    })

    return () => {
      cancelled = true
    }
  }, [note?.id])

  /**
   * Pick up an edit made to this same note somewhere else - its sticky window,
   * or another machine's sync - so the two views do not drift and then overwrite
   * each other.
   *
   * Only while this body is clean and unfocused. Replacing the text under a
   * caret that is mid-sentence would be worse than showing it a moment late, and
   * a body with unsaved changes must not lose them to a reload.
   */
  useEffect(() => {
    const element = bodyRef.current
    if (
      note === null ||
      element === null ||
      saveState !== 'saved' ||
      note.edited <= loadedEdited.current ||
      document.activeElement === element
    ) {
      return
    }
    let cancelled = false
    void window.nib.readNote(note.id).then((doc) => {
      if (cancelled || bodyRef.current === null || doc === null) {
        return
      }
      const html = sanitizeHtml(doc.html)
      bodyRef.current.innerHTML = html
      applyImageWidths(bodyRef.current)
      applyCanvasBlocks(bodyRef.current)
      // Before applyRecordingBlocks, which writes the label FROM the state:
      // corrected after it, the state was right and the block still said
      // "transcribing…" - measured, on the first run of this test.
      //
      // `working` is a fact about this second, not about the note. It reaches
      // disk anyway, because setting it mutates the body and the next save
      // takes it, and left there it is permanent: the transcribe click refuses
      // a block already marked working. The live set spares a block whose audio
      // really is going through whisper right now.
      forgetStaleTranscribing(bodyRef.current, transcribing.current)
      showRunning(bodyRef.current, 'state')
      applyRecordingBlocks(bodyRef.current)
      showRunning(bodyRef.current, 'text')
      applyTranscriptBlocks(bodyRef.current)
      applyTimeMarks(bodyRef.current)
      applySummaryBlocks(bodyRef.current)
      applyNextTimeSections(bodyRef.current)
      void markLostRecordings(bodyRef.current)
      normaliseBlocks(bodyRef.current)
      normaliseLists(bodyRef.current)
      // After the unwrapping, not before: what a row needs putting right is
      // decided from the cells it actually still has.
      applyColumnBlocks(bodyRef.current)
      applyNoteLinks(bodyRef.current, noteTitles(index))
      setTranscriptCount(bodyRef.current.querySelectorAll('[data-transcript]').length)
      titleRef.current = doc.title
      setTitle(doc.title)
      setWords(wordCount(html))
      loadedEdited.current = doc.edited
    })
    return () => {
      cancelled = true
    }
  }, [note?.id, note?.edited, saveState])

  /** Flush a pending save when the note changes or the window goes away. */
  useEffect(() => {
    return () => {
      if (saveTimer.current !== null) {
        window.clearTimeout(saveTimer.current)
        void save()
      }
    }
  }, [save])

  const scheduleSave = useCallback(() => {
    setSaveState('dirty')
    if (saveTimer.current !== null) {
      window.clearTimeout(saveTimer.current)
    }
    saveTimer.current = window.setTimeout(() => {
      saveTimer.current = null
      void save()
    }, SAVE_DELAY)
  }, [save])

  /**
   * Remember where the caret was.
   *
   * Every toolbar button also swallows its mousedown so focus never leaves the
   * body in the first place - that alone is what fixes the formatting buttons,
   * which did nothing because by the time the click arrived there was no
   * selection left to format. This is the belt to that braces: if the selection
   * has moved out anyway (the title field, another pane), the last one inside
   * the body is restored before the command runs.
   */
  useEffect(() => {
    const remember = (): void => {
      const root = bodyRef.current
      const selection = window.getSelection()
      if (root === null || selection === null || selection.rangeCount === 0) {
        return
      }
      const range = selection.getRangeAt(0)
      if (root.contains(range.commonAncestorContainer)) {
        savedRange.current = range.cloneRange()
        /*
         * The row's controls follow the caret, not only a click.
         *
         * They used to appear on a click in the row and nowhere else, so a row
         * reached with the arrow keys or Tab had no visible way to change it or
         * take it apart - "hard to get rid of columns" was that.
         */
        const from = range.startContainer
        const element = from instanceof HTMLElement ? from : from.parentElement
        const row = element?.closest<HTMLElement>('[data-cols]') ?? null
        setColumnRow((current) => (current === row ? current : row))
      }
      // The caret moved, so what it is standing in may have changed too. Same
      // listener rather than a second one: it is the same event and the same
      // question, and two listeners would answer it in an undefined order.
      refreshFormats()
    }
    document.addEventListener('selectionchange', remember)
    return () => {
      document.removeEventListener('selectionchange', remember)
    }
  }, [refreshFormats])

  /**
   * The caret comes back when a recording starts or stops.
   *
   * Start, Stop and the import's buttons are clicked, a click focuses a button,
   * and the button is gone a moment later with the panel it sat in - so the
   * focus fell to the page itself. The selection was still in the note, which
   * is why nothing looked wrong until you started typing: no caret, and the
   * words went nowhere. Only taken back when nothing else holds the focus, so a
   * cursor in the title field stays there.
   */
  const recordingOn = recording !== null
  const lastChrome = useRef({ panel, importing, recordingOn })
  useEffect(() => {
    const was = lastChrome.current
    lastChrome.current = { panel, importing, recordingOn }
    if (was.panel === panel && was.importing === importing && was.recordingOn === recordingOn) {
      return
    }
    const root = bodyRef.current
    const active = document.activeElement
    if (root === null || (active !== null && active !== document.body)) {
      return
    }
    const selection = window.getSelection()
    const current = selection !== null && selection.rangeCount > 0 ? selection.getRangeAt(0) : null
    const range =
      current !== null && root.contains(current.commonAncestorContainer) ? current.cloneRange() : savedRange.current
    root.focus({ preventScroll: true })
    if (selection !== null && range !== null && root.contains(range.commonAncestorContainer)) {
      selection.removeAllRanges()
      selection.addRange(range)
    }
  }, [panel, importing, recordingOn])

  /** Run something with the caret guaranteed to be back inside the body. */
  const withSelection = useCallback((run: () => void) => {
    const root = bodyRef.current
    if (root === null) {
      return
    }
    const selection = window.getSelection()
    const inside =
      selection !== null &&
      selection.rangeCount > 0 &&
      root.contains(selection.getRangeAt(0).commonAncestorContainer)

    if (!inside) {
      root.focus()
      const range = savedRange.current
      if (range !== null && root.contains(range.commonAncestorContainer)) {
        selection?.removeAllRanges()
        selection?.addRange(range)
      }
    }
    run()
  }, [])

  /*
   * New lines are paragraphs, not divs.
   *
   * A document-wide switch rather than a per-element one, so it is set once.
   * Everything that asks "which line is the caret on" looks for a paragraph, a
   * heading, a list item or a quote, and a div is none of those: with Chromium's
   * default the alert marker, the markdown shortcuts and Tab all went quiet from
   * the second line of a note onwards.
   */
  useEffect(() => {
    document.execCommand('defaultParagraphSeparator', false, 'p')
  }, [])

  /** Whether the character before the caret is a space - see the slash trigger. */
  const endsWithSpace = useCallback((): boolean => {
    const selection = window.getSelection()
    if (selection === null || selection.rangeCount === 0) {
      return false
    }
    const range = selection.getRangeAt(0)
    const node = range.startContainer
    if (node.nodeType !== Node.TEXT_NODE) {
      return false
    }
    const before = (node.textContent ?? '').slice(0, range.startOffset)
    /*
     * A non-breaking space counts.
     *
     * A contenteditable stores the space at the END of a line as `&nbsp;` -
     * an ordinary space there would collapse and the line would lose its width.
     * So `endsWith(' ')` was false for exactly the case this is for: typing
     * `Deadline: /` and expecting the menu. It opened at the start of a line and
     * nowhere else, which read as the menu being unreliable.
     */
    return before.length === 0 || /[\s\u00a0]$/.test(before)
  }, [])

  /** Where the caret is on screen, for hanging the slash menu off. */
  const caretPoint = useCallback((): { left: number; top: number } | null => {
    const selection = window.getSelection()
    if (selection === null || selection.rangeCount === 0) {
      return null
    }
    const rects = selection.getRangeAt(0).getClientRects()
    const rect = rects.length > 0 ? rects[0] : selection.getRangeAt(0).getBoundingClientRect()
    return { left: rect.left, top: rect.bottom + 4 }
  }, [])

  /**
   * The text between the slash and the caret, or null when there is no live
   * slash any more.
   *
   * Read from the DOM because that is the only copy that cannot drift: a space
   * ends it, backspacing over the slash ends it, and moving the caret elsewhere
   * ends it.
   */
  const slashQuery = useCallback((): string | null => {
    const root = bodyRef.current
    const selection = window.getSelection()
    if (root === null || selection === null || selection.rangeCount === 0) {
      return null
    }
    const range = selection.getRangeAt(0)
    if (!range.collapsed || !root.contains(range.startContainer)) {
      return null
    }
    const node = range.startContainer
    if (node.nodeType !== Node.TEXT_NODE) {
      return null
    }
    const before = (node.textContent ?? '').slice(0, range.startOffset)
    const at = before.lastIndexOf('/')
    if (at === -1) {
      return null
    }
    const query = before.slice(at + 1)
    // A space closes the menu: at that point it is prose, not a command. Either
    // kind of space - see the note on `&nbsp;` above.
    return /[\s\u00a0]/.test(query) ? null : query
  }, [])

  /**
   * The markdown shortcuts listen to `beforeinput`, not to `keydown`.
   *
   * `keydown` was the first attempt and it is the wrong event: it only knows
   * about keys. Text also arrives from an IME, from dictation and from a paste,
   * and none of those press a key - so `## ` typed with a Swedish IME, or a line
   * pasted in, would silently not format. `beforeinput` fires for every one of
   * them and says what is about to be inserted.
   *
   * A native listener rather than React's synthetic `onBeforeInput`, whose
   * event does not carry `inputType` reliably across versions - and `inputType`
   * is what tells an Enter apart from a character.
   */
  useEffect(() => {
    const root = bodyRef.current
    if (root === null) {
      return
    }
    /*
     * Enter in a checklist item makes an unticked one.
     *
     * The browser makes the new item by cloning the one the caret was in, state
     * and all - so Enter after a ticked step started the next step already
     * ticked. The items the list has before the edit are remembered here, and
     * whichever one is new afterwards is set to open. The new one rather than
     * "the one with the caret": Enter at the very start of an item puts the
     * empty clone ABOVE it and leaves the caret in the original, whose state is
     * the one worth keeping.
     */
    let splitting: { list: Element; before: Set<Element> } | null = null
    /*
     * Enter on a marked line marks one line, not two - the same clone, copying
     * `data-at`. See `settleSplitMark`.
     */
    let splittingMark: { line: HTMLElement; parent: Element; before: Set<Element> } | null = null
    const onInput = (event: Event): void => {
      const type = (event as InputEvent).inputType
      const mark = splittingMark
      splittingMark = null
      if (mark !== null && type === 'insertParagraph') {
        const added = Array.from(mark.parent.children).filter(
          (child): child is HTMLElement => child instanceof HTMLElement && !mark.before.has(child)
        )
        settleSplitMark(mark.line, added)
        applyTimeMarks(root)
      } else if (type.startsWith('delete')) {
        dropUnlabelledMarks(root)
      }
      const pending = splitting
      splitting = null
      if (pending === null || type !== 'insertParagraph') {
        return
      }
      for (const item of pending.list.children) {
        if (item.tagName === 'LI' && !pending.before.has(item)) {
          ;(item as HTMLElement).dataset.task = 'open'
        }
      }
    }
    const onBeforeInput = (event: Event): void => {
      const input = event as InputEvent
      // A real edit means the browser's undo stack now holds something newer
      // than our removed transcript or our last paint, so the key belongs to it
      // again.
      undone.current = null
      undoPaint.current = null
      undoOutdent.current = null
      const line = blockAtSelection(root)
      let handled = false

      if (input.inputType === 'insertParagraph') {
        handled = applyDividerShortcut(root, line)
        const task = line?.closest('li[data-task]') ?? null
        if (!handled && task?.parentElement != null) {
          splitting = { list: task.parentElement, before: new Set(task.parentElement.children) }
        }
        const marked = line?.closest<HTMLElement>('[data-at]') ?? null
        if (!handled && marked !== null && marked.tagName !== 'IMG' && marked.parentElement !== null) {
          splittingMark = { line: marked, parent: marked.parentElement, before: new Set(marked.parentElement.children) }
        }
      } else if (input.data === ' ') {
        handled = applyBlockShortcut(root, line)
      } else if (input.data === '*' || input.data === '`' || input.data === '_') {
        handled = applyInlineShortcut(root, input.data)
      } else if (input.data === '/') {
        /*
         * The slash is inserted as typed - it is text until a command is picked,
         * and taking it out early would make the menu feel like it swallowed a
         * keystroke. Only opened at the start of a line or after a space, so
         * `and/or` and a path stay prose.
         */
        const line = blockAtSelection(root)
        const query = slashQuery()
        if (query === null && (line === null || line.textContent === '' || endsWithSpace())) {
          window.setTimeout(() => {
            const point = caretPoint()
            if (point !== null) {
              setSlash({ at: point, query: '', active: 0 })
            }
          }, 0)
        }
      }

      if (handled) {
        event.preventDefault()
        onBodyInput()
      }
    }
    root.addEventListener('beforeinput', onBeforeInput)
    root.addEventListener('input', onInput)
    return () => {
      root.removeEventListener('beforeinput', onBeforeInput)
      root.removeEventListener('input', onInput)
    }
  })

  const onBodyInput = useCallback(() => {
    const element = bodyRef.current
    if (element !== null) {
      // A column holds lines, never loose text - see tidyColumnCells. After every
      // edit, because the edits that leave text loose are Chromium's own.
      tidyColumnCells(element)
      // Before the count and the save read the body: a heading typed or renamed
      // into "Till nästa gång" is painted as it is written.
      applyNextTimeSections(element)
      setWords(wordCount(element.innerHTML))
    }
    // Typing means the calendar is not what is wanted after all; a stale one
    // hanging by the caret is worse than no calendar.
    setPicker(null)
    if (element !== null) {
      setTranscriptCount(element.querySelectorAll('[data-transcript]').length)
    }
    setSlash((current) => {
      if (current === null) {
        return null
      }
      const query = slashQuery()
      if (query === null) {
        return null
      }
      // The highlight goes back to the top when the matches change under it.
      return { ...current, query, active: 0 }
    })
    /*
     * And after an edit, not only after the caret moves.
     *
     * A toolbar press goes through `exec`, which ends here: pressing B with the
     * caret in a word changes what the caret is standing in without moving it, so
     * `selectionchange` may never fire and the button would stay unlit until the
     * next click.
     */
    refreshFormats()
    scheduleSave()
  }, [refreshFormats, scheduleSave, slashQuery])

  /**
   * Rich text through the browser's own editing commands.
   *
   * `document.execCommand` is deprecated and its replacement is not shipping, so
   * every contenteditable editor either uses it or ships a whole editing engine.
   * For a local notes app the trade is worth it; the moment it stops working, the
   * fallback is a real editor library, not a hand-rolled selection model.
   */
  const exec = useCallback(
    (command: string, value?: string) => {
      withSelection(() => {
        const root = bodyRef.current
        if (root !== null && (command === 'insertUnorderedList' || command === 'insertOrderedList')) {
          // A list made from a paragraph lands INSIDE it - `<p><ul>` - which is
          // invalid and comes back from disk as an empty line on each side of
          // the list. The typed `- ` already put that right; the button now
          // does too.
          keepingCaret(root, () => listCommand(root, command))
        } else {
          document.execCommand(command, false, value)
        }
        onBodyInput()
      })
    },
    [onBodyInput, withSelection]
  )

  /**
   * Make the lines in the selection a checklist, or turn a checklist back into
   * bullets.
   *
   * Like the Bullets button, it is a toggle: when every item it touches is
   * already a task, it takes the boxes off and leaves the bullets. Lines that are
   * not in a list yet become one first. Items in a numbered list keep their list
   * and gain a box in place of the number.
   */
  const toggleChecklist = useCallback(() => {
    const root = bodyRef.current
    if (root === null) {
      return
    }
    withSelection(() => {
      const selection = window.getSelection()
      if (selection === null || selection.rangeCount === 0) {
        return
      }
      let items = itemsInSelection(root, selection.getRangeAt(0))
      if (items.length > 0 && items.every((item) => item.dataset.task !== undefined)) {
        for (const item of items) {
          delete item.dataset.task
        }
      } else {
        if (items.length === 0) {
          keepingCaret(root, () => listCommand(root, 'insertUnorderedList'))
          const after = window.getSelection()
          items =
            after === null || after.rangeCount === 0
              ? []
              : itemsInSelection(root, after.getRangeAt(0))
        }
        for (const item of items) {
          if (item.dataset.task === undefined) {
            item.dataset.task = 'open'
          }
        }
      }
      onBodyInput()
    })
  }, [onBodyInput, withSelection])

  /** Tick off the checklist item the caret is in, or un-tick it. */
  const tickTaskAtCaret = useCallback((): boolean => {
    const root = bodyRef.current
    const item =
      root === null
        ? null
        : (blockAtSelection(root)?.closest<HTMLElement>('li[data-task]') ?? null)
    if (item === null) {
      return false
    }
    toggleTask(item)
    onBodyInput()
    return true
  }, [onBodyInput])

  /**
   * Flag the block the caret is in as an action point, or clear the flag.
   *
   * The flag is a data attribute on the block itself rather than a separate list
   * of positions: text moves as a note is edited, and a position would be stale
   * the moment a paragraph was inserted above it. The id is minted here, once,
   * so the alert strip can jump back to this exact block later.
   */
  const toggleAlert = useCallback(() => {
    const root = bodyRef.current
    if (root === null || note === null) {
      return
    }
    withSelection(() => {
      const block = blockAtSelection(root)
      if (block === null) {
        // No line to flag, so the note itself is the action point. A card that
        // says "call the contractor" has no line worth singling out.
        onCycleFlag(note)
        return
      }
      if (block.dataset.alert === undefined) {
        block.dataset.alert = '1'
        if (block.dataset.alertId === undefined || block.dataset.alertId.length === 0) {
          block.dataset.alertId = newId('alert')
        }
      } else {
        // Flagged already, open or done: the button clears it outright. Ticking
        // it off - keeping the mark, losing the nag - is what the checkbox does.
        delete block.dataset.alert
        delete block.dataset.alertId
      }
      onBodyInput()
    })
  }, [note, onBodyInput, onCycleFlag, withSelection])

  /**
   * The marker in a line's margin, clicked.
   *
   * One control, three states, in the order you meet them: not flagged, flagged,
   * done - and round again, so an accidental flag is one more click to undo. It
   * sits in the margin rather than in the toolbar because that is where the line
   * is; a button at the far end of a toolbar is a long way from the sentence it
   * is about.
   *
   * It is drawn by CSS, not as an element, so a click inside the marker's strip
   * of margin is what counts. A real checkbox in the document would be content:
   * selectable, deletable halfway, and visible in previews and word counts.
   */
  const cycleAlert = useCallback(
    (block: HTMLElement) => {
      const state = block.dataset.alert
      if (state === undefined) {
        /*
         * A line with no words cannot be flagged.
         *
         * It could, and the result was a ghost: the marker is hidden on an empty
         * line - a flag beside nothing is clutter - so the flag was invisible in
         * the note and visible only as a chip in the strip, saying "flagged line,
         * no text" and leading back to a line with nothing on it. Two of those
         * were created here by accident before this line existed.
         *
         * Clearing an existing flag is still allowed on an empty line, since a
         * line can be emptied after it was flagged and that one must stay
         * reachable.
         */
        if ((block.textContent ?? '').trim().length === 0) {
          return
        }
        /*
         * A summary's own headings are not action points - see `isSummaryHeading`.
         *
         * Guarded here rather than in the gutter's list of candidates so it covers
         * `Ctrl+Shift+A` with the caret in the heading as well; the reason is about
         * the block, not about which gesture reached it.
         *
         * Inside the `undefined` branch on purpose, exactly like the empty-line
         * guard above: this refuses to CREATE the flag, and leaves clearing one
         * alone. A heading flagged before this existed has to stay one click from
         * being cleared, or the fix would strand the very note that reported it.
         */
        if (isSummaryHeading(block)) {
          return
        }
        block.dataset.alert = '1'
        if (block.dataset.alertId === undefined || block.dataset.alertId.length === 0) {
          block.dataset.alertId = newId('alert')
        }
      } else if (state === '1') {
        block.dataset.alert = 'done'
      } else {
        delete block.dataset.alert
        delete block.dataset.alertId
      }
      onBodyInput()
    },
    [onBodyInput]
  )

  /** Scroll to a flagged block and flash it, when arriving from the alert strip. */
  useEffect(() => {
    const root = bodyRef.current
    if (focusAlertId === null || root === null || note === null) {
      return
    }
    // The body may still be loading; retry on the next frame until it is there.
    let frames = 0
    let cancelled = false
    const look = (): void => {
      if (cancelled || bodyRef.current === null) {
        return
      }
      const target = bodyRef.current.querySelector(`[data-alert-id="${focusAlertId}"]`)
      if (target !== null) {
        target.scrollIntoView({ block: 'center', behavior: 'smooth' })
        target.classList.add('is-flashing')
        window.setTimeout(() => target.classList.remove('is-flashing'), 1400)
        onAlertFocused()
        return
      }
      if (frames++ < 60) {
        window.requestAnimationFrame(look)
      }
    }
    window.requestAnimationFrame(look)
    return () => {
      cancelled = true
    }
  }, [focusAlertId, note?.id, onAlertFocused])

  const wrapInCode = useCallback(() => {
    const selection = window.getSelection()
    const text = selection?.toString() ?? ''
    exec('insertHTML', `<code>${text.length > 0 ? escapeHtml(text) : 'code'}</code>`)
  }, [exec])

  /**
   * Store the image in the assets folder, then reference it from the body.
   *
   * No width is set on insert: the image renders at its natural size, capped by
   * the column, so a screenshot is not upscaled into a blurry mess before anyone
   * asks for it to be bigger.
   *
   * Pasted DURING a meeting it also gets a time on it, and that is the whole
   * feature: you paste the thing being discussed while it is being discussed, and
   * the note remembers which minute that was. `recorder.seconds()` counts samples
   * rather than wall clock, so it cannot drift from the file it points into - and
   * nothing at all is written into the audio, which is the one artefact here that
   * cannot be made a second time.
   *
   * Built as an element and inserted as its own `outerHTML` rather than assembled
   * from a template string: a recording's path is a Windows path going into an
   * attribute, and letting the DOM do the quoting is cheaper than remembering
   * which characters need it.
   */
  const insertImageFromDataUrl = useCallback(
    async (dataUrl: string) => {
      const url = await window.nib.writeAsset(dataUrl)
      const image = document.createElement('img')
      image.src = url
      image.alt = ''
      /*
       * During a recording the picture and its timestamp go in as ONE insert.
       *
       * The label used to be added afterwards, by `applyTimeMarks`, right after
       * the image - which is exactly where the insert had left the caret. So the
       * caret ended up between the picture and its own time, and Enter followed
       * by the next paste put the second picture in front of the first one's
       * timestamp. Inserted together, the caret lands after the whole unit.
       *
       * With a zero-width space after it, as the inline shortcuts end theirs:
       * the label is not editable, and an insert that ENDS on a non-editable
       * element leaves Chromium nowhere after it to put the caret - it went to
       * the start of the line instead, in front of the picture.
       */
      let unit = image.outerHTML
      if (recording !== null) {
        const at = recording.recorder.seconds()
        image.dataset.at = String(at)
        image.dataset.rec = recording.recorder.path
        unit = image.outerHTML + timeLabel(at).outerHTML + '\u200b'
      }
      exec('insertHTML', unit)
      if (bodyRef.current !== null) {
        applyTimeMarks(bodyRef.current)
      }
    },
    [exec, recording]
  )

  /**
   * Insert a drawing block and open it.
   *
   * A canvas is a block inside a note, the same way a pasted image is - not a
   * kind of note. The id in `data-canvas` is what ties the block to its stroke
   * file, and it is minted here so the block and the file agree from the start.
   */
  /**
   * Put the finished recording into the note, as a block.
   *
   * Built with DOM calls and placed by `placeRecording` rather than at the caret:
   * a meeting was just recorded, so the caret is wherever you were typing during
   * it, and dropping a block into the middle of the sentence you were writing is
   * not what "stop" should mean. Where it goes instead - the top, under a summary,
   * after any earlier recording - and why, is written there.
   */
  const insertRecordingBlock = useCallback(
    (
      path: string,
      seconds: number,
      language: Language,
      imported?: { origin: string },
      extra?: RecordingExtra
    ): HTMLElement | null => {
      const root = bodyRef.current
      if (root === null) {
        return null
      }
      const block = document.createElement('div')
      block.dataset.recording = path
      block.dataset.seconds = String(seconds)
      block.dataset.language = language
      block.dataset.state = 'recorded'
      withExtra(block, extra)
      if (imported !== undefined) {
        // `source` is what asks for the voices to be separated when it is
        // transcribed, and `origin` is the phone's own filename, kept so the
        // block can be matched to the file it came from.
        block.dataset.source = 'import'
        block.dataset.origin = imported.origin
      }
      const last = placeRecording(root, block)
      if (last) {
        // Somewhere to type, but only when the block is the end of the note -
        // otherwise this is a blank line shoved above whatever was already there.
        const after = document.createElement('p')
        after.appendChild(document.createElement('br'))
        root.appendChild(after)
      }
      applyRecordingBlocks(root)
      onBodyInput()
      onAudioChanged()
      /*
       * Scroll it into view, minimally.
       *
       * At the end of the note the block appeared next to where you had been
       * typing, so stopping showed you the result. At the top it can be off
       * screen, and the block is the only place the offers to transcribe or to
       * cut live - a control that appears where you cannot see it is a control
       * you do not know you have. `nearest` does nothing when it is already
       * visible, so this does not yank the view around for its own sake.
       */
      block.scrollIntoView({ block: 'nearest' })

      // A phone in a room has no call to end: its file is the meeting as it
      // was recorded, and the dead-air search would only find a quiet room.
      // Nor has a saved listening buffer: an hour of mostly quiet room with a
      // call somewhere in it would read as a call that ended at minute five.
      if (imported !== undefined || extra?.source === 'listening') {
        return block
      }

      /*
       * Ask the file whether the call ended before the recording did.
       *
       * After the block is in the note rather than before, because the answer is
       * an offer on it and the block should not wait on a scan of two hundred
       * megabytes to appear. It takes a fraction of a second and it may equally
       * find nothing, which is the ordinary case.
       */
      void window.nib
        .recordingCallEnd(path)
        .then((found) => {
          if (found === null || !root.isConnected || !root.contains(block)) {
            return
          }
          block.dataset.callEnd = String(found.endsAt)
          applyRecordingBlocks(root)
          onBodyInput()
        })
        .catch(() => undefined)
      return block
    },
    [onBodyInput, onAudioChanged]
  )

  /*
   * A finished recording, put into the note it belongs to.
   *
   * On screen when that note is the one open, which is the case `insertRecordingBlock`
   * was written for. Otherwise into the note's file: read, placed by the same
   * rule, written back - the shape the transcription and the move already use for
   * a note that is no longer in the body. A note deleted meanwhile has nowhere to
   * take it, so the open note does, rather than the meeting going nowhere.
   */
  const indexRef = useRef(index)
  indexRef.current = index
  const landRecording = useCallback(
    async (owner: string, path: string, seconds: number, language: Language, extra?: RecordingExtra): Promise<void> => {
      const meta = indexRef.current.categories
        .flatMap((category) => category.notes)
        .find((candidate) => candidate.id === owner)
      if (meta === undefined) {
        /*
         * The note was deleted while it was being recorded into. The open note
         * takes the meeting - but the file is renamed to it first, or the
         * startup sweep, which goes by the id in the filename, would delete the
         * audio of a block that is still there.
         */
        const here = shownId.current
        if (here === null) {
          return
        }
        const renamed = (await window.nib.moveRecording(path, here)) ?? path
        if (shownId.current === here) {
          insertRecordingBlock(renamed, seconds, language, undefined, extra)
        }
        return
      }
      if (shownId.current === owner) {
        insertRecordingBlock(path, seconds, language, undefined, extra)
        return
      }
      const doc = (await window.nib.readNote(owner)) ?? {
        id: meta.id,
        categoryId: meta.categoryId,
        subId: meta.subId,
        title: meta.title,
        html: '',
        created: meta.created,
        edited: meta.edited
      }
      const holder = document.createElement('div')
      holder.innerHTML = sanitizeHtml(doc.html)
      const block = document.createElement('div')
      block.dataset.recording = path
      block.dataset.seconds = String(seconds)
      block.dataset.language = language
      block.dataset.state = 'recorded'
      withExtra(block, extra)
      if (placeRecording(holder, block)) {
        const after = document.createElement('p')
        after.appendChild(document.createElement('br'))
        holder.appendChild(after)
      }
      applyRecordingBlocks(holder)
      const html = holder.innerHTML
      const edited = await window.nib.writeNote({ ...doc, html })
      onSaved(owner, { edited, preview: buildPreview(html) })
      onAudioChanged()
      /*
       * Opened while the file was being written: the body may hold what was read
       * before the write, and its next save would take the block back out. Put
       * it in there too - `placeRecording` and the check make it the same one.
       */
      const live = bodyRef.current
      if (
        shownId.current === owner &&
        live !== null &&
        !Array.from(live.querySelectorAll<HTMLElement>('[data-recording]')).some(
          (candidate) => candidate.dataset.recording === path
        )
      ) {
        insertRecordingBlock(path, seconds, language, undefined, extra)
      }
    },
    [insertRecordingBlock, onSaved, onAudioChanged]
  )

  /** Stop, from the bar's button or from Ctrl+Alt+,, and file what was recorded. */
  const recordingRef = useRef(recording)
  recordingRef.current = recording
  /** A start from the hotkey still waiting on the devices - a second must not begin. */
  const startingRef = useRef(false)
  const stopRecordingNow = useCallback(async (): Promise<{ ok: boolean; error?: string }> => {
    const live = recordingRef.current
    if (live === null) {
      return { ok: false, error: 'Nothing is recording.' }
    }
    recordingRef.current = null
    setRecording(null)
    const done = await live.recorder.stop()
    if (done !== null) {
      await landRecording(live.noteId, done.path, done.seconds, live.language, {
        bookmarks: live.recorder.bookmarks()
      })
      // Saved now rather than after the typing debounce: a stop can be the last
      // thing before the window closes (see `stopBeforeClosing`), and the block
      // is the only thing pointing at the audio.
      if (shownId.current === live.noteId) {
        await save()
      }
    }
    return { ok: true }
  }, [landRecording, save])

  /*
   * The hotkey's way in. Filled on every render so it always closes over the
   * current functions; the caller holds the ref, not a copy.
   */
  if (recordingControl !== undefined) {
    recordingControl.current = {
      start: async (noteId, language, lead = 0) => {
        if (recordingRef.current !== null || startingRef.current) {
          return { ok: false, error: 'Already recording.' }
        }
        startingRef.current = true
        try {
          const recorder = await startRecording(noteId, lead)
          const live = { recorder, language, noteId }
          recordingRef.current = live
          setPanel(false)
          setImporting(false)
          setRecording(live)
          return { ok: true }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        } finally {
          startingRef.current = false
        }
      },
      stop: stopRecordingNow,
      recordingNoteId: () => recordingRef.current?.noteId ?? null,
      bookmark: () => {
        const live = recordingRef.current
        if (live === null) {
          return false
        }
        live.recorder.bookmark()
        return true
      },
      saveListening: async (noteId, language, onProgress) => {
        /*
         * Everything the buffer holds, taken out of it in one tick - the buffer
         * goes on listening from empty - then decoded into an ordinary
         * recording file and filed like one. See lib/replay.ts.
         */
        const store = await takeListening()
        if (store === null) {
          return { ok: false, error: 'Nib is not listening.' }
        }
        if (store.seconds() < 1) {
          return { ok: false, error: 'Nothing has been heard yet.' }
        }
        const bookmarks = store.bookmarkSeconds()
        const path = await window.nib.replay.open(noteId)
        let done: { path: string; seconds: number; bytes: number } | null = null
        let failed: string | null = null
        try {
          await decodeStore(
            store,
            (frames) => window.nib.replay.chunk(path, new Uint8Array(frames.buffer, frames.byteOffset, frames.byteLength)),
            onProgress
          )
        } catch (error) {
          // What was decoded before the failure is still filed below: the
          // buffer has been taken, and part of it beats none of it.
          failed = error instanceof Error ? error.message : String(error)
          console.error('[nib] the listening buffer could not be decoded whole', error)
        } finally {
          // Closed whatever happened, so the header is patched on what did get written.
          done = await window.nib.replay.close(path).catch(() => null)
        }
        if (done === null || done.seconds < 1) {
          await window.nib.deleteRecording(path).catch(() => undefined)
          return { ok: false, error: failed ?? 'The saved audio could not be written.' }
        }
        const written = done
        const extra: RecordingExtra = { bookmarks, source: 'listening' }
        await landRecording(noteId, written.path, written.seconds, language, extra)
        if (shownId.current === noteId) {
          await save()
        }
        /*
         * Transcribed at once - that is what saving is for. On the block on
         * screen when the note is open; otherwise from a detached copy of it,
         * and the words are written into the note's file when they come.
         */
        const live = bodyRef.current
        const onScreen =
          live === null || shownId.current !== noteId
            ? undefined
            : Array.from(live.querySelectorAll<HTMLElement>('[data-recording]')).find(
                (candidate) => candidate.dataset.recording === written.path
              )
        let block = onScreen
        if (block === undefined) {
          block = document.createElement('div')
          block.dataset.recording = written.path
          block.dataset.seconds = String(written.seconds)
          block.dataset.language = language
          block.dataset.state = 'recorded'
          withExtra(block, extra)
        }
        void transcribeBlock(block, noteId)
        return { ok: true, seconds: written.seconds, ...(failed === null ? {} : { partial: failed }) }
      }
    }
  }

  /**
   * Turn a recording into text, in place.
   *
   * The block reports its own progress rather than a dialog appearing: the work
   * belongs to that recording, and a modal over the whole note would stop you
   * writing for the several minutes this takes.
   *
   * The audio is deleted the moment the transcript is in the note. That is the
   * policy the feature was designed around - an hour of a colleague's voice is the
   * most sensitive thing this app would ever hold, and the words are what the note
   * is for.
   */
  /*
   * Nothing deletes a transcript without asking.
   *
   * `beforeinput` is the only place the browser says which range an edit is about
   * to remove - `getTargetRanges()` - so it catches Backspace, Delete, cut and a
   * drag alike, where guessing from the caret's siblings caught none of them: an
   * empty paragraph sits between the block and the text below it, so the sibling
   * check looked at the wrong element and the transcript went anyway.
   *
   * A transcript cannot be typed again and its audio is deleted the moment the
   * words are in the note, so this is the one block in the editor that gets a
   * confirmation. Answering it removes the block, and Ctrl+Z brings it back.
   */
  useEffect(() => {
    const body = bodyRef.current
    if (body === null) {
      return
    }
    const onBeforeInput = (event: InputEvent): void => {
      if (!event.inputType.startsWith('delete')) {
        return
      }
      const targets = event.getTargetRanges()
      if (targets.length === 0) {
        return
      }
      const range = document.createRange()
      range.setStart(targets[0].startContainer, targets[0].startOffset)
      range.setEnd(targets[0].endContainer, targets[0].endOffset)
      const hit = Array.from(body.querySelectorAll<HTMLElement>('[data-transcript]')).find(
        (block) => range.intersectsNode(block)
      )
      if (hit !== undefined) {
        event.preventDefault()
        setPendingDrop(hit)
      }
    }
    body.addEventListener('beforeinput', onBeforeInput)
    return () => body.removeEventListener('beforeinput', onBeforeInput)
    // Re-attached when the note changes: on the first mount there is no note
    // open, `bodyRef` is still null, and an effect that only ran then would have
    // attached nothing at all - which is exactly how this was missed the first
    // time it was written.
  }, [note])

  /*
   * Say which recordings have lost their audio, before anything is clicked.
   *
   * The audio is kept until it is discarded on purpose, but a block can still
   * outlive its file: discarded here, cleared by the startup sweep because its
   * note was thrown away, or - for every note made before this - deleted the
   * moment it was transcribed. Left alone the block still offers to transcribe,
   * and clicking it reached whisper, which answers a missing file by printing its
   * entire usage text into the note. One question per block on load is cheaper
   * than that, and honest.
   *
   * `transcribed` is checked too, and that is what migrates the old notes: their
   * audio is long gone, so they load as `lost` rather than claiming it is still
   * here and offering a second run that could never happen.
   */
  const markLostRecordings = useCallback(async (root: HTMLElement): Promise<void> => {
    const blocks = Array.from(root.querySelectorAll<HTMLElement>('[data-recording]')).filter(
      (block) => {
        const state = block.dataset.state ?? 'recorded'
        return state === 'recorded' || state === 'failed' || state === 'transcribed'
      }
    )
    let lost = false
    for (const block of blocks) {
      const path = block.dataset.recording
      if (path === undefined || (await window.nib.recordingExists(path))) {
        continue
      }
      block.dataset.state = 'lost'
      lost = true
    }
    if (lost) {
      applyRecordingBlocks(root)
    }
  }, [])

  /**
   * What to call the two sides of a recording.
   *
   * The far side is named after the folder the note sits in, because that is the
   * filing the person already did: a 1-1 lives under the person it is with, and
   * Tend binds those folders to people for exactly this reason. A note that sits
   * loose in a category has no such answer and gets "Dem", which is true.
   *
   * Not a guess at a voice. The label says which side of the call spoke, and the
   * name is only what this notebook calls that side - which is why getting it
   * from the filing is honest and getting it from the words would not be.
   */
  const speakerNames = useCallback((noteId?: string | null): { mine: string; theirs: string } => {
    // The note being transcribed, which is not always the one open.
    const owner =
      index.categories.flatMap((category) => category.notes).find((candidate) => candidate.id === noteId) ?? note
    const sub = index.categories
      .find((category) => category.id === owner?.categoryId)
      ?.subs.find((candidate) => candidate.id === owner?.subId)
    const theirs = sub?.name.trim() ?? ''
    return { mine: 'Jag', theirs: theirs.length > 0 ? theirs : 'Dem' }
  }, [index, note])

  /*
   * `owner` is for a recording whose note may not be the one on screen - a
   * saved listening buffer, transcribed the moment it is filed. The block is
   * then a detached element carrying the recording's attributes: everything
   * below already finds the live block by path, or patches the note's file when
   * there is none on screen, so a detached one is only where the start reads
   * the attributes from.
   */
  const transcribeBlock = useCallback(
    async (block: HTMLElement, owner?: string) => {
      const root = bodyRef.current
      const path = block.dataset.recording
      // With an owner no note need be open at all: the words go to its file.
      if ((root === null && owner === undefined) || path === undefined || block.dataset.state === 'working') {
        return
      }
      /*
       * One whisper per file, and this is the guard that holds.
       *
       * `data-state` cannot do it: it lives on a block that a note switch throws
       * away, so coming back to a note reloaded from disk offers the transcribe
       * click again and a second process starts on audio already being read. Two
       * of those and the third attempt dies of GPU memory. This ref outlives the
       * element, which is the whole point.
       */
      if (transcribing.current.has(path)) {
        return
      }
      /*
       * Which note this belongs to, captured now.
       *
       * The words arrive minutes later, and by then the open note may be another
       * one entirely. Everything after the await is decided against this id
       * rather than against whatever is on screen.
       */
      const noteId = owner ?? loadedId.current
      const language = block.dataset.language === 'en' ? 'en' : 'sv'
      // What a new recording is labelled with next time - see lib/language.ts.
      rememberLanguage(language)
      const seconds = Number(block.dataset.seconds ?? 0)
      /*
       * One microphone, so the voices are separated after the words. Only for
       * an imported recording: Nib's own are labelled by channel, and that is
       * left exactly as it was. Names already given in an earlier transcript of
       * the same audio are carried over by voice number.
       */
      const voices = block.dataset.source === 'import'
      const earlier = root !== null && noteId === loadedId.current ? transcriptForRecording(root, path) : null
      const names = earlier === null ? {} : voiceNames(earlier)
      // The bookmarks dropped while it was recorded or listened to - Ctrl+Alt+B.
      const bookmarks = (block.dataset.bookmarks ?? '')
        .split(',')
        .filter((at) => at.trim().length > 0)
        .map(Number)
        .filter((at) => Number.isFinite(at))

      const status = await window.nib.transcribeStatus(language)
      if (!status.ready) {
        block.dataset.state = 'failed'
        block.textContent = `Recording · could not transcribe: ${status.why ?? 'the engine is not installed'}`
        return
      }

      transcribing.current.add(path)
      block.dataset.state = 'working'
      if (root !== null) {
        applyRecordingBlocks(root)
      }
      /*
       * Progress is written to whichever block is on screen for this audio, not
       * to the one captured above.
       *
       * The captured element is detached by a note switch, so the percentages
       * were going to a node with no parent - which is why switching away and
       * back showed a block that had apparently done nothing for ten minutes.
       * Looked up per tick because the element is replaced on every reload.
       */
      const showProgress = (text: string): void => {
        progressShown.current.set(path, text)
        const live = bodyRef.current
        if (live === null || loadedId.current !== noteId) {
          return
        }
        const showing = Array.from(live.querySelectorAll<HTMLElement>('[data-recording]')).find(
          (candidate) => candidate.dataset.recording === path
        )
        if (showing !== undefined) {
          showing.dataset.state = 'working'
          showing.textContent = text
        }
      }
      const kind = voices ? 'Imported recording' : block.dataset.source === 'listening' ? 'Saved listening' : 'Recording'
      const stopProgress = window.nib.onTranscribeProgress((fraction) =>
        showProgress(`${kind} · transcribing… ${Math.round(fraction * 100)}%`)
      )
      /*
       * A transcript into the note: on screen when the note is open, on disk
       * when it is not.
       *
       * The block captured at the start is not where it goes: switching notes
       * replaces the body's contents, so by now it may be a parentless node, and
       * `after()` on one of those is a no-op that reports nothing. So the block
       * is looked up again, and the note it belongs to decides the path.
       *
       * Off screen is the case that used to lose a whole transcription in
       * silence, and it is not an edge: the reason to start one is to get on
       * with the next note. Read immediately before writing rather than from
       * anything cached, so a sticky window editing the same note is the one
       * that loses a race here - and it loses a paragraph, not a meeting.
       *
       * Calls are chained, so the labelled transcript never lands on disk ahead
       * of the words it replaces.
       */
      const put = async (html: string, blockData: Record<string, string>, early: boolean): Promise<void> => {
        const holder = document.createElement('div')
        holder.innerHTML = html
        const transcript = holder.firstElementChild
        if (transcript === null) {
          return
        }
        const live = bodyRef.current
        const onScreen =
          live === null || loadedId.current !== noteId
            ? undefined
            : Array.from(live.querySelectorAll<HTMLElement>('[data-recording]')).find(
                (candidate) => candidate.dataset.recording === path
              )
        if (live !== null && onScreen !== undefined) {
          putTranscript(live, onScreen, transcript, blockData, early)
          applyRecordingBlocks(live)
          applyTranscriptBlocks(live)
          if (early) {
            // Still running: the block keeps saying what is still coming.
            onScreen.dataset.state = 'working'
            onScreen.textContent = progressShown.current.get(path) ?? onScreen.textContent
          }
          onBodyInput()
          return
        }
        if (noteId === null) {
          return
        }
        const doc = await window.nib.readNote(noteId)
        if (doc === null) {
          return
        }
        const patched = withTranscript(doc.html, path, holder.innerHTML, blockData, early)
        if (patched === null) {
          // The recording block is gone - deleted while whisper was running.
          // Nowhere to put the words, and inventing somewhere is worse.
          return
        }
        const edited = await window.nib.writeNote({ ...doc, html: patched.html })
        /*
         * And the card, which the index owns.
         *
         * `note:write` only writes the note file. Without this the list keeps
         * yesterday's preview and edit time for a note that just gained nine
         * thousand words, and nothing says the transcription ever finished.
         */
        onSaved(noteId, {
          title: doc.title,
          preview: buildPreview(patched.html),
          edited,
          hasImage: bodyHasImage(patched.html),
          hasDrawing: bodyHasDrawing(patched.html),
          alerts: extractAlerts(patched.html),
          links: extractLinks(patched.html)
        })
      }
      let writing: Promise<void> = Promise.resolve()

      /*
       * The words, ahead of their labels - see src/main/transcription.ts.
       *
       * In the note the moment whisper has them, labelled by what is known at
       * once: the two sides of a call, or nothing for one microphone. The block
       * says what is still coming and roughly how long, counting down, and says
       * so when the estimate is overrun rather than sitting on "1 min".
       */
      let countdown: ReturnType<typeof setInterval> | undefined
      const stopWords = window.nib.onTranscribeWords((words) => {
        if (words.path !== path) {
          return
        }
        const from = Date.now()
        const say = (): void => {
          const left = words.left - (Date.now() - from) / 1000
          const when =
            left >= 90 ? `~${Math.round(left / 60)} min` : left > 0 ? 'about a minute' : 'taking longer than estimated'
          showProgress(`${kind} · words ready, speakers still being separated (${when})`)
        }
        say()
        countdown = setInterval(say, 15000)
        const html = transcriptHtml(words.segments, Math.max(1, Math.round(seconds / 60)), speakerNames(noteId), undefined, bookmarks)
        writing = writing
          .then(() => put(html, {}, true))
          .catch((error: unknown) => console.error('[nib] the words could not go ahead', error))
      })
      const stopListening = (): void => {
        stopProgress()
        stopWords()
        clearInterval(countdown)
      }

      try {
        const result = await window.nib.transcribe({ path, language, seconds, voices })
        stopListening()

        const html = transcriptHtml(
          result.segments,
          Math.max(1, Math.round(seconds / 60)),
          speakerNames(noteId),
          result.voices === undefined ? undefined : { count: result.voices.count, names },
          bookmarks
        )
        /*
         * What became of the voices, for the block to say. Stored as attributes
         * so a reload says it too, and set the same way on both paths.
         */
        const blockData: Record<string, string> = {
          ...(result.voices === undefined
            ? {}
            : result.voices.count >= 2
              ? { voices: String(result.voices.count) }
              : { voices: String(result.voices.count), voicesWhy: result.voices.why ?? 'only one voice was heard' }),
          // Always set, empty when the voices were used, so a run that worked
          // clears the reason an earlier run left - see applyRecordingBlocks.
          callWhy: result.call?.why ?? ''
        }
        writing = writing.then(() => put(html, blockData, false))
        await writing

        /*
         * The audio stays on disk.
         *
         * It used to be deleted right here, the moment the words were in the note.
         * That read as tidy and made every mistake permanent: the first real
         * meeting came back about nine tenths right, names mangled, and the file
         * was already gone - so there was no way to run it again with a better
         * model, or at all. It is discarded from the block instead, once the
         * transcript has been read and believed.
         */
      } catch (error) {
        stopListening()
        const why = error instanceof Error ? error.message : String(error)

        /*
         * The failure has to be shown on the block that is on screen, for the
         * same reason the transcript does. Written on the captured element it
         * went nowhere, and a run that failed after a note switch looked like a
         * run still going - which is how somebody clicks transcribe again and
         * starts the pile-up that caused the failure in the first place.
         *
         * When the note is elsewhere the failure is dropped rather than written
         * to disk. `working` was never saved, so the block is already back to
         * offering the click; saving `failed` into a note nobody is looking at
         * would replace that offer with a stale complaint.
         */
        const live = bodyRef.current
        const onScreen =
          live === null || loadedId.current !== noteId
            ? undefined
            : Array.from(live.querySelectorAll<HTMLElement>('[data-recording]')).find(
                (candidate) => candidate.dataset.recording === path
              )
        if (live === null || onScreen === undefined) {
          return
        }

        // A missing file is not a failure to retry - the audio is not coming
        // back, and a block that keeps saying "click to transcribe" is a lie.
        if (why.includes('the audio file is gone')) {
          onScreen.dataset.state = 'lost'
          applyRecordingBlocks(live)
          return
        }
        onScreen.dataset.state = 'failed'
        onScreen.textContent = `Recording · transcription failed: ${why}`
      } finally {
        // Whatever happened, this file is no longer in whisper's hands - so the
        // next click is allowed to try again.
        transcribing.current.delete(path)
        progressShown.current.delete(path)
      }
    },
    [onBodyInput, onSaved, speakerNames]
  )

  /**
   * Throw the audio away, on purpose.
   *
   * The block stays and becomes `lost`, which is exactly what a note from before
   * the audio was kept looks like: it still marks where the meeting was and no
   * longer offers what it cannot do. Ctrl+Z does not bring this back - the file
   * leaves the disk, not the document - which is why it is the one control here
   * that asks first.
   */
  const discardAudio = useCallback(
    async (block: HTMLElement): Promise<void> => {
      const root = bodyRef.current
      const path = block.dataset.recording
      if (root === null || path === undefined) {
        return
      }
      await window.nib.deleteRecording(path)
      block.dataset.state = 'lost'
      applyRecordingBlocks(root)
      onBodyInput()
      onAudioChanged()
    },
    [onBodyInput, onAudioChanged]
  )

  /**
   * Cut the recording back to where the call ended, transcript and all.
   *
   * Both halves or neither: shortening the audio and leaving the words that came
   * after it would leave the note claiming a conversation the file no longer
   * holds, and that is worse than either mistake alone. The lines go by their own
   * timestamps, which every transcript in the notebook already carries.
   *
   * The audio goes first. If the trim fails there is nothing to undo in the note;
   * if the note update failed after a successful trim the worst case is a
   * transcript longer than its audio, which the next run puts right.
   */
  const trimToCallEnd = useCallback(
    async (block: HTMLElement): Promise<void> => {
      const root = bodyRef.current
      const path = block.dataset.recording
      const endsAt = Number(block.dataset.callEnd ?? '')
      if (root === null || path === undefined || !Number.isFinite(endsAt) || endsAt <= 0) {
        return
      }
      try {
        const done = await window.nib.trimRecording(path, endsAt)
        block.dataset.seconds = String(done.seconds)
        block.removeAttribute('data-call-end')

        const transcript = transcriptForRecording(root, path)
        if (transcript !== null) {
          for (const line of Array.from(transcript.querySelectorAll<HTMLElement>('p'))) {
            const at = lineSeconds(line)
            if (at !== null && at > done.seconds) {
              line.remove()
            }
          }
          // The summary line counts what is there, so it has to be counted again.
          const label = transcript.querySelector('summary')?.firstChild ?? null
          if (label !== null && label.nodeType === Node.TEXT_NODE) {
            const left = transcript.querySelectorAll('p').length
            label.textContent = `Transkript · ${Math.max(1, Math.round(done.seconds / 60))} min · ${left} avsnitt`
          }
        }
        applyRecordingBlocks(root)
        applyTranscriptBlocks(root)
        applyTimeMarks(root)
        onBodyInput()
        // A trim makes the file smaller, so the number on the card is now wrong.
        onAudioChanged()
      } catch (error) {
        block.dataset.state = 'failed'
        block.textContent = `Recording · could not trim: ${
          error instanceof Error ? error.message : String(error)
        }`
      }
    },
    [onBodyInput, onAudioChanged]
  )

  /**
   * Pin the line being written to the minute it is being written in.
   *
   * The line the caret is already in, rather than a new one inserted below it.
   * You press this in the middle of typing "kolla varfor Q3 sag ut sa" and the
   * sentence keeps going - a button that moved the caret into a fresh block would
   * be a button you stop using in the third meeting.
   *
   * Pressing it again on the same line takes the mark off. There is no other way
   * to correct marking the wrong line, and the alternative - a mark you cannot
   * remove - is worse than no mark.
   */
  const markMoment = useCallback(() => {
    const root = bodyRef.current
    const live = recording
    if (root === null || live === null) {
      return
    }
    withSelection(() => {
      const block = blockAtSelection(root)
      // Not inside something this app generated. A timestamp on a transcript
      // line means nothing - it already has one - and one on a summary line
      // would point into the recording from the wrong end of the note.
      if (block === null || block.closest('[data-transcript], [data-recording], [data-summary]') !== null) {
        return
      }
      if (block.dataset.at !== undefined) {
        delete block.dataset.at
        delete block.dataset.rec
      } else {
        block.dataset.at = String(live.recorder.seconds())
        block.dataset.rec = live.recorder.path
      }
      applyTimeMarks(root)
      onBodyInput()
    })
  }, [onBodyInput, recording, withSelection])

  /**
   * Go from a moment to the words that were being said at it.
   *
   * The transcript is opened on the way, because a moment that scrolls a folded
   * block into view has done nothing. The line is highlighted for a second and a
   * half rather than left marked: it answers "what was said here", and a
   * transcript that accumulates highlights stops answering it.
   */
  const jumpToMoment = useCallback((owner: HTMLElement) => {
    const root = bodyRef.current
    if (root === null) {
      return
    }
    const at = Number(owner.dataset.at)
    if (!Number.isFinite(at)) {
      return
    }
    const transcript = transcriptForRecording(root, owner.dataset.rec)
    if (transcript === null) {
      // Nothing to jump to yet: the recording has not been turned into text, or
      // the note holds several and this mark cannot say which. Doing nothing is
      // the honest answer - scrolling somewhere arbitrary would not be.
      return
    }
    if (transcript instanceof HTMLDetailsElement) {
      transcript.open = true
    }
    const line = transcriptLineAt(transcript, at)
    ;(line ?? transcript).scrollIntoView({ block: 'center', behavior: 'smooth' })
    if (line !== null) {
      line.classList.add('is-moment')
      window.setTimeout(() => line.classList.remove('is-moment'), 1500)
    }
  }, [])

  /**
   * Give this recording, and everything that belongs to it, to another note.
   *
   * ## Why this is not a cut and a paste
   *
   * It is what was asked for, and the clipboard cannot carry it. Chromium's
   * paste path sanitises what it inserts and strips the data attributes off it -
   * measured in this app once already, when a colour span arrived as an inline
   * style - so a transcript pasted that way would land as ordinary markup with
   * no `data-transcript`: no fold, no delete guard, and no pairing with the
   * block it came out of. The audio would be worse off still, since the path
   * that ties a block to its file is an attribute too.
   *
   * And a cut leaves the only copy of a transcript in volatile memory between
   * two clicks. This app already refuses to delete one without asking; holding
   * it in nothing but a variable while you go and find the other note is the
   * same risk with none of the asking.
   *
   * ## The order, which is the safety
   *
   * The other note is written FIRST and this one is edited only once that
   * write has come back. A failure anywhere leaves the recording exactly where
   * it was, which is recoverable; the other order loses a meeting.
   *
   * The audio file is renamed before either, because its name is the only record
   * of which note owns it - see `moveRecording`. Left alone, the recording keeps
   * playing right up until the note it was made in is deleted and the startup
   * sweep takes the file out from under the note now using it.
   */
  const moveRecordingTo = useCallback(
    async (block: HTMLElement, target: NoteChoice) => {
      const root = bodyRef.current
      if (root === null || note === null || target.note.id === note.id) {
        return
      }
      const parts = recordingParts(root, block)

      /*
       * The file first, and the new path written onto the copies that travel.
       *
       * `data-rec` on a moment is the same path, so the marks are re-pointed
       * too - otherwise the screenshot arrives in the other note still naming a
       * file that no longer exists, and nothing there would pair it with the
       * recording sitting beside it.
       */
      const path = block.dataset.recording ?? ''
      const renamed =
        path.length > 0 ? await window.nib.moveRecording(path, target.note.id) : null

      const holder = document.createElement('div')
      for (const part of parts) {
        const copy = part.cloneNode(true) as HTMLElement
        if (renamed !== null) {
          if (copy.dataset.recording === path) {
            copy.dataset.recording = renamed
          }
          if (copy.dataset.rec === path) {
            copy.dataset.rec = renamed
          }
          for (const mark of copy.querySelectorAll<HTMLElement>('[data-rec]')) {
            if (mark.dataset.rec === path) {
              mark.dataset.rec = renamed
            }
          }
        }
        holder.appendChild(copy)
      }

      /*
       * A note with no file yet is empty, not missing.
       *
       * `addNote` writes the index row and nothing else - the body file appears
       * on the first save - so a note you made and have not typed in reads back
       * as null. That is the note you most often want to move a recording INTO:
       * you notice the mistake, make the right note, and come back for the
       * meeting. Refusing there, which is what the first version did, refused
       * exactly the case this feature was built for.
       */
      const doc = (await window.nib.readNote(target.note.id)) ?? {
        id: target.note.id,
        categoryId: target.note.categoryId,
        subId: target.note.subId,
        title: target.note.title,
        html: '',
        created: target.note.created,
        edited: target.note.edited
      }
      const patched = withMovedRecording(doc.html, holder.innerHTML)
      const edited = await window.nib.writeNote({ ...doc, html: patched.html })
      onSaved(target.note.id, { edited, preview: buildPreview(patched.html) })

      /*
       * And only now is it taken out of this note.
       *
       * Looked up again rather than trusted: the write took a moment, and a
       * different note may be in the body by the time it came back. If it is,
       * this note is patched on disk instead - the same shape the transcription
       * path uses, and for the same reason.
       */
      const live = bodyRef.current
      if (live !== null && loadedId.current === note.id) {
        for (const part of parts) {
          part.remove()
        }
        applyTimeMarks(live)
        onBodyInput()
      } else {
        const mine = await window.nib.readNote(note.id)
        if (mine !== null) {
          const without = withoutRecording(mine.html, path)
          const stamp = await window.nib.writeNote({ ...mine, html: without.html })
          onSaved(note.id, { edited: stamp, preview: buildPreview(without.html) })
        }
      }

      /*
       * Named rather than counted.
       *
       * "and 2 more" is not a receipt - two more of what, and would you have
       * noticed if it had said one? The transcript and the marked moments are
       * the two things somebody would check for, so they are the two things it
       * says went.
       */
      onAudioChanged()
      setMoved({
        noteId: target.note.id,
        title: target.note.title.length > 0 ? target.note.title : 'Untitled',
        /*
         * Asked of the top-level block rather than of the element itself.
         *
         * A note written before `details` was recognised as a block can still
         * have its transcript inside a paragraph in memory, and `hasAttribute`
         * on the wrapper answers no about a transcript that is right there.
         */
        transcript: parts.some(
          (part) => part.hasAttribute('data-transcript') || part.querySelector('[data-transcript]') !== null
        ),
        marks: parts.filter(
          (part) => part.hasAttribute('data-at') || part.querySelector('[data-at]') !== null
        ).length
      })
    },
    [note, onBodyInput, onSaved, onAudioChanged]
  )

  /**
   * Ask for the summary. The one thing here that costs anything.
   *
   * Everything it needs is already in the note: the transcript, and whatever was
   * typed during the meeting. The previous meeting with the same person is
   * fetched too when there is one - that is where the most useful line in the
   * answer comes from, and no transcription service can produce it, because it
   * has never seen your other notes.
   *
   * The result goes at the TOP. A summary under nine thousand words of transcript
   * is a summary nobody reads.
   */
  /**
   * What this note looks like it was, from its title and its tags.
   *
   * Recomputed rather than stored, so renaming a note changes what the panel
   * offers. The tag is the strong half of it - the 1-1 template stamps one -
   * and the title is the guess.
   */
  const guessed = useMemo(
    () => {
      if (note === null) {
        return 'check-in'
      }
      // The folder it is filed in, which is what says a conversation was with
      // the user's own manager - see `guessConversation`.
      const category = index.categories.find((candidate) => candidate.id === note.categoryId)
      const sub = category?.subs.find((candidate) => candidate.id === note.subId)
      return guessConversation(note.title, note.tags, sub?.name ?? category?.name ?? '')
    },
    [note, index]
  )

  // A choice belongs to the note it was made about, so opening another one
  // goes back to that note's own guess rather than inheriting this one.
  useEffect(() => {
    setConversation(null)
  }, [note?.id])

  const summarise = useCallback(
    async (source: SummarySource, model: string, conversationKind: ConversationKind) => {
    const root = bodyRef.current
    if (root === null || note === null || summarising) {
      return
    }
    /*
     * Every transcript, not the first.
     *
     * `querySelector` returns one element, and the first version used it - so a
     * note holding two recordings, which is a meeting stopped and restarted or
     * two calls in an afternoon, was summarised from half its own contents with
     * nothing to say so.
     */
    const transcripts = Array.from(root.querySelectorAll<HTMLElement>('[data-transcript]'))
    if (source === 'transcripts' && transcripts.length === 0) {
      return
    }

    /*
     * Which note asked for this, captured before anything is awaited.
     *
     * `root` is not that answer and this is where the worst bug of the day came
     * from: the editor reuses ONE contenteditable for every note, so a reference
     * to it taken now stays valid and quietly starts pointing at whichever note
     * is open when the model replies - minutes later. A summary of one 1-1 was
     * pasted at the top of another's, and saved there.
     *
     * The id is the only thing that still means this note afterwards.
     */
    const noteId = note.id

    setSummarising(true)
    try {
      /*
       * The last note about the same person, before this one.
       *
       * Same folder, older, and not this note - which is as close to "the
       * previous 1-1" as the notebook can answer without guessing. Its body is
       * read rather than its preview: the preview is two lines and the question
       * is what was promised.
       */
      /*
       * And only when the conversation is one that HAS a last time.
       *
       * Not fetched at all otherwise, which is the point: a file read saved is
       * the small half, and the large half is that a check-in cannot be
       * compared against a note it was never given.
       */
      const kind = conversationOf(conversationKind)
      const siblings = kind.lastTime
        ? index.categories
            .find((category) => category.id === note.categoryId)
            ?.notes.filter(
              (candidate) =>
                candidate.subId === note.subId &&
                candidate.id !== note.id &&
                candidate.created < note.created
            )
            .sort((a, b) => b.created - a.created)
        : undefined
      const earlier = siblings?.[0]
      const previous =
        earlier === undefined ? undefined : (await window.nib.readNote(earlier.id))?.html

      const marked = transcriptsWithScreenshots(root)
      const result = await window.nib.summarise({
        kind: source === 'transcripts' ? 'meeting' : 'note',
        conversation: conversationKind,
        /*
         * Several transcripts are one conversation as far as the summary is
         * concerned, in the order they were recorded - and each one carries the
         * moments marked while it ran, threaded in at the line they happened on.
         * A screenshot pasted at eleven minutes is a fact about the meeting that
         * the words themselves do not hold.
         */
        transcript: marked.text,
        /*
         * The screenshots themselves, numbered as the transcript numbers them.
         * Sent as asset URLs: the main process reads the files, so the pictures
         * never pass through here as data.
         */
        screenshots: source === 'transcripts' ? marked.screenshots : undefined,
        notes: source === 'transcripts' ? ownNotes(root) : textWithTasks(root),
        previous: previous === undefined ? undefined : htmlToText(previous, true).slice(0, 8000),
        // Only when the recording actually kept the two sides apart. Absent, the
        // model works out whose promise a line was from the words alone, the way
        // it always has.
        speakers: transcriptSpeakers(root),
        // The names of the voices in a recording made on one microphone - told
        // apart by how they sound, not by which device they came through.
        voices: source === 'transcripts' ? transcriptVoices(root) : undefined,
        /*
         * The questions the note came with, when it came from a template.
         *
         * Only for a meeting. Summarising the whole note instead reads the note's
         * own text as the source, and asking it to answer that text's questions
         * out of that same text is a circle - it would write back what is already
         * on the page. A transcript is a different source, which is the whole
         * reason there is something to fill in.
         */
        prompts: source === 'transcripts' ? notePrompts(root) : undefined,
        language:
          root.querySelector<HTMLElement>('[data-recording]')?.dataset.language === 'en'
            ? 'en'
            : 'sv',
        model
      })

      if (!result.ok || result.value === undefined) {
        setSummaryError(result.reason ?? 'The summary did not come back.')
        setSummaryRetry(result.signedOut === true ? { noteId, source, model, conversationKind } : null)
        return
      }
      setSummaryRetry(null)

      const provenance = {
        model: result.model ?? model,
        costUsd: result.costUsd ?? null,
        // What it was told this was, recorded in the note. A summary missing a
        // section looks the same whether nothing was found or nothing was asked.
        conversation: source === 'transcripts' ? kind.label : undefined
      }

      /*
       * Whether the note that asked for this is still the one on screen.
       *
       * Not `root !== null`, which was the old test and is always true - the body
       * element outlives every note in it. `loadedId` is what the body is
       * actually holding, so comparing it with the id captured before the call is
       * the only question worth asking.
       */
      const live = bodyRef.current
      if (live !== null && loadedId.current === noteId) {
        insertSummary(live, provenance, result.value)
        setSummaryError(null)
        onBodyInput()
        return
      }

      /*
       * You changed note while it was thinking, so the note is patched on disk.
       *
       * This is the whole point of the fix and not a rare case: a summary takes
       * long enough that reading another note meanwhile is the obvious thing to
       * do - and it is what the report was. Read immediately before writing, and
       * the index updated too, since `note:write` only writes the file and the
       * card would otherwise show no sign that a summary had arrived.
       */
      const doc = await window.nib.readNote(noteId)
      if (doc === null) {
        return
      }
      const patched = withSummary(doc.html, provenance, result.value)
      const edited = await window.nib.writeNote({ ...doc, html: patched.html })
      onSaved(noteId, {
        title: doc.title,
        preview: buildPreview(patched.html),
        edited,
        hasImage: bodyHasImage(patched.html),
        hasDrawing: bodyHasDrawing(patched.html),
        alerts: extractAlerts(patched.html),
        links: extractLinks(patched.html)
      })
      setSummaryError(null)
    } catch (error) {
      setSummaryError(error instanceof Error ? error.message : String(error))
      setSummaryRetry(null)
    } finally {
      setSummarising(false)
    }
    },
    [index, note, onBodyInput, onSaved, summarising]
  )

  /**
   * Remove a transcript, and keep one step of undo for it.
   *
   * The first attempt went through `execCommand` so the browser's own undo stack
   * would carry it, which is how every other structural edit in this editor stays
   * undoable. Chromium will not do it: `delete`, `forwardDelete`, `cut`,
   * `insertHTML` and `insertText` over a selection spanning a `details` element
   * all report success and leave it exactly where it was. Measured, all five.
   *
   * So the node is taken out by hand and remembered, and Ctrl+Z puts it back -
   * once, and only while nothing else has been typed since. That last condition
   * is what keeps this from hijacking undo: the moment there is a real edit to
   * undo, the browser's stack is the right answer again and this steps aside.
   *
   * A confirmation as well. Undo is for the second after; the dialog is for the
   * second before - and where the audio has been discarded, a transcript exists
   * nowhere else.
   */
  const dropTranscript = useCallback(
    (block: HTMLElement) => {
      const root = bodyRef.current
      if (root === null) {
        return
      }
      undoOutdent.current = null
      undone.current = { node: block, parent: block.parentElement, before: block.nextSibling }
      block.remove()
      setTranscriptCount(root.querySelectorAll('[data-transcript]').length)
      onBodyInput()
    },
    [onBodyInput]
  )

  const insertCanvas = useCallback(() => {
    const root = bodyRef.current
    if (root === null) {
      return
    }
    const id = newId('drw')

    // Built with DOM calls rather than execCommand('insertHTML'). A canvas block
    // is a block element, and insertHTML dropped it when the caret sat inside a
    // paragraph - a div is not valid there, so the browser unwrapped it and left
    // the contents behind. Placing it as a sibling of that paragraph is both
    // valid and predictable.
    const block = document.createElement('div')
    block.className = 'canvas-block'
    block.dataset.canvas = id
    block.contentEditable = 'false'

    // A paragraph after it, so there is somewhere to keep typing.
    const after = document.createElement('p')
    after.appendChild(document.createElement('br'))

    const current = blockAtSelection(root)
    const anchor = current !== null && current.parentElement === root ? current : root.lastElementChild
    if (anchor === null) {
      root.appendChild(block)
    } else {
      anchor.after(block)
    }
    block.after(after)

    // Caret into the new paragraph, so the note is ready to keep writing in.
    const range = document.createRange()
    range.setStart(after, 0)
    range.collapse(true)
    const selection = window.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)

    onBodyInput()
    setOpenDrawingId(id)
  }, [onBodyInput])

  /**
   * Put the rendered drawing into its block once the canvas is closed.
   *
   * An empty drawing takes its block with it: opening a canvas, drawing nothing
   * and closing it should leave the note as it was, not leave a 170px hole in it.
   */
  const onDrawingDone = useCallback(
    ({ drawingId, imageUrl }: { drawingId: string; imageUrl: string }) => {
      setOpenDrawingId(null)
      const root = bodyRef.current
      const block = root?.querySelector(`[data-canvas="${drawingId}"]`)
      if (root === null || block === null || block === undefined) {
        return
      }
      if (imageUrl.length === 0) {
        block.remove()
        void window.nib.deleteDrawing(drawingId)
      } else {
        block.innerHTML = `<img src="${imageUrl}" alt="" />`
      }
      applyCanvasBlocks(root)
      onBodyInput()
    },
    [onBodyInput]
  )

  const onPaste = useCallback(
    (event: React.ClipboardEvent<HTMLDivElement>) => {
      const image = Array.from(event.clipboardData.items).find((item) =>
        item.type.startsWith('image/')
      )
      if (image === undefined) {
        // Plain HTML paste, sanitised rather than trusted - a paste from a browser
        // otherwise brings scripts, inline styles and remote images with it.
        const html = event.clipboardData.getData('text/html')
        if (html.length > 0) {
          event.preventDefault()
          exec('insertHTML', sanitizeHtml(html))
        }
        return
      }
      const file = image.getAsFile()
      if (file === null) {
        return
      }
      event.preventDefault()
      const reader = new FileReader()
      reader.onload = () => {
        void insertImageFromDataUrl(String(reader.result))
      }
      reader.readAsDataURL(file)
    },
    [exec, insertImageFromDataUrl]
  )

  const onDrop = useCallback(
    (event: React.DragEvent<HTMLDivElement>) => {
      const file = Array.from(event.dataTransfer.files).find((f) => f.type.startsWith('image/'))
      if (file === undefined) {
        return
      }
      event.preventDefault()
      const reader = new FileReader()
      reader.onload = () => {
        void insertImageFromDataUrl(String(reader.result))
      }
      reader.readAsDataURL(file)
    },
    [insertImageFromDataUrl]
  )

  const pickImage = useCallback(() => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = 'image/*'
    input.onchange = () => {
      const file = input.files?.[0]
      if (file === undefined) {
        return
      }
      const reader = new FileReader()
      reader.onload = () => {
        void insertImageFromDataUrl(String(reader.result))
      }
      reader.readAsDataURL(file)
    }
    input.click()
  }, [insertImageFromDataUrl])

  /**
   * Resize or remove the selected image.
   *
   * The size goes in `data-w` and is applied as a style. See `applyImageWidths`
   * for why it is stored that way rather than as a width attribute or a style.
   */
  const resizeImage = useCallback(
    (factor: number) => {
      if (selectedImage === null) {
        return
      }
      const next = Math.max(80, Math.min(1600, Math.round(imageWidth(selectedImage) * factor)))
      selectedImage.dataset.w = String(next)
      selectedImage.style.width = `${next}px`
      onBodyInput()
    },
    [onBodyInput, selectedImage]
  )

  /**
   * Open a picture in the viewer.
   *
   * A double-click, or "Enlarge" on the toolbar a click brings up - never the
   * single click. A single click on an image selects it, and the toolbar that
   * appears is the only way to resize or remove it; taking the click for the
   * viewer would either lose that or open an overlay every time someone meant to
   * delete a screenshot. A double-click has no other meaning on an image.
   */
  const openViewer = useCallback((image: HTMLImageElement) => {
    if (bodyRef.current !== null) {
      setViewer(collectImages(bodyRef.current, image))
    }
  }, [])

  const closeViewer = useCallback(() => {
    setViewer(null)
    // Back to the note, so typing carries on where it was.
    bodyRef.current?.focus({ preventScroll: true })
  }, [])

  const removeImage = useCallback(() => {
    selectedImage?.remove()
    setSelectedImage(null)
    onBodyInput()
  }, [onBodyInput, selectedImage])

  /** Take the `/query` back out, then do what was asked. */
  /**
   * A divider, and a paragraph after it.
   *
   * Not `insertHorizontalRule`: that command leaves the next line typed as a
   * bare text node under the body, belonging to no block, and the alert marker,
   * the markdown shortcuts and Tab all work by asking which block the caret is
   * in. The `---` shortcut goes to the same place.
   */
  const addDivider = useCallback(() => {
    const root = bodyRef.current
    if (root === null) {
      return
    }
    withSelection(() => {
      const line = blockAtSelection(root)
      if (line !== null && line !== root) {
        insertDivider(line)
        onBodyInput()
      }
    })
  }, [onBodyInput, withSelection])

  /*
   * A row of two or three columns, put in at the caret.
   *
   * Built with DOM calls and placed as a SIBLING of the block the caret is in,
   * for the reason the drawing block already learned: `insertHTML` unwraps a div
   * that lands inside a paragraph and leaves the contents behind.
   *
   * Never nested. The caret's top-level ancestor is what the row goes after, and
   * inside a column that ancestor is the row itself - so asking for columns from
   * inside a row gives a second row underneath it rather than a grid inside a
   * grid, which is a shape neither the caret nor the flag gutter has an answer
   * for.
   */
  const insertColumns = useCallback(
    (count: number) => {
      const root = bodyRef.current
      if (root === null) {
        return
      }
      withSelection(() => {
        const selection = window.getSelection()
        const range =
          selection !== null && selection.rangeCount > 0 && !selection.isCollapsed
            ? selection.getRangeAt(0)
            : null
        const chosen = range === null ? null : blocksInRange(root, range)
        if (chosen !== null) {
          /*
           * With lines selected, the row is made OF them: the selection goes
           * into the first column and the others start empty, with the caret in
           * the second - which is where the next thing to write goes. Putting an
           * empty row under a selection, as this used to, left the person to
           * cut and paste their own text into the layout they had just asked
           * for.
           */
          const row = columnsRow(count)
          chosen[0].before(row)
          const cells = columnCells(row)
          cells[0].replaceChildren(...chosen)
          const next = row.nextElementSibling
          if (next === null || isSolidBlock(next)) {
            insertLine(root, next)
          }
          if (row.previousElementSibling === null) {
            insertLine(root, row)
          }
          caretInto(cells[1].firstElementChild ?? cells[1], 'start')
          setColumnRow(row)
          onBodyInput()
          return
        }

        const row = columnsRow(count)
        // A paragraph after it, so there is somewhere to keep writing below the
        // row - the last block in a note cannot be one you cannot get past.
        const after = document.createElement('p')
        after.appendChild(document.createElement('br'))

        const current = blockAtSelection(root)
        const anchor = current === null ? root.lastElementChild : topLevel(root, current)
        if (anchor === null) {
          root.appendChild(row)
        } else {
          anchor.after(row)
        }
        row.after(after)
        /*
         * And a line ABOVE it when the row would otherwise start the note.
         *
         * Nothing can be written above a row that is the first block: the caret
         * has no position there, and Enter inside a column makes a line in the
         * column. The arrow keys and a click in the margin both open one now, but
         * a note that starts with a row is the case where that is needed on the
         * very first keystroke, so the line is there from the start.
         */
        if (row.previousElementSibling === null) {
          insertLine(root, row)
        }

        const first = columnCells(row)[0]
        if (first !== undefined) {
          caretIntoCell(first)
        }
        setColumnRow(row)
        onBodyInput()
      })
    },
    [onBodyInput, withSelection]
  )

  /**
   * Change how many columns a row has.
   *
   * Growing adds empty cells on the right. Shrinking moves what is written in the
   * cells being dropped into the last one that stays, rather than deleting it -
   * this is a layout control, and no layout control should be able to throw away
   * a paragraph. Empty lines are not carried over, or going 3 -> 2 -> 3 would
   * leave a drift of blank paragraphs in the second column.
   */
  const setColumns = useCallback(
    (row: HTMLElement, count: number) => {
      const target = Math.min(Math.max(count, COLS_MIN), COLS_MAX)
      while (columnCells(row).length < target) {
        row.appendChild(columnCell())
      }
      const cells = columnCells(row)
      const keep = cells[target - 1]
      for (const cell of cells.slice(target)) {
        for (const node of Array.from(cell.childNodes)) {
          if (isBlankLine(node)) {
            continue
          }
          keep.appendChild(node)
        }
        cell.remove()
      }
      row.dataset.cols = String(target)
      onBodyInput()
    },
    [onBodyInput]
  )

  /** Take a row apart, leaving its lines behind in order. */
  const dropColumns = useCallback(
    (row: HTMLElement) => {
      const first = unwrapColumns(row)
      setColumnRow(null)
      if (first !== null) {
        caretInto(first)
      }
      onBodyInput()
    },
    [onBodyInput]
  )

  /**
   * Colour the selection, or the word the caret is in.
   *
   * The wrappers are built and placed by hand rather than through `insertHTML`,
   * which cannot carry a data attribute into the document - see the note in
   * notes.ts, which is where the DOM work lives. What is left here is the
   * question of WHAT to paint: the selection, or, when there is none, the word
   * the caret is in.
   */
  const paint = useCallback(
    (kind: 'color' | 'tint', name: string) => {
      const root = bodyRef.current
      setPalette(null)
      if (root === null) {
        return
      }
      withSelection(() => {
        const selection = window.getSelection()
        if (selection === null || selection.rangeCount === 0) {
          return
        }
        let range = selection.getRangeAt(0)
        if (!root.contains(range.commonAncestorContainer)) {
          return
        }
        if (range.collapsed) {
          // Nothing selected: the word the caret is in. A swatch that does
          // nothing at all here reads as a broken button.
          const node = range.startContainer
          if (node.nodeType !== Node.TEXT_NODE) {
            return
          }
          const { from, to } = wordBounds(node.textContent ?? '', range.startOffset)
          if (from === to) {
            return
          }
          const word = document.createRange()
          word.setStart(node, from)
          word.setEnd(node, to)
          selection.removeAllRanges()
          selection.addRange(word)
          range = word
        }
        const wrappers = paintRange(root, range, kind, name)
        if (wrappers.length === 0) {
          return
        }
        // The painted words stay selected, so the next swatch changes this run
        // rather than starting somewhere unexpected - and so it is obvious what
        // was painted.
        const shown = document.createRange()
        shown.setStartBefore(wrappers[0])
        shown.setEndAfter(wrappers[wrappers.length - 1])
        selection.removeAllRanges()
        selection.addRange(shown)
        onBodyInput()
        undoOutdent.current = null
        undoPaint.current = (): void => {
          for (const wrapper of wrappers) {
            if (wrapper.isConnected) {
              unwrap(wrapper)
            }
          }
        }
      })
    },
    [onBodyInput, withSelection]
  )

  /**
   * Take the colour off the run the caret is in - all of it, however much of it
   * is selected.
   *
   * The whole run rather than the selected part of it, deliberately. Clearing
   * half a coloured word means splitting the wrapper and putting the halves back
   * either side, and the result of getting that wrong is a note carrying a stray
   * empty span. Lifting the whole run out is one operation with one obvious
   * meaning, and Ctrl+Z puts it back.
   */
  const clearPaint = useCallback(
    (kind: 'color' | 'tint') => {
      const root = bodyRef.current
      setPalette(null)
      if (root === null) {
        return
      }
      withSelection(() => {
        const selection = window.getSelection()
        const anchor = selection?.anchorNode ?? null
        if (selection === null || anchor === null || !root.contains(anchor)) {
          return
        }
        const from = anchor instanceof HTMLElement ? anchor : anchor.parentElement
        const painted = from?.closest<HTMLElement>(paintSelector(kind)) ?? null
        if (painted === null || !root.contains(painted)) {
          return
        }
        const name = painted.dataset.color ?? painted.dataset.tint ?? ''
        const inside = Array.from(painted.childNodes)
        unwrap(painted)
        onBodyInput()
        undoOutdent.current = null
        undoPaint.current = (): void => {
          const again = paintWrapper(kind, name)
          const first = inside[0]
          if (again === null || first === undefined || !first.isConnected) {
            return
          }
          first.before(again)
          for (const node of inside) {
            again.appendChild(node)
          }
        }
      })
    },
    [onBodyInput, withSelection]
  )

  const runSlashCommand = useCallback(
    (command: SlashCommand) => {
      const root = bodyRef.current
      setSlash(null)
      if (root === null) {
        return
      }
      const selection = window.getSelection()
      if (selection !== null && selection.rangeCount > 0) {
        const range = selection.getRangeAt(0)
        const node = range.startContainer
        if (node.nodeType === Node.TEXT_NODE) {
          const before = (node.textContent ?? '').slice(0, range.startOffset)
          const at = before.lastIndexOf('/')
          if (at !== -1) {
            const cut = document.createRange()
            cut.setStart(node, at)
            cut.setEnd(node, range.startOffset)
            selection.removeAllRanges()
            selection.addRange(cut)
            document.execCommand('delete')
          }
        }
      }

      switch (command.id) {
        case 'today':
          exec('insertText', formatDate(new Date()))
          break
        case 'tomorrow':
          exec('insertText', formatDate(shiftDate(new Date(), { days: 1 })))
          break
        case 'link': {
          const point = caretPoint()
          if (point !== null) {
            setLinker({ at: point, spaced: !endsWithSpace() })
          }
          break
        }
        case 'date': {
          // Opened after the query is out of the way, so the calendar hangs off
          // the caret where the date is going rather than off the slash.
          const point = caretPoint()
          if (point !== null) {
            setPicker({ at: point, cursor: new Date() })
          }
          break
        }
        case 'now':
          exec(
            'insertText',
            new Date().toLocaleString('sv-SE', { dateStyle: 'short', timeStyle: 'short' })
          )
          break
        case 'h1':
        case 'h2':
        case 'h3':
          exec('formatBlock', command.id)
          break
        case 'body':
          exec('formatBlock', 'p')
          break
        case 'bullets':
          exec('insertUnorderedList')
          break
        case 'numbers':
          exec('insertOrderedList')
          break
        case 'checklist':
          toggleChecklist()
          break
        case 'quote':
          exec('formatBlock', 'blockquote')
          break
        case 'code':
          wrapInCode()
          break
        case 'divider':
          addDivider()
          break
        case 'columns2':
          insertColumns(2)
          break
        case 'columns3':
          insertColumns(3)
          break
        case 'alert':
          toggleAlert()
          break
        case 'canvas':
          insertCanvas()
          break
        case 'image':
          pickImage()
          break
        case 'bold':
          exec('bold')
          break
        case 'italic':
          exec('italic')
          break
        case 'strike':
          exec('strikeThrough')
          break
        case 'clear':
          exec('removeFormat')
          break
      }
    },
    [
      caretPoint,
      exec,
      addDivider,
      insertCanvas,
      insertColumns,
      pickImage,
      toggleAlert,
      toggleChecklist,
      wrapInCode
    ]
  )

  /*
   * The notes that link to this one.
   *
   * Read from the index, which every note's links are written into on save - so
   * this is a walk over metadata already in memory, not a read of the notebook.
   * A note is never listed as mentioning itself, since a link to the note you are
   * reading tells you nothing.
   */
  const mentions = useMemo(() => {
    if (note === null) {
      return []
    }
    const found: Array<{ note: NoteMeta; trail: string }> = []
    for (const category of index.categories) {
      for (const candidate of category.notes) {
        if (candidate.id === note.id || !candidate.links.includes(note.id)) {
          continue
        }
        const sub = category.subs.find((entry) => entry.id === candidate.subId)
        found.push({
          note: candidate,
          trail: sub === undefined ? category.name : `${category.name} · ${sub.name}`
        })
      }
    }
    return found.sort((a, b) => b.note.edited - a.note.edited)
  }, [index, note])

  /** Write the chosen day where the caret was, and put the calendar away. */
  const pickDate = useCallback(
    (date: Date) => {
      setPicker(null)
      exec('insertText', formatDate(date))
    },
    [exec]
  )

  /**
   * Write the link where the caret was, with DOM calls rather than `insertHTML`.
   *
   * `insertHTML` will not be told where whitespace goes. Asked to insert a
   * non-breaking space, the link and a zero-width space, Chromium wrapped both
   * spaces in styled spans and put the leading one AFTER the link - so
   * `Se ocksa /link` came out as `Se ocksa1.1 - Kritisera inte`, with the words
   * run together and the space stranded on the far side.
   *
   * So the nodes are placed by hand: a space in front when the text does not
   * already end in one (deleting `/link` takes the space before it along, since a
   * trailing space at the end of a line collapses), and a zero-width space after,
   * so the next word typed lands outside the link instead of being swallowed into
   * its title.
   */
  const insertNoteLink = useCallback(
    (choice: NoteChoice) => {
      setLinker(null)
      withSelection(() => {
        const root = bodyRef.current
        const selection = window.getSelection()
        if (root === null || selection === null || selection.rangeCount === 0) {
          return
        }
        const range = selection.getRangeAt(0)
        if (!root.contains(range.commonAncestorContainer)) {
          return
        }
        range.deleteContents()

        /*
         * What is in front of the caret is read BEFORE anything is inserted:
         * `insertNode` splits the text node it lands in and moves the range, so
         * asking afterwards asks about a different position. One test covers both
         * kinds of space - a non-breaking space is whitespace to `\s`.
         */
        const host = range.startContainer
        const previous =
          host.nodeType === Node.TEXT_NODE && range.startOffset > 0
            ? (host.textContent ?? '').charAt(range.startOffset - 1)
            : ''
        const needsSpace = previous.length > 0 && !/\s/.test(previous)

        const anchor = document.createElement('a')
        anchor.dataset.note = choice.note.id
        anchor.textContent = choice.note.title.length > 0 ? choice.note.title : 'Untitled'

        const tail = document.createTextNode('\u200b')
        range.insertNode(tail)
        range.insertNode(anchor)
        if (needsSpace) {
          anchor.before(document.createTextNode('\u00a0'))
        }

        const after = document.createRange()
        after.setStartAfter(tail)
        after.collapse(true)
        selection.removeAllRanges()
        selection.addRange(after)
        onBodyInput()
      })
    },
    [onBodyInput, withSelection]
  )

  /**
   * Take a list item one level out, by hand, and remember how to put it back.
   *
   * Shift+Tab and Backspace at the start of a first item both come here - see
   * lib/list-outdent.ts for why this is not the browser's `outdent`. Returns
   * whether anything moved.
   */
  const outdentItem = useCallback(
    (root: HTMLElement, item: HTMLElement, offset: number): boolean => {
      const nested = outdentNested(item)
      const top = nested === null ? outdentTopLevel(item) : null
      const undo = nested ?? top?.undo ?? null
      const line = nested !== null ? item : (top?.paragraph ?? null)
      if (undo === null || line === null || !root.contains(line)) {
        return false
      }
      placeCaretInLine(line, offset)
      undoPaint.current = null
      undone.current = null
      undoOutdent.current = { undo, line: item, offset }
      onBodyInput()
      return true
    },
    [onBodyInput]
  )

  const onBodyKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      /*
       * Tab nests a bullet, Shift+Tab lifts it back out.
       *
       * A contenteditable does nothing useful with Tab on its own: the browser
       * treats it as "move to the next focusable thing" and the caret leaves the
       * document altogether. So Enter-then-Tab, which is how every editor makes a
       * sub-bullet, did nothing here.
       *
       * Outside a list the key is swallowed rather than passed on. There is no
       * good meaning for a tab in a note - a tab character in HTML collapses to a
       * space, and indenting a paragraph with `indent` wraps it in a blockquote,
       * which says something the author did not - and letting focus jump out of
       * the note mid-sentence is worse than nothing happening.
       */
      /*
       * The calendar owns the arrows while it is up, and nothing else - so any
       * other key just goes on typing, and the calendar closes on its own once
       * the caret has moved on.
       */
      if (picker !== null) {
        const steps: Record<string, { days?: number; months?: number }> = {
          ArrowLeft: { days: -1 },
          ArrowRight: { days: 1 },
          ArrowUp: { days: -7 },
          ArrowDown: { days: 7 },
          PageUp: { months: -1 },
          PageDown: { months: 1 }
        }
        if (event.key === 'Escape') {
          event.preventDefault()
          setPicker(null)
          return
        }
        if (event.key === 'Enter' || event.key === 'Tab') {
          event.preventDefault()
          pickDate(picker.cursor)
          return
        }
        const step = steps[event.key]
        if (step !== undefined) {
          event.preventDefault()
          setPicker({ ...picker, cursor: shiftDate(picker.cursor, step) })
          return
        }
      }

      /*
       * While the menu is up it owns the arrows, Enter, Tab and Escape - and
       * nothing else, so typing keeps filtering it rather than being captured.
       */
      if (slash !== null) {
        const matches = matchCommands(slash.query)
        if (event.key === 'Escape') {
          event.preventDefault()
          setSlash(null)
          return
        }
        if (matches.length > 0 && (event.key === 'Enter' || event.key === 'Tab')) {
          event.preventDefault()
          runSlashCommand(matches[Math.min(slash.active, matches.length - 1)])
          return
        }
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault()
          const step = event.key === 'ArrowDown' ? 1 : -1
          setSlash({
            ...slash,
            active: (slash.active + step + matches.length) % Math.max(1, matches.length)
          })
          return
        }
      }

      /*
       * Up out of the top of a column, down out of the bottom of one.
       *
       * A row is a grid of separate blocks, and Chromium's own vertical movement
       * does not reliably leave one - least of all when the position it would
       * move to does not exist, which is the case above a row that starts the
       * note and below one that ends it. So the move is made here: to the block
       * on the other side of the row, or to a new line when there is none, or
       * when what is there has no line of its own to land in.
       *
       * Only from the very first or very last position in the cell. Anywhere else
       * the arrow keys are moving through the column's own lines and are none of
       * this code's business.
       */
      if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        const root = bodyRef.current
        const selection = window.getSelection()
        const cell =
          root === null ? null : (blockAtSelection(root)?.closest<HTMLElement>('[data-col]') ?? null)
        const row = cell?.closest<HTMLElement>('[data-cols]') ?? null
        const up = event.key === 'ArrowUp'
        if (
          root !== null &&
          cell !== null &&
          row !== null &&
          selection !== null &&
          selection.rangeCount > 0 &&
          selection.isCollapsed &&
          nothingBeyond(cell, selection.getRangeAt(0), up ? 'start' : 'end')
        ) {
          event.preventDefault()
          const neighbour = up ? row.previousElementSibling : row.nextElementSibling
          if (neighbour === null || isSolidBlock(neighbour)) {
            caretInto(insertLine(root, up ? row : neighbour), 'start')
            onBodyInput()
          } else {
            caretInto(neighbour, up ? 'end' : 'start')
          }
          return
        }
      }

      if (event.key === 'Tab') {
        event.preventDefault()
        const root = bodyRef.current
        if (root === null) {
          return
        }
        const block = blockAtSelection(root)
        const item = block?.closest('li') ?? null
        /*
         * Inside a row, Tab moves to the next column and Shift+Tab back to the
         * previous one - in a list too.
         *
         * Three columns are three places to type, and reaching the second one
         * with the mouse every time is what makes a row tiresome to fill in. A
         * list used to keep Tab's older meaning here and nest instead, which
         * left a column that ends in bullets with no key to the next column at
         * all; the owner decided on 2026-12-01 that the column wins. So a list
         * item in a column is not indented with Tab - see DECISIONS.
         *
         * At the last column Tab does nothing, and Shift+Tab at the first: the
         * row is not a loop, and the key never leaves it.
         *
         * The caret lands at the END of the column it arrives in, so tabbing
         * across carries on writing where each column left off instead of
         * pushing text in front of what is already there.
         */
        const cell = block?.closest<HTMLElement>('[data-col]') ?? null
        const row = cell?.closest<HTMLElement>('[data-cols]') ?? null
        if (cell !== null && row !== null) {
          const cells = columnCells(row)
          const next = cells[cells.indexOf(cell) + (event.shiftKey ? -1 : 1)]
          if (next !== undefined) {
            const added = caretIntoCell(next)
            setColumnRow(row)
            // A slash menu that matched nothing let the key through; it belongs
            // to the line just left, not to the one arrived at.
            setSlash(null)
            if (added) {
              onBodyInput()
            }
          }
          return
        }
        if (item === null) {
          // Outside a row and outside a list a tab has no meaning in prose.
          return
        }
        // Tab stays the browser's `indent`, with the caret held where it was -
        // see `keepingCaret`. Its repair only moves a new sub-list into the item
        // above, which its undo survives; Shift+Tab's could not, below.
        const indent = (): void => {
          undoOutdent.current = null
          withSelection(() => {
            keepingCaret(root, () => document.execCommand('indent'))
            onBodyInput()
          })
        }
        /*
         * Shift+Tab is moved by hand rather than through `outdent` - see
         * lib/list-outdent.ts. A nested item keeps its own element, and with it
         * a checklist state or a flag; a top-level one becomes a paragraph.
         */
        if (event.shiftKey) {
          outdentItem(root, item, caretOffsetInLine(root) ?? 0)
          return
        }
        /*
         * A bullet can only nest under the one above it.
         *
         * Chromium's `indent` does not check: on the first item of a list it
         * wraps the whole list in another list instead, which is invalid HTML
         * (a `ul` directly inside a `ul`) and renders as one indented bullet
         * that has swallowed its siblings. So the first item stays put.
         */
        if (item.previousElementSibling?.tagName === 'LI') {
          indent()
        }
        return
      }
      /*
       * Enter on an EMPTY bullet leaves the list, one level at a time.
       *
       * Left to Chromium this is where a nested list falls apart. Pressing Enter
       * twice in a sub-bullet did not lift the caret out of it - the sub-list was
       * moved to sit BESIDE its parent item instead, as `<li>Two</li><ul>...</ul>`,
       * which is invalid (a `ul` cannot be a child of a `ul`) and puts the caret
       * on a top-level bullet several lines from where the author was looking. The
       * next line typed then joined the list again. That is the "Enter sometimes
       * jumps to another line" - the jump was the list being rebuilt underneath it.
       *
       * The rule instead is the one every editor uses: an empty sub-bullet
       * outdents, and an empty top-level bullet becomes a paragraph after the
       * list. Nothing is restructured, so nothing moves.
       */
      if (event.key === 'Enter' && !event.shiftKey && !event.ctrlKey) {
        const root = bodyRef.current
        const item = root === null ? null : (blockAtSelection(root)?.closest('li') ?? null)
        if (
          root !== null &&
          item !== null &&
          (item.textContent ?? '').trim().length === 0 &&
          item.querySelector('ul, ol') === null
        ) {
          event.preventDefault()
          leaveEmptyItem(item)
          onBodyInput()
          return
        }
      }

      /*
       * Ctrl+Z restores a transcript this app removed, when that is the most
       * recent thing that happened. Anything typed since hands the key back to
       * the browser, whose stack is then the one holding the answer.
       */
      /*
       * Ctrl+Z takes the last paint off, when that is the most recent thing that
       * happened. Before the transcript's own undo because it is the more recent
       * of the two by construction: whichever ref was set last is the one that
       * survives, and a real edit clears both.
       */
      if (event.ctrlKey && !event.shiftKey && event.key === 'z' && undoOutdent.current !== null) {
        const { undo, line, offset } = undoOutdent.current
        undoOutdent.current = null
        event.preventDefault()
        undo()
        placeCaretInLine(line, offset ?? 0)
        onBodyInput()
        return
      }

      if (event.ctrlKey && !event.shiftKey && event.key === 'z' && undoPaint.current !== null) {
        const undo = undoPaint.current
        undoPaint.current = null
        event.preventDefault()
        undo()
        onBodyInput()
        return
      }

      if (event.ctrlKey && !event.shiftKey && event.key === 'z' && undone.current !== null) {
        const { node, parent, before } = undone.current
        undone.current = null
        if (parent !== null && parent.isConnected) {
          event.preventDefault()
          parent.insertBefore(node, before)
          applyTranscriptBlocks(parent)
          setTranscriptCount((count) => count + 1)
          onBodyInput()
          return
        }
      }

      /*
       * Ctrl+Shift+Enter ticks off the checklist item the caret is in.
       *
       * Ahead of Ctrl+Enter, which saves and would otherwise take it too. Outside
       * a checklist it falls through to that, so the save shortcut does not
       * quietly stop working with Shift held.
       */
      if (event.ctrlKey && event.shiftKey && event.key === 'Enter' && tickTaskAtCaret()) {
        event.preventDefault()
        return
      }

      if (event.ctrlKey && event.key === 'Enter') {
        event.preventDefault()
        void save()
        return
      }
      // Matched on `code`, not `key`: on a Swedish layout Shift+8 produces '(',
      // not '*', so keying off the character would make the shortcut disappear on
      // the author's own keyboard.
      if (event.ctrlKey && event.shiftKey && event.code === 'KeyA') {
        event.preventDefault()
        toggleAlert()
        return
      }
      /*
       * Ctrl+Shift+H highlights, in the first tint.
       *
       * Matched on `code` like the two shortcuts below it: on a Swedish layout
       * the character a key produces with Shift is not the one on it, so keying
       * off `key` makes a shortcut disappear on the author's own keyboard.
       *
       * Only the highlighter gets one. It is the mark you reach for while
       * reading, mid-sentence, where letting go of the keyboard costs something;
       * choosing among six text colours is a decision you are already looking at
       * the toolbar for.
       */
      if (event.ctrlKey && event.shiftKey && event.code === 'KeyH') {
        event.preventDefault()
        paint('tint', HIGHLIGHTS[0])
        return
      }
      if (event.ctrlKey && event.shiftKey && event.code === 'Digit8') {
        event.preventDefault()
        exec('insertUnorderedList')
        return
      }
      // Ctrl+Shift+9 for a checklist, beside Ctrl+Shift+8 for bullets - the pair
      // other editors use, so the hand already knows it.
      if (event.ctrlKey && event.shiftKey && event.code === 'Digit9') {
        event.preventDefault()
        toggleChecklist()
        return
      }
      if (selectedImage !== null && (event.key === 'Backspace' || event.key === 'Delete')) {
        event.preventDefault()
        removeImage()
        return
      }
      /*
       * Backspace at the very start of a list's FIRST item takes the bullet off.
       *
       * Left to Chromium it joined the item to the paragraph above, so the line
       * left the list and jumped up into the text before it. Every other editor
       * takes the bullet off first and keeps the line where it is; a second
       * Backspace on the plain line then joins it as usual. A nested first item
       * goes one level out instead, the same move as Shift+Tab, and Ctrl+Z puts
       * either back exactly. Any item that has one above it is left to the
       * browser, whose join with the item above is what that key should do there.
       */
      if (
        event.key === 'Backspace' &&
        !event.shiftKey &&
        !event.ctrlKey &&
        !event.altKey &&
        bodyRef.current !== null
      ) {
        const root = bodyRef.current
        const item = blockAtSelection(root)?.closest<HTMLElement>('li') ?? null
        if (item !== null && item.previousElementSibling === null && caretAtStartOf(item)) {
          if (outdentItem(root, item, 0)) {
            event.preventDefault()
            return
          }
        }
      }
      /*
       * Backspace at the top of a column, and Delete at the bottom of one, never
       * reach Chromium.
       *
       * Left to it they merge the cell into whatever sits beside it, and the
       * column goes with it: one keystroke at the top of a column turns a row of
       * three into a paragraph with the other columns' text run together. Both
       * keys still work everywhere inside the column, including on an image or a
       * divider. At the edge they move the caret instead - Backspace to the end
       * of the column before, Delete to the start of the column after - and
       * Backspace at the start of the FIRST column takes the row apart, keeping
       * every line in reading order. That last one used to be refused too, which
       * left the Remove button as the only way out of a row; it was reported as
       * columns being hard to get rid of.
       */
      if (event.key === 'Backspace' || event.key === 'Delete') {
        const root = bodyRef.current
        const selection = window.getSelection()
        if (
          root !== null &&
          selection !== null &&
          selection.rangeCount > 0 &&
          selection.isCollapsed
        ) {
          const block = blockAtSelection(root)
          const cell = block?.closest<HTMLElement>('[data-col]') ?? null
          const range = selection.getRangeAt(0)
          const back = event.key === 'Backspace'
          const row = cell?.closest<HTMLElement>('[data-cols]') ?? null
          if (cell !== null && row !== null && nothingBeyond(cell, range, back ? 'start' : 'end')) {
            event.preventDefault()
            const cells = columnCells(row)
            const index = cells.indexOf(cell)
            if (back && index === 0) {
              // The very start of the row: the row goes and its lines stay, in
              // order, the way Backspace at the start of a quote takes the quote.
              const first = unwrapColumns(row)
              setColumnRow(null)
              if (first !== null) {
                caretInto(first, 'start')
              }
              onBodyInput()
            } else if (back) {
              if (caretIntoCell(cells[index - 1])) {
                onBodyInput()
              }
            } else if (index < cells.length - 1) {
              const next = cells[index + 1]
              caretInto(next.firstElementChild ?? next, 'start')
            }
            return
          }
          /*
           * The same wall from the outside.
           *
           * Backspace at the start of the line under a row, left to Chromium,
           * merges that line into the row's last column - which is how a line
           * between a row and a divider ended up inside the column instead of
           * being deleted. An empty line is removed, which is what the key means;
           * a line with something on it is left alone, because pulling written
           * text into a column is not a thing a delete key should be able to do.
           *
           * Removing it leaves the boundary unreachable again, so the caret is put
           * at the near edge of the row: from there ArrowDown opens a fresh line
           * below it, and so does a click in the margin.
           */
          if (block !== null && cell === null) {
            const neighbour = back ? block.previousElementSibling : block.nextElementSibling
            if (
              neighbour !== null &&
              neighbour.matches('[data-cols]') &&
              nothingBeyond(block, range, back ? 'start' : 'end')
            ) {
              event.preventDefault()
              if (isBlankLine(block)) {
                const cells = columnCells(neighbour as HTMLElement)
                const landing = back ? cells[cells.length - 1] : cells[0]
                block.remove()
                if (landing !== undefined && back) {
                  caretIntoCell(landing)
                } else if (landing !== undefined) {
                  // Forward: the near edge is the TOP of the first column.
                  caretInto(landing.firstElementChild ?? landing, 'start')
                }
                onBodyInput()
              }
              return
            }
          }
        }
      }
      if (event.key === 'Escape') {
        setSelectedImage(null)
        setColumnRow(null)
        setPalette(null)
      }
    },
    [
      exec,
      onBodyInput,
      picker,
      pickDate,
      paint,
      removeImage,
      runSlashCommand,
      save,
      selectedImage,
      slash,
      outdentItem,
      tickTaskAtCaret,
      toggleAlert,
      toggleChecklist,
      withSelection
    ]
  )

  /** The class that lights a toolbar button, for the formatting the caret is in. */
  const mark = (id: string): string => (formats.includes(id) ? 'is-active' : '')

  if (note === null) {
    return (
      <section className="editor">
        <p className="empty">Pick a note, or add one.</p>
        {/* A recording does not stop because no note is open - so neither
            does the bar that says it is running and can stop it. */}
        {recording !== null && (
          <RecordingBar
            recorder={recording.recorder}
            onMark={() => undefined}
            onStop={() => void stopRecordingNow()}
          />
        )}
      </section>
    )
  }

  return (
    <section className="editor">
      {/* Mousedown is swallowed for the buttons, so pressing one never takes
          focus - and with it the selection - out of the document. Without this
          the formatting buttons did nothing at all. */}
      <div
        className="toolbar"
        onMouseDown={(event) => {
          if ((event.target as HTMLElement).closest('button') !== null) {
            event.preventDefault()
          }
        }}
      >
        {/* The formatting groups scroll when the panel is narrow; the save state
            and the sticky toggle sit outside that, so they can never be the part
            that gets clipped. */}
        <div className="toolbar-scroll">
        <div className="toolbar-group">
          <button type="button" className={mark('h1')} onClick={() => exec('formatBlock', 'h1')}>H1</button>
          <button type="button" className={mark('h2')} onClick={() => exec('formatBlock', 'h2')}>H2</button>
          <button type="button" className={mark('h3')} onClick={() => exec('formatBlock', 'h3')}>H3</button>
          <button type="button" className={mark('body')} onClick={() => exec('formatBlock', 'p')}>Body</button>
        </div>
        <div className="toolbar-group">
          <button type="button" className={mark('bold')} onClick={() => exec('bold')}><b>B</b></button>
          <button type="button" className={mark('italic')} onClick={() => exec('italic')}><i>I</i></button>
          <button type="button" className={mark('underline')} onClick={() => exec('underline')}><u>U</u></button>
          <button type="button" className={mark('strike')} onClick={() => exec('strikeThrough')}><s>S</s></button>
          <button type="button" className={mark('code')} onClick={wrapInCode}>code</button>
        </div>
        {/*
          Colour and highlight, behind a swatch row rather than in the toolbar.
          Eleven swatches on the toolbar itself would cost a whole row of height
          on a narrow panel, permanently, for two controls that are reached for
          occasionally.
        */}
        <div className="toolbar-group palette-group">
          <button
            type="button"
            className={mark('color')}
            title="Colour the selected words, or the word the caret is in"
            onClick={() => setPalette((current) => (current === 'color' ? null : 'color'))}
          >
            Colour
          </button>
          <button
            type="button"
            className={mark('highlight')}
            title="Highlight (Ctrl+Shift+H)"
            onClick={() => setPalette((current) => (current === 'tint' ? null : 'tint'))}
          >
            Highlight
          </button>
          {palette !== null && (
            <div className="palette">
              {/* Each swatch is the letter A painted exactly as the note will
                  paint it - the stylesheet does that from the same attribute the
                  note carries, so a swatch cannot show a colour the text will
                  not get. */}
              {(palette === 'color' ? TEXT_COLORS : HIGHLIGHTS).map((name) =>
                palette === 'color' ? (
                  <button
                    key={name}
                    type="button"
                    data-color={name}
                    className={`swatch${caret?.color === name ? ' is-selected' : ''}`}
                    title={name}
                    onClick={() => paint('color', name)}
                  >
                    A
                  </button>
                ) : (
                  <button
                    key={name}
                    type="button"
                    data-tint={name}
                    className={`swatch${caret?.tint === name ? ' is-selected' : ''}`}
                    title={name}
                    onClick={() => paint('tint', name)}
                  >
                    A
                  </button>
                )
              )}
              <button
                type="button"
                className="palette-none"
                title="Take it off the whole run the caret is in"
                onClick={() => clearPaint(palette)}
              >
                None
              </button>
            </div>
          )}
        </div>
        <div className="toolbar-group">
          <button type="button" className={mark('bullets')} onClick={() => exec('insertUnorderedList')}>Bullets</button>
          <button type="button" className={mark('numbers')} onClick={() => exec('insertOrderedList')}>1. List</button>
          <button
            type="button"
            className={mark('checklist')}
            title="Checklist (Ctrl+Shift+9) - or type [ ] and a space"
            onClick={toggleChecklist}
          >
            Checklist
          </button>
          <button type="button" className={mark('quote')} onClick={() => exec('formatBlock', 'blockquote')}>Quote</button>
          <button type="button" onClick={addDivider}>Divider</button>
          {/* Two, because two is the row you reach for - the third column is one
              press away on the row itself, and a button that asks how many
              columns before it has made any is a dialog for a layout choice. */}
          {/* A toggle, like Bullets: lit while the caret is in a row, and
              pressed there it turns the row back into ordinary lines. */}
          <button
            type="button"
            className={columnRow !== null ? 'is-active' : ''}
            onClick={() => (columnRow !== null && columnRow.isConnected ? dropColumns(columnRow) : insertColumns(2))}
            title={columnRow !== null ? 'Back to ordinary text - every line is kept' : 'Columns - selected lines go in the first one'}
          >
            Columns
          </button>
        </div>
        <div className="toolbar-group">
          <button type="button" onClick={pickImage}>Image</button>
          <button type="button" onClick={insertCanvas}>Canvas</button>
          {/* Recording belongs with the things you put INTO a note, not in the
              window's header: the note is the container, and its folder and tag
              are the answer to "where does this meeting go". */}
          <button
            type="button"
            className={recording !== null ? 'is-recording' : ''}
            onClick={() => setPanel((open) => !open)}
            disabled={note === null}
          >
            Record
          </button>
          {/* A meeting recorded on a phone, brought in as a file. Beside Record
              because it ends in the same block and the same transcript. */}
          <button
            type="button"
            onClick={() => setImporting((open) => !open)}
            disabled={note === null || recording !== null}
          >
            Import audio
          </button>
          {/*
            Summarising is a separate press, on purpose. Recording and
            transcribing are local and free; this is the one step that leaves the
            machine and the only one that spends anything, so it happens when you
            ask rather than because you stopped talking. It is also why it can be
            pressed again - a day later, or after editing your own notes.
          */}
          {/*
            Never disabled. It used to grey out until the note held a transcript,
            which explains nothing from the outside - a control that is grey for
            reasons it will not say teaches you only not to press it. It opens a
            panel that says what it is about to summarise and with which model.
          */}
          <button
            type="button"
            onClick={() => setSummaryPanel((open) => !open)}
            disabled={note === null || summarising}
          >
            {/* One control, one language. The idle label is English like the
                rest of the toolbar, and the busy one was not - which read as the
                app having been translated halfway. */}
            {summarising ? 'Summarising…' : 'Summarise'}
          </button>
        </div>
        </div>

        <div className="toolbar-right">
          {/* Outside the scrolling half on purpose: the formatting buttons can
              scroll out of reach on a narrow panel, this must not. */}
          <span className={`save-state${saveState === 'saved' ? '' : ' is-pending'}`}>
            {saveState === 'saved' ? 'Saved' : 'Saving…'}
          </span>
          <button
            type="button"
            className={note.pinned ? 'is-active' : ''}
            onClick={() => onTogglePin(note)}
          >
            {note.pinned ? 'Sticky' : 'Pin as sticky'}
          </button>
        </div>
      </div>

      {openDrawingId !== null && (
        <CanvasEditor
          drawingId={openDrawingId}
          onDone={onDrawingDone}
          onCancel={() => setOpenDrawingId(null)}
        />
      )}

      {/* Hidden rather than unmounted while the canvas is open: the body element
          is where the note lives, and a save that lands meanwhile must still find
          it. */}
      <div
        ref={documentRef}
        className={`document${openDrawingId !== null ? ' is-hidden' : ''}`}
        style={{ maxWidth: measure }}
      >
        <input
          className="doc-title"
          placeholder="Untitled"
          value={title}
          onChange={(event) => {
            titleRef.current = event.target.value
            setTitle(event.target.value)
            scheduleSave()
          }}
        />
        <div className="doc-meta">
          <span>{noteTrail(index.categories, note)}</span>
          <span>
            {words} {words === 1 ? 'word' : 'words'}
          </span>
          <span>edited {relativeTime(note.edited)}</span>
          {/* Both scopes, not just Private. A note in a Work category was
              unmarked, which read as "no scope" rather than "work". */}
          {category?.scope === 'P' && <span className="tag tag-private">private</span>}
          {category?.scope === 'W' && <span className="tag tag-work">work</span>}
          {/* The editor shows one note whatever list it came from, so this is
              where being archived is ambiguous - and where "why is this not in
              my category" gets its answer. The Archive list needs no such tag:
              every card in it is archived. */}
          {note.archived && <span className="tag tag-archived">archived</span>}
        </div>

        {linker !== null && (
          <NotePicker
            at={linker.at}
            choices={listNotes(index, note?.id ?? null)}
            onPick={insertNoteLink}
            onClose={() => setLinker(null)}
          />
        )}

        {/*
          The same picker the link control raises, answering a different
          question. It has a search field over the whole notebook, which is what
          a move needs: the note this belongs in is one you can name but probably
          cannot see from here.
        */}
        {moving !== null && (
          <NotePicker
            at={moving.at}
            choices={listNotes(index, note?.id ?? null)}
            onPick={(choice) => {
              const block = moving.block
              setMoving(null)
              void moveRecordingTo(block, choice)
            }}
            onClose={() => setMoving(null)}
          />
        )}

        {pendingDrop !== null && (
          <ConfirmModal
            title="Ta bort transkriptet?"
            message={
              'Orden försvinner ur noteringen. Ctrl+Z ångrar det direkt efteråt - och ' +
              'ligger inspelningen kvar går det att transkribera om den.'
            }
            confirmLabel="Ta bort"
            onConfirm={() => {
              dropTranscript(pendingDrop)
              setPendingDrop(null)
            }}
            onCancel={() => setPendingDrop(null)}
          />
        )}

        {pendingAudioDrop !== null && (
          <ConfirmModal
            title="Släng ljudet?"
            message={
              'Transkriptet blir kvar, men inspelningen försvinner från disken och ' +
              'går inte att ångra - och då går den inte att transkribera om. Läs ' +
              'igenom transkriptet först: det är hela poängen med att ljudet ligger kvar.'
            }
            confirmLabel="Släng ljudet"
            onConfirm={() => {
              void discardAudio(pendingAudioDrop)
              setPendingAudioDrop(null)
            }}
            onCancel={() => setPendingAudioDrop(null)}
          />
        )}

        {pendingTrim !== null && (
          <ConfirmModal
            title="Klipp inspelningen?"
            message={
              `Ljudet efter ${clock(Number(pendingTrim.dataset.callEnd ?? 0))} tas bort, och med det ` +
              'raderna i transkriptet som ligger efter den punkten. Det går inte att ångra. ' +
              'Filen säger att samtalet slutade där - men det är en gissning, så läs ' +
              'transkriptet först om du är osäker.'
            }
            confirmLabel="Klipp"
            onConfirm={() => {
              void trimToCallEnd(pendingTrim)
              setPendingTrim(null)
            }}
            onCancel={() => setPendingTrim(null)}
          />
        )}

        {summaryPanel && !summarising && (
          <SummaryPanel
            transcripts={transcriptCount}
            /* Read off the body at open time rather than kept in state: the
               panel is mounted by this press, so this runs exactly when the
               question is asked and cannot go stale behind an edit. */
            prompts={bodyRef.current === null ? 0 : notePrompts(bodyRef.current).length}
            model={summaryModel}
            onModel={setSummaryModel}
            conversation={conversation ?? guessed}
            onConversation={setConversation}
            onClose={() => setSummaryPanel(false)}
            onRun={(source) => {
              setSummaryPanel(false)
              void summarise(source, summaryModel, conversation ?? guessed)
            }}
          />
        )}

        {/*
          Where it went, because a block that simply vanishes reads as a delete.
          
          It names the note and offers to go there: the one thing you want after
          moving a meeting is to see that it arrived. Dismissed by opening the
          note or by the cross - not on a timer, since it is the only receipt.
        */}
        {moved !== null && (
          <p className="move-done">
            <span>
              {movedLine(moved)} till <strong>{moved.title}</strong>.
            </span>
            <button
              type="button"
              className="move-open"
              onClick={() => {
                const to = moved.noteId
                setMoved(null)
                onOpenNote(to)
              }}
            >
              Öppna
            </button>
            <button type="button" className="move-close" onClick={() => setMoved(null)}>
              ×
            </button>
          </p>
        )}

        {summaryError !== null && summaryRetry !== null && (
          <SignedOutNotice
            reason={summaryError}
            what="the summary"
            onDismiss={() => {
              setSummaryError(null)
              setSummaryRetry(null)
            }}
            onSignedIn={() => {
              const retry = summaryRetry
              setSummaryError(null)
              setSummaryRetry(null)
              if (loadedId.current === retry.noteId) {
                void summarise(retry.source, retry.model, retry.conversationKind)
              }
            }}
          />
        )}
        {summaryError !== null && summaryRetry === null && (
          <p className="summary-error">
            {summaryError}
            <button type="button" onClick={() => setSummaryError(null)}>
              Dismiss
            </button>
          </p>
        )}

        {panel && recording === null && (
          <RecordPanel
            noteId={note?.id ?? 'untitled'}
            onClose={() => setPanel(false)}
            onStarted={(recorder, language) => {
              setPanel(false)
              setRecording({ recorder, language, noteId: note?.id ?? 'untitled' })
            }}
          />
        )}

        {importing && recording === null && (
          <ImportPanel
            noteId={note?.id ?? 'untitled'}
            onClose={() => setImporting(false)}
            onImported={({ path, seconds, language, origin }) => {
              setImporting(false)
              const block = insertRecordingBlock(path, seconds, language, { origin })
              // Straight on to the words: the file was chosen to be transcribed,
              // and asking for a second click would only be a pause. The summary
              // stays its own press - it is the one step that leaves the machine.
              if (block !== null) {
                void transcribeBlock(block)
              }
            }}
          />
        )}

        {renaming !== null && (
          <VoiceRename
            at={renaming.at}
            name={renaming.name}
            onClose={() => setRenaming(null)}
            onRename={(name) => {
              renameVoice(renaming.transcript, renaming.voice, name)
              setRenaming(null)
              onBodyInput()
            }}
          />
        )}

        {recording !== null && (
          <RecordingBar
            recorder={recording.recorder}
            onMark={markMoment}
            onStop={() => void stopRecordingNow()}
          />
        )}

        {picker !== null && (
          <DatePicker
            at={picker.at}
            cursor={picker.cursor}
            onPick={pickDate}
            onMove={(date) => setPicker({ ...picker, cursor: date })}
            onClose={() => setPicker(null)}
          />
        )}

        {slash !== null && (
          <SlashMenu
            at={slash.at}
            query={slash.query}
            active={slash.active}
            onPick={runSlashCommand}
            onHover={(index) => setSlash({ ...slash, active: index })}
            onClose={() => setSlash(null)}
          />
        )}

        {/*
          The controls for the row the caret is in.

          In the same place as the image toolbar and styled with it: both are
          "what you are standing in", and a control that appears where the block
          is would have to be drawn over a contenteditable and moved every time
          the text reflows.
        */}
        {columnRow !== null && stripAt !== null && (
          <div
            className="image-toolbar columns-toolbar"
            style={{ top: stripAt.top, right: stripAt.right }}
            // Clicking the strip keeps the caret in the row, as the main
            // toolbar's buttons do.
            onMouseDown={(event) => event.preventDefault()}
          >
            <span className="columns-label">Columns</span>
            {[2, 3].map((count) => (
              <button
                key={count}
                type="button"
                className={columnCells(columnRow).length === count ? 'is-active' : ''}
                title={
                  count < columnCells(columnRow).length
                    ? 'Fewer columns - what is in the last one moves left, nothing is lost'
                    : `${count} columns`
                }
                onClick={() => setColumns(columnRow, count)}
              >
                {count}
              </button>
            ))}
            {/* Not red, and not "Remove": the lines all stay, and a red Remove
                reads as deleting them - which is what kept it from being used. */}
            <button
              type="button"
              title="Take the row apart and keep every line"
              onClick={() => dropColumns(columnRow)}
            >
              Back to text
            </button>
          </div>
        )}

        {viewer !== null && (
          <ImageViewer sources={viewer.sources} start={viewer.index} onClose={closeViewer} />
        )}

        {selectedImage !== null && (
          <div className="image-toolbar">
            <button type="button" onClick={() => openViewer(selectedImage)}>Enlarge</button>
            <button type="button" onClick={() => resizeImage(0.8)}>Smaller</button>
            <button type="button" onClick={() => resizeImage(1.25)}>Larger</button>
            <button type="button" className="danger" onClick={removeImage}>Remove</button>
          </div>
        )}

        <div
          ref={bodyRef}
          className="doc-body"
          contentEditable
          suppressContentEditableWarning
          spellCheck
          onInput={onBodyInput}
          onKeyDown={onBodyKeyDown}
          onMouseDown={(event) => {
            /*
             * A click on a checklist box ticks it.
             *
             * On mousedown, and the default prevented, so the click does not
             * also move the caret to the start of the item: ticking a step while
             * writing further down should leave the caret where it was.
             */
            const root = bodyRef.current
            if (event.button !== 0 || root === null) {
              return
            }
            const item = taskAtPoint(root, event.clientX, event.clientY)
            if (item !== null) {
              event.preventDefault()
              toggleTask(item)
              onBodyInput()
            }
          }}
          onPaste={onPaste}
          onDrop={onDrop}
          onBlur={() => {
            if (saveState !== 'saved') {
              void save()
            }
          }}
          onDoubleClick={(event) => {
            const target = event.target as HTMLElement
            if (target.tagName === 'IMG' && target.closest('[data-canvas]') === null) {
              event.preventDefault()
              openViewer(target as HTMLImageElement)
            }
          }}
          onClick={(event) => {
            const target = event.target as HTMLElement

            // Which row of columns the click landed in, if any - the controls
            // above the document act on it, and a click outside every row puts
            // them away.
            setColumnRow(target.closest<HTMLElement>('[data-cols]'))
            // And a click in the text is an answer of "not now" to an open
            // swatch row.
            setPalette(null)

            /*
             * The marker column: flag this line, tick it off, or clear it. The
             * click lands on the padding rather than on any line, so the line is
             * the one the pointer is level with.
             *
             * Every column has its own marker column, beside its own text. One
             * gutter down the left of the body cannot serve a row: the lines in
             * the second and third column are nowhere near it, and a click level
             * with the row would have to guess which of the three lines it meant.
             * So the gutter is the cell's when the click is in a cell, and the
             * body's otherwise - and the body's gutter deliberately cannot reach
             * a line inside a column, which is what stops a stray click beside a
             * row from flagging something in the middle of it.
             */
            const body = bodyRef.current
            const cell = target.closest<HTMLElement>('[data-col]')
            const gutter = cell ?? body
            if (
              body !== null &&
              gutter !== null &&
              event.clientX - gutter.getBoundingClientRect().left <= ALERT_GUTTER
            ) {
              /*
               * The last match, not the first.
               *
               * A list item that contains a sub-list is as tall as all of it, so
               * the pointer level with a sub-bullet is inside the parent item's
               * box too - and taking the first match flagged the line above
               * instead of the one clicked. Document order puts the innermost
               * item last among the matches.
               */
              const candidates = Array.from(
                gutter.querySelectorAll<HTMLElement>(ALERT_LINES)
              ).filter((candidate) => {
                // A line in a column answers to its own column's gutter, above.
                if (cell === null && candidate.closest('[data-col]') !== null) {
                  return false
                }
                /*
                 * Not a line of a transcript, and not the signature.
                 *
                 * A transcript's paragraphs match `p` like any other, so the
                 * gutter beside one could be clicked - and it set `data-alert` on
                 * a line whose flag has nowhere to be drawn. The result is the
                 * phantom the empty-line guard was written for: no mark in the
                 * note, a chip in the strip pointing back at it. What is said in
                 * a meeting is a record, not a thing you flag; the action points
                 * the summary lifts OUT of it are.
                 */
                if (candidate.closest('[data-transcript], [data-recording]') !== null) {
                  return false
                }
                // `data-heard` joins them: the line saying which words were
                // corrected against the glossary is a note about the summary,
                // the same as the provenance, and not something owed to anybody.
                if (
                  candidate.dataset.provenance !== undefined ||
                  candidate.dataset.flagAll !== undefined ||
                  candidate.dataset.heard !== undefined
                ) {
                  return false
                }
                const box = candidate.getBoundingClientRect()
                return event.clientY >= box.top && event.clientY <= box.bottom
              })
              const line = candidates[candidates.length - 1]
              if (line !== undefined) {
                cycleAlert(line)
                return
              }
            }

            /*
             * A click in a gap the caret cannot reach opens a line there.
             *
             * The click landed on the body itself rather than on any block, which
             * means it was in the margin between two blocks or in the empty space
             * below the last one. Usually that needs no help - Chromium puts the
             * caret in the nearest line - but not when there is no line on either
             * side of the boundary. Above a row that starts the note, and between
             * a row and a divider, there is nothing to put the caret in and no
             * keystroke that makes one, which is how a deleted line became
             * unrecoverable.
             *
             * BOTH sides have to be unreachable, and getting that wrong was a bug
             * in the first version: it asked whether EITHER side was, so every
             * click in the margin around a divider - which normally has an
             * ordinary paragraph under it - inserted a line, and clicking a few
             * times inserted a few. A boundary with a line on one side is a
             * boundary the caret can already reach, and clicking near it has to go
             * on meaning "put the caret in the nearer line".
             *
             * Which also makes the gesture self-limiting: the line it opens is
             * itself a line at that boundary, so a second click there lands in it
             * rather than making another.
             */
            if (body !== null && target === body) {
              const blocks = Array.from(body.children)
              const next = blocks.find((block) => block.getBoundingClientRect().top > event.clientY)
              const previous =
                next === undefined ? (blocks[blocks.length - 1] ?? null) : next.previousElementSibling
              const deadAbove = previous === null || isSolidBlock(previous)
              const deadBelow = next === undefined || isSolidBlock(next)
              if (deadAbove && deadBelow) {
                caretInto(insertLine(body, next ?? null), 'start')
                onBodyInput()
                return
              }
            }

            // A link to another note goes there - the list and the sidebar
            // follow, so it is clear where you have landed.
            const link = target.closest<HTMLElement>('a[data-note]')
            if (link !== null) {
              const linkedId = link.dataset.note
              if (linkedId !== undefined && link.dataset.gone === undefined) {
                onOpenNote(linkedId)
              }
              return
            }

            /*
             * A voice's name, on a line or on the summary line: name it. Caught
             * before the details element sees the click, so naming somebody on
             * the folded block does not also unfold it.
             */
            const voice = target.closest<HTMLElement>('[data-speaker^="v"]')
            const owner = voice?.closest<HTMLElement>('[data-transcript]') ?? null
            if (voice !== null && owner !== null && /^v\d+$/.test(voice.dataset.speaker ?? '')) {
              event.preventDefault()
              const box = voice.getBoundingClientRect()
              setRenaming({
                transcript: owner,
                voice: voice.dataset.speaker ?? '',
                name: (voice.textContent ?? '').trim(),
                at: { left: box.left, top: box.bottom + 4 }
              })
              return
            }

            // The cross on a transcript's summary line. Caught before the
            // details element sees the click, so asking to delete does not also
            // fold or unfold the thing being deleted.
            const drop = target.closest<HTMLElement>('[data-drop="transcript"]')
            if (drop !== null) {
              event.preventDefault()
              const block = drop.closest<HTMLElement>('[data-transcript]')
              if (block !== null) {
                setPendingDrop(block)
              }
              return
            }

            /*
             * Flag every action point the summary listed, or take them all off.
             *
             * The lines it acts on are the ones the summary wrote - `data-action`
             * - not whatever sits under the heading, so a line typed in among
             * them afterwards is left alone in both directions.
             */
            const flagAll = target.closest<HTMLElement>('[data-flag-all]')
            if (flagAll !== null) {
              const section = flagAll.closest<HTMLElement>('[data-summary]')
              const lines =
                section === null
                  ? []
                  : Array.from(section.querySelectorAll<HTMLElement>('p[data-action]'))
              const flagging = lines.some((line) => line.dataset.alert === undefined)
              for (const line of lines) {
                if (flagging) {
                  if (line.dataset.alert === undefined) {
                    line.dataset.alert = '1'
                    line.dataset.alertId = newId('alert')
                  }
                } else {
                  delete line.dataset.alert
                  delete line.dataset.alertId
                }
              }
              if (section !== null) {
                applySummaryBlocks(section)
              }
              onBodyInput()
              return
            }

            /*
             * A timestamp beside a screenshot or a marked line: go and read what
             * was being said then. Caught before anything else, because the label
             * sits inside ordinary prose and a click on it must not also count as
             * a click on the paragraph.
             */
            const stamp = target.closest<HTMLElement>('[data-at-label]')
            if (stamp !== null) {
              // A block wears its label inside itself and an image wears it
              // beside itself, so the owner is whichever of the two is there.
              const owner =
                stamp.closest<HTMLElement>('[data-at]') ??
                (stamp.previousElementSibling instanceof HTMLElement
                  ? stamp.previousElementSibling
                  : null)
              if (owner !== null) {
                jumpToMoment(owner)
              }
              return
            }

            /*
             * The two offers on a transcribed recording, caught before the block
             * itself so that clicking a word on it does not also mean "transcribe".
             *
             * Running it again is not destructive - it replaces the transcript
             * with a fresh one from the same audio, which is the whole reason the
             * audio is still here. Discarding is, so it goes through the dialog.
             */
            // The language, flipped before transcribing - and nothing else:
            // this click must not also mean "transcribe".
            const flip = target.closest<HTMLElement>('[data-language-toggle]')
            if (flip !== null) {
              const block = flip.closest<HTMLElement>('[data-recording]')
              const root = bodyRef.current
              if (block !== null && root !== null) {
                const next = otherLanguage(block.dataset.language === 'en' ? 'en' : 'sv')
                block.dataset.language = next
                rememberLanguage(next)
                applyRecordingBlocks(root)
                onBodyInput()
              }
              return
            }
            // Transcribe again in the other language, for a wrong guess.
            const switched = target.closest<HTMLElement>('[data-retranscribe-as]')
            if (switched !== null) {
              const block = switched.closest<HTMLElement>('[data-recording]')
              if (block !== null) {
                block.dataset.language = switched.dataset.retranscribeAs === 'en' ? 'en' : 'sv'
                void transcribeBlock(block)
              }
              return
            }
            const again = target.closest<HTMLElement>('[data-retranscribe]')
            if (again !== null) {
              const block = again.closest<HTMLElement>('[data-recording]')
              if (block !== null) {
                void transcribeBlock(block)
              }
              return
            }
            const trim = target.closest<HTMLElement>('[data-trim]')
            if (trim !== null) {
              const block = trim.closest<HTMLElement>('[data-recording]')
              if (block !== null) {
                setPendingTrim(block)
              }
              return
            }
            /*
             * Move it somewhere else, caught before the block itself so that a
             * click on the words does not also mean "transcribe".
             *
             * The picker opens where the control is rather than in the middle of
             * the window: what is being moved is the thing you just clicked, and
             * a dialog somewhere else makes you check which one it meant.
             */
            const move = target.closest<HTMLElement>('[data-move-note]')
            if (move !== null) {
              const block = move.closest<HTMLElement>('[data-recording]')
              if (block !== null) {
                const box = move.getBoundingClientRect()
                setMoved(null)
                setMoving({ block, at: { left: box.left, top: box.bottom + 4 } })
              }
              return
            }
            const discard = target.closest<HTMLElement>('[data-discard]')
            if (discard !== null) {
              const block = discard.closest<HTMLElement>('[data-recording]')
              if (block !== null) {
                setPendingAudioDrop(block)
              }
              return
            }

            // A recording that has not been turned into text yet: clicking it
            // is how you ask for that. A transcribed block answers on its two
            // controls above rather than anywhere on itself, and a lost one has
            // nothing left to offer.
            const recording = target.closest<HTMLElement>('[data-recording]')
            if (recording !== null) {
              const state = recording.dataset.state ?? 'recorded'
              if (state === 'recorded' || state === 'failed') {
                void transcribeBlock(recording)
              }
              return
            }

            // A click anywhere in a drawing block opens the drawing, image and
            // label alike, which is what "click to open" promises.
            const canvas = target.closest('[data-canvas]')
            if (canvas !== null) {
              const id = (canvas as HTMLElement).dataset.canvas
              if (id !== undefined && id.length > 0) {
                setSelectedImage(null)
                setOpenDrawingId(id)
                return
              }
            }
            setSelectedImage(target.tagName === 'IMG' ? (target as HTMLImageElement) : null)
          }}
        />

        {/*
          What points AT this note.
          
          Below the text rather than beside it: it is not part of what the note
          says, it is a fact about where the note sits. And absent entirely when
          nothing links here - an empty "mentioned in" heading on every note would
          be a permanent reminder of a feature instead of a use of it.
        */}
        {mentions.length > 0 && (
          <div className="backlinks">
            {/*
              The heading is the control. It already carries the count, so
              collapsing hides the rows without hiding the fact that they exist -
              which is the whole reason a footnote may be folded away at all.

              A hub note is mentioned by every note it lists, so the panel there
              was a second copy of the note's own body, several rows deep, with
              no way to put it away.
            */}
            <button
              type="button"
              className="backlinks-label"
              aria-expanded={mentionsOpen}
              onClick={onToggleMentions}
              title={mentionsOpen ? 'Hide what points here' : 'Show what points here'}
            >
              <span className={`backlinks-caret${mentionsOpen ? ' is-open' : ''}`} aria-hidden>
                &#9656;
              </span>
              Mentioned in {mentions.length === 1 ? '1 note' : `${mentions.length} notes`}
            </button>
            {mentionsOpen && (
              <div className="backlinks-rows">
                {mentions.map((mention) => (
                  <button
                    key={mention.note.id}
                    type="button"
                    className="backlink"
                    onClick={() => onOpenNote(mention.note.id)}
                    title={`${mention.note.title.length > 0 ? mention.note.title : 'Untitled'} - ${mention.trail}`}
                  >
                    <span className="backlink-title">
                      {mention.note.title.length > 0 ? mention.note.title : 'Untitled'}
                    </span>
                    <span className="backlink-trail">{mention.trail}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  )
}

/**
 * The block directly under the body that `node` sits in.
 *
 * What a new block is placed after. Walking up rather than asking whether the
 * caret's block is a child of the body: inside a list, and inside a column, it is
 * not - and the answer wanted in both cases is the whole list, or the whole row,
 * rather than the last block in the note.
 */
/** How far above a row its strip floats: its own height and a small gap. */
const STRIP_RISE = 34

function topLevel(root: HTMLElement, node: HTMLElement): HTMLElement {
  let current = node
  while (current.parentElement !== null && current.parentElement !== root) {
    current = current.parentElement
  }
  return current
}

/**
 * The blocks directly under the body that a selection covers, in order - or
 * null when it is not a run of whole blocks a row could be made of.
 *
 * Whole blocks, because a row holds blocks: half a paragraph selected puts the
 * whole paragraph in the column. A selection that ends at the very start of a
 * block, which is what a triple-click and a Shift+Down both produce, does not
 * take that block along. Null when the run includes a row already - a row inside
 * a row is the shape `insertColumns` never makes.
 */
function blocksInRange(root: HTMLElement, range: Range): HTMLElement[] | null {
  const elementOf = (node: Node): HTMLElement | null =>
    node instanceof HTMLElement ? node : node.parentElement
  const start = elementOf(range.startContainer)
  const end = elementOf(range.endContainer)
  if (start === null || end === null || !root.contains(start) || !root.contains(end)) {
    return null
  }
  // The body itself as a container: the selection's edges are between blocks.
  const first =
    start === root ? (root.children[range.startOffset] as HTMLElement | undefined) : topLevel(root, start)
  let last =
    end === root ? (root.children[range.endOffset - 1] as HTMLElement | undefined) : topLevel(root, end)
  if (first === undefined || last === undefined) {
    return null
  }
  if (last !== first && end !== root) {
    const lead = document.createRange()
    lead.setStart(last, 0)
    lead.setEnd(range.endContainer, range.endOffset)
    if (lead.toString().length === 0 && lead.cloneContents().querySelector('img') === null) {
      last = last.previousElementSibling as HTMLElement
    }
  }
  const blocks: HTMLElement[] = []
  for (let block: Element | null = first; block !== null; block = block.nextElementSibling) {
    if (!(block instanceof HTMLElement) || block.matches('[data-cols]')) {
      return null
    }
    blocks.push(block)
    if (block === last) {
      return blocks
    }
  }
  return null
}

/**
 * Put the caret in a column, at the end of what is written there.
 *
 * At the START when that line is empty: collapsing to the end of a paragraph
 * whose only child is a `br` puts the caret after the break, which draws it a
 * line below the text it is supposed to be on.
 */
function caretIntoCell(cell: HTMLElement): boolean {
  /*
   * INTO the last line, not just to the end of the last block.
   *
   * The end of a list is a position on the `ul` itself, between items, and the
   * selection reports the `ul` as where it is: no line holds the caret, so the
   * next Tab could not tell which column it was in and did nothing - measured,
   * Tab Tab across a column ending in bullets stopped in that column. The last
   * line in document order is the deepest last item, which is where typing goes.
   *
   * A column that ends in something that is not a line - a divider, a drawing,
   * a recording - gets an empty line after it to land on, the same way a row at
   * the end of a note has one below it.
   */
  const last = cell.lastElementChild
  if (last === null || isSolidBlock(last)) {
    const line = document.createElement('p')
    line.appendChild(document.createElement('br'))
    cell.appendChild(line)
    caretInto(line)
    return true
  }
  const lines = Array.from(cell.querySelectorAll<HTMLElement>('p, h1, h2, h3, h4, li, blockquote')).filter(
    (line) => line.closest('[data-canvas], [data-recording]') === null
  )
  caretInto(lines[lines.length - 1] ?? last)
  return false
}

/**
 * Put the caret in a line.
 *
 * At the end of it by default, and at the start when asked - or when the line is
 * empty, where collapsing to the end would put the caret after the `br` that
 * gives an empty paragraph its height, which draws it a line lower than the text
 * it belongs to.
 */
function caretInto(line: Element, edge: 'start' | 'end' = 'end'): void {
  const range = document.createRange()
  range.selectNodeContents(line)
  range.collapse(edge === 'start' || (line.textContent ?? '').length === 0)
  const selection = window.getSelection()
  selection?.removeAllRanges()
  selection?.addRange(range)
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}
