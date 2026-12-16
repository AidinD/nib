import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Category, NoteMeta, Template } from '@shared/types'
import { NOTE_COLORS } from '@shared/types'
import { noteTitle } from '@shared/templates'
import { hasNextTime, nextTimeCandidates, withCarriedOver } from '@shared/next-time'
import { TemplateModal } from './TemplateModal'

/**
 * A note body as readable text, for showing what a template is about to keep.
 *
 * Built with real DOM rather than a regex over the HTML: the renderer has one,
 * and stripping tags by pattern is how a heading and the paragraph after it end
 * up as one run-on word.
 */
function asPlainText(html: string): string {
  const holder = document.createElement('div')
  holder.innerHTML = html
  return (holder.textContent ?? '').replace(/\s+/g, ' ').trim()
}
import { AlertStrip } from './AlertStrip'
import { UpdateStrip } from './UpdateStrip'
import { HotkeyStrip } from './HotkeyStrip'
import { Launcher } from './Launcher'
import { PracticeStrip } from './PracticeStrip'
import { ConfirmModal } from './ConfirmModal'
import { UNDO_SECONDS, UndoToast } from './UndoToast'
import { heldNoteIds, putBack, takeCategory, takeNote, takeSub, takeTag, takenLabel } from '../lib/undo'
import type { Taken } from '../lib/undo'
import { Editor } from './Editor'
import type { RecordingControl } from './Editor'
import { INBOX_NAME, findInbox, quickTitle } from '@shared/quick-record'
import type { QuickResult, QuickStart } from '@shared/quick-record'
import { replayTitle } from '@shared/replay'
import { lastLanguage } from '../lib/language'
import { ListenControl } from './ListenControl'
import {
  bookmarkListening,
  listenedSince,
  listeningState,
  onListeningChange,
  setListeningMinutes,
  startListening,
  stopListening
} from '../lib/replay'
import { NibMark } from './NibMark'
import { NoteList } from './NoteList'
import { Splitter } from './Splitter'
import { Settings } from './Settings'
import { Sidebar } from './Sidebar'
import { useNib } from '../lib/useNib'
import { useNoteHistory } from '../lib/useNoteHistory'
import {
  archivedHits,
  BODY_SEARCH_MIN,
  audioSize,
  matchesMeta,
  searchTerms,
  snippetFor,
  selectedNotes
} from '../lib/selection'
import { useSearchText } from '../lib/useSearchText'
import type { LauncherRow, Standing } from '../lib/launcher'
import type { ScopeFilter, Selection } from '../lib/selection'
import { LIST_MAX, LIST_MIN, applyPrefs, readPrefs, writePrefs } from '../lib/prefs'
import { setAlertDone } from '../lib/alerts'
import { nextTimeOf, withoutAudio } from '../lib/notes'

/** What is waiting to be confirmed, and everything needed to say it out loud. */
type PendingDelete =
  | { kind: 'note'; note: NoteMeta }
  | { kind: 'category'; category: Category }
  | { kind: 'sub'; categoryId: string; subId: string; name: string }
  | { kind: 'tag'; tagId: string; name: string; notes: number }
  | null

function deleteTitle(pending: NonNullable<PendingDelete>): string {
  if (pending.kind === 'note') {
    return 'Delete this note?'
  }
  if (pending.kind === 'tag') {
    return 'Delete this tag?'
  }
  return pending.kind === 'category' ? 'Delete this category?' : 'Delete this sub-category?'
}

/** "1 note" / "3 notes", so the message never reads "1 notes". */
function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`
}

/**
 * The message says what goes with it, because that is the part that is easy to
 * get wrong: a category takes its notes, a sub-category does not.
 *
 * A category takes its sub-categories too, and the notes counted here include
 * the ones sitting inside them - the category's note list is flat. Saying only
 * the note count left the sub-categories unmentioned in the one dialog whose
 * whole job is to say what is about to be lost.
 *
 * The archived ones are counted in the total and then called out, for the same
 * reason. Archiving promises "not gone", and a delete that silently takes the
 * archive with it breaks that promise - quietly, since the sidebar has been
 * showing a smaller number all along.
 */
function deleteMessage(pending: NonNullable<PendingDelete>): string {
  if (pending.kind === 'note') {
    const title = pending.note.title.trim()
    return `"${title.length > 0 ? title : 'Untitled'}" and its text will be deleted.`
  }
  if (pending.kind === 'category') {
    const noteCount = pending.category.notes.length
    const subCount = pending.category.subs.length
    if (noteCount === 0 && subCount === 0) {
      return `"${pending.category.name}" will be deleted. Undo brings it back for a few seconds after.`
    }
    const notes = plural(noteCount, 'note', 'notes')
    const contents =
      subCount > 0 ? `${plural(subCount, 'sub-category', 'sub-categories')} and ${notes}` : notes
    const archived = pending.category.notes.filter((note) => note.archived).length
    const aside = archived > 0 ? `, ${archived} of them archived,` : ''
    return `"${pending.category.name}" and the ${contents} inside it${aside} will be deleted. Undo brings it all back for a few seconds after.`
  }
  if (pending.kind === 'tag') {
    // Worth saying out loud, because it is the opposite of what deleting
    // usually means here: the notes keep the id, so re-creating the tag with
    // the same name brings every chip back. Nothing is lost, it stops showing.
    const on = pending.notes > 0 ? ` It is on ${plural(pending.notes, 'note', 'notes')}.` : ''
    return `"${pending.name}" will stop appearing.${on} The notes themselves keep it, so making the tag again brings it back.`
  }
  return `"${pending.name}" will be deleted. The notes in it stay, and move up to the category.`
}

export function App(): React.JSX.Element {
  const { index, loaded, ops } = useNib()
  const [selection, setSelection] = useState<Selection>({ kind: 'all' })
  const [scope, setScope] = useState<ScopeFilter>('all')
  const [search, setSearch] = useState('')
  /*
   * Whether a search is allowed to reach into the archive.
   *
   * Off by default and NOT remembered between launches: filing something away
   * has to mean it stays away, and a preference silently left on from last week
   * would undo that. It is a widening of one search, not a mode.
   */
  const [includeArchived, setIncludeArchived] = useState(false)
  const [activeNoteId, setActiveNoteId] = useState<string | null>(null)
  const [prefs, setPrefs] = useState(readPrefs)
  // Set when arriving from the alert strip: the editor scrolls to this block and
  // flashes it once, then clears the request.
  const [focusAlertId, setFocusAlertId] = useState<string | null>(null)
  /*
   * The deletion waiting to be confirmed - a category, a sub-category or a tag.
   * A note is deleted at once and offered back instead: see lib/undo.ts. A
   * category keeps the question because it is the one place it says something
   * worth reading first - how many notes and sub-categories go with it.
   */
  const [pendingDelete, setPendingDelete] = useState<PendingDelete>(null)
  /** The last delete, while it can still be taken back - see UndoToast. */
  const [undo, setUndo] = useState<{ id: number; label: string; taken: Taken; active: string | null } | null>(null)
  const undoRef = useRef<{ taken: Taken; timer: ReturnType<typeof setTimeout> } | null>(null)
  /** The note being turned into a template, while the dialog is up. */
  const [savingTemplate, setSavingTemplate] = useState<NoteMeta | null>(null)
  /** Its body, read once the dialog opens. Null while the read is in flight. */
  const [templateBody, setTemplateBody] = useState<string | null>(null)
  /** Whether Ctrl+K is up. Never remembered - it is a keystroke, not a mode. */
  const [launcherOpen, setLauncherOpen] = useState(false)
  /**
   * How much audio each note is holding, read off the recordings folder.
   *
   * Refreshed on launch and after anything that could change it, rather than
   * watched: the folder only changes when this app records, discards, trims or
   * moves something, and all four are things the window did. A watcher for a
   * directory only we write to is machinery that can go wrong for no gain.
   */
  const [audio, setAudio] = useState<Map<string, number>>(new Map())
  /**
   * The files themselves, kept beside the sizes and used only to delete them.
   *
   * Separate from the sizes because everything downstream - the rail row, the
   * chip, the ordering - wants a number, and one map of objects would make every
   * one of those read `?.bytes ?? 0`.
   */
  const [audioFiles, setAudioFiles] = useState<Map<string, string[]>>(new Map())
  const refreshAudio = useCallback(() => {
    void window.nib.audioByNote().then((rows) => {
      setAudio(new Map(rows.map((row) => [row.noteId, row.bytes])))
      setAudioFiles(new Map(rows.map((row) => [row.noteId, row.paths])))
    })
  }, [])
  useEffect(refreshAudio, [refreshAudio])

  /** The note whose audio is waiting to be thrown away, and what it would cost. */
  const [pendingAudio, setPendingAudio] = useState<{ note: NoteMeta; bytes: number } | null>(null)
  const searchRef = useRef<HTMLInputElement | null>(null)

  /*
   * The note text, once a search has asked for it.
   *
   * Empty until then, and `selectedNotes` behaves as it always did without it -
   * so the list is never held back waiting for a read. The first search fills it
   * in about thirty milliseconds and the results widen.
   */
  const bodies = useSearchText(index, search)

  const notes = useMemo(
    () => selectedNotes(index, selection, scope, search, includeArchived, bodies, audio),
    [index, selection, scope, search, includeArchived, bodies, audio]
  )

  const archived = useMemo(
    () => archivedHits(index, selection, scope, search, bodies),
    [index, selection, scope, search, bodies]
  )

  /*
   * What a card shows when the search matched deeper in the note.
   *
   * Only then: a note whose title or preview holds the needle already shows it,
   * and replacing the preview there would hide the beginning of the note for no
   * gain. Built for the notes on screen rather than for the notebook, so the
   * cost is a handful of string searches.
   */
  const snippets = useMemo(() => {
    const terms = searchTerms(search)
    const found = new Map<string, string>()
    if (terms.length === 0 || terms[0].length < BODY_SEARCH_MIN) {
      return found
    }
    for (const note of notes) {
      // Already visible on the card: the word is in the title or the opening.
      if (matchesMeta(note, terms)) {
        continue
      }
      const body = bodies.get(note.id)
      if (body === undefined) {
        continue
      }
      const snippet = snippetFor(body.text, terms)
      if (snippet.length > 0) {
        found.set(note.id, snippet)
      }
    }
    return found
  }, [notes, bodies, search])

  // Clearing the search puts the archive back out of reach, so the next search
  // starts clean rather than inheriting a decision made about a different one.
  useEffect(() => {
    if (search.trim().length === 0 && includeArchived) {
      setIncludeArchived(false)
    }
  }, [search, includeArchived])

  /**
   * The folder the note list is pointing at, when it is one a note can go in.
   *
   * Null in every other selection - Recent, Sticky, a tag - because those are
   * views over notes rather than places to put one, and a note has to be filed
   * somewhere real.
   */
  const standing: Standing | null = useMemo(
    () =>
      selection.kind === 'category'
        ? { categoryId: selection.categoryId, subId: null }
        : selection.kind === 'sub'
          ? { categoryId: selection.categoryId, subId: selection.subId }
          : null,
    [selection]
  )

  const activeNote = useMemo(
    () =>
      index.categories.flatMap((category) => category.notes).find((note) => note.id === activeNoteId) ??
      null,
    [index, activeNoteId]
  )

  // A note that vanished - deleted here, or removed by another machine's sync -
  // must not leave the editor holding a note that no longer exists.
  useEffect(() => {
    if (activeNoteId !== null && activeNote === null) {
      setActiveNoteId(null)
    }
  }, [activeNote, activeNoteId])

  useEffect(() => {
    applyPrefs(prefs)
    writePrefs(prefs)
  }, [prefs])

  /**
   * Ctrl+Shift+F puts the caret in the search field, wherever it was.
   *
   * On the window rather than on the field, because the point is to reach the
   * field from the note you are typing in - which is also why it has to
   * preventDefault before the editor sees the keystroke. Existing text is
   * selected, so the shortcut starts a new search as readily as it revisits one.
   */
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.ctrlKey && event.shiftKey && event.code === 'KeyF') {
        event.preventDefault()
        searchRef.current?.focus()
        searchRef.current?.select()
      }
      /*
       * Ctrl+K, the same key it is in Helm and for the same reasons.
       *
       * A toggle rather than an open, so the key that summoned it dismisses it -
       * and preventDefault before the editor sees it, since the point is to reach
       * this from inside a note you are typing in.
       */
      if (event.ctrlKey && !event.shiftKey && !event.altKey && event.code === 'KeyK') {
        event.preventDefault()
        setLauncherOpen((open) => !open)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [])

  /**
   * Making a note, wherever the request came from.
   *
   * One function because there are now two doors into it - the list's own add
   * field and Ctrl+K - and the awaited write below is the kind of detail that
   * gets copied wrong the second time. It is load-bearing: opening the note while
   * its body was still being written meant the editor read the file before it
   * existed and drew an empty note, which came back only if you left and
   * returned, so the template looked like it had done nothing.
   *
   * A template names the note and fills it in. An empty note asking you to
   * remember the shape is an empty note, and typing the same title format every
   * week is the other half of why it never gets written.
   */
  const createNote = async (
    target: { categoryId: string; subId: string | null },
    template: Template | undefined,
    typed: string
  ): Promise<string> => {
    const named = noteTitle(typed, template)
    /*
     * Last time's "Till nästa gång", carried into a template that has the
     * section - read before the note exists, so it cannot find itself. From the
     * notes made with the same template's tags, so a 1-1 follows the previous 1-1.
     */
    let body = template?.body ?? ''
    if (template !== undefined && hasNextTime(body)) {
      const candidates = nextTimeCandidates(
        index.categories.flatMap((category) => category.notes),
        target,
        template.tags ?? []
      )
      const docs = await window.nib.readNotes(candidates.map((note) => note.id))
      for (const candidate of candidates) {
        const doc = docs.find((read) => read.id === candidate.id)
        const lines = doc === undefined ? [] : nextTimeOf(doc.html)
        if (lines.length > 0) {
          body = withCarriedOver(body, lines, candidate.title)
          break
        }
      }
    }
    const id = ops.addNote(target.categoryId, target.subId, named, template?.kind, template?.tags)
    if (template !== undefined && body.length > 0) {
      await window.nib.writeNote({
        id,
        categoryId: target.categoryId,
        subId: target.subId,
        title: named,
        html: body,
        created: Date.now(),
        edited: Date.now()
      })
    }
    setActiveNoteId(id)
    return id
  }

  /*
   * Undo after a delete.
   *
   * One at a time: a second delete lets the first go, as the toast for it is
   * replaced. Letting go tells the main process it may drop the files it was
   * holding; nothing else happens, because the delete already did.
   */
  const letUndoGo = (): void => {
    const current = undoRef.current
    if (current === null) {
      return
    }
    clearTimeout(current.timer)
    undoRef.current = null
    setUndo(null)
    for (const id of heldNoteIds(current.taken)) {
      void window.nib.forgetNote(id)
    }
  }
  const offerUndo = (taken: Taken | null): void => {
    letUndoGo()
    if (taken === null) {
      return
    }
    const timer = setTimeout(letUndoGo, UNDO_SECONDS * 1000)
    undoRef.current = { taken, timer }
    setUndo({ id: Date.now(), label: takenLabel(taken), taken, active: activeNoteId })
  }
  const undoDelete = async (): Promise<void> => {
    const current = undoRef.current
    const shown = undo
    if (current === null || shown === null) {
      return
    }
    clearTimeout(current.timer)
    undoRef.current = null
    setUndo(null)
    // The files first: a row back in the list without its file would open empty.
    for (const id of heldNoteIds(current.taken)) {
      if (!(await window.nib.restoreNote(id))) {
        console.error(`[nib] undo: the note ${id} was no longer held`)
      }
    }
    if (!putBack(index, current.taken).restored) {
      console.error('[nib] undo: there was nowhere left to put it back')
      return
    }
    ops.putBack(current.taken)
    // Pinned notes were unpinned on screen by the delete; their pin is back.
    const notes =
      current.taken.kind === 'note' ? [current.taken.note] : current.taken.kind === 'category' ? current.taken.category.notes : []
    for (const note of notes) {
      if (note.pinned && !note.archived) {
        await window.nib.openSticky(note.id)
      }
    }
    if (shown.active !== null && notes.some((note) => note.id === shown.active)) {
      setActiveNoteId(shown.active)
    }
  }

  const deleteNote = async (note: NoteMeta): Promise<void> => {
    ops.deleteNote(note.id)
    if (note.pinned) {
      await window.nib.closeSticky(note.id)
    }
    await window.nib.deleteNote(note.id)
  }

  /**
   * Archive a note, or bring it back.
   *
   * A pinned note loses its pin on the way in: a sticky window is a note kept in
   * front of you, which is the opposite of what archiving it says, and leaving
   * the two states to disagree would put an archived note back on screen at the
   * next start.
   *
   * The note itself is untouched - same file, same category - so restoring it is
   * the same click the other way, and there is nothing to undo.
   */
  const archiveNote = async (note: NoteMeta): Promise<void> => {
    ops.setArchived(note.id, !note.archived)
    if (!note.archived && note.pinned) {
      ops.setPinned(note.id, false)
      await window.nib.closeSticky(note.id)
    }
  }

  /** Deleting a category takes its notes' files with it, not just the index rows. */
  const deleteCategory = async (category: Category): Promise<void> => {
    ops.deleteCategory(category.id)
    for (const note of category.notes) {
      if (note.pinned) {
        await window.nib.closeSticky(note.id)
      }
      await window.nib.deleteNote(note.id)
    }
  }

  /**
   * Tick off an action point, from the strip or from the review list.
   *
   * A null id means the whole note is the action point, which is simply
   * unflagged; a block keeps its mark and is set done.
   */
  const tickAlert = async (note: NoteMeta, alertId: string | null, done = true): Promise<void> => {
    if (alertId === null) {
      // The note itself: dealt with, and still marked as having been an action
      // point. Clearing it altogether is the card's flag, one more click on.
      ops.setFlag(note.id, done ? 'done' : 'open')
      return
    }
    const result = await setAlertDone(note, alertId, done)
    if (result !== null) {
      ops.patchNoteMeta(note.id, { alerts: result.alerts, edited: result.edited })
    }
  }

  /**
   * Show a note where it lives, not just in the editor.
   *
   * Opening an action point from the strip used to load the note and leave the
   * rest of the window where it was, so the note appeared with no clue as to
   * which category it came from - and the list beside it was still showing
   * something else entirely.
   *
   * Three things could hide it once we get there, and all three are cleared:
   * a collapsed category, a scope filter the note is not in, and a search that
   * it does not match. Landing on an empty list is worse than not navigating.
   */
  const revealNote = (note: NoteMeta): void => {
    const category = index.categories.find((candidate) => candidate.id === note.categoryId)
    if (category !== undefined && scope !== 'all' && category.scope !== scope) {
      setScope('all')
    }
    if (search.trim().length > 0) {
      setSearch('')
    }
    if (category !== undefined && !category.open && note.subId !== null) {
      ops.setCategoryOpen(note.categoryId, true)
    }
    setSelection(
      note.subId === null
        ? { kind: 'category', categoryId: note.categoryId }
        : { kind: 'sub', categoryId: note.categoryId, subId: note.subId }
    )
    setActiveNoteId(note.id)
  }

  /**
   * Point the sidebar and the list at a folder.
   *
   * The same three things `revealNote` clears, minus the note: a scope filter
   * the folder is not in, a search that would empty the list, and a collapsed
   * parent. Arriving at a list you cannot see is worse than not arriving.
   */
  const showPlace = (categoryId: string, subId: string | null): void => {
    const category = index.categories.find((candidate) => candidate.id === categoryId)
    if (category !== undefined && scope !== 'all' && category.scope !== scope) {
      setScope('all')
    }
    if (search.trim().length > 0) {
      setSearch('')
    }
    if (category !== undefined && !category.open && subId !== null) {
      ops.setCategoryOpen(categoryId, true)
    }
    setSelection(
      subId === null ? { kind: 'category', categoryId } : { kind: 'sub', categoryId, subId }
    )
  }

  /*
   * The trail of notes visited, walked with the mouse's side buttons or
   * Alt+Arrow.
   *
   * Recorded from an effect on the open note rather than at each place that opens
   * one - a card, a link in the text, the action-point strip, a fresh note - so
   * there is no path that navigates without being recorded, and no list of call
   * sites to keep in step.
   */
  const history = useNoteHistory((noteId) => {
    const target = index.categories
      .flatMap((category) => category.notes)
      .find((candidate) => candidate.id === noteId)
    if (target !== undefined) {
      revealNote(target)
    }
  })

  useEffect(() => {
    if (activeNoteId !== null) {
      history.visit(activeNoteId)
    }
  }, [activeNoteId, history.visit])

  /** Pinning a note is what produces its sticky window, and unpinning closes it. */
  const togglePin = async (note: NoteMeta): Promise<void> => {
    ops.togglePin(note.id)
    if (note.pinned) {
      await window.nib.closeSticky(note.id)
    } else {
      await window.nib.openSticky(note.id)
    }
  }

  // A sticky window is the note's pin: if the window goes, so does the pin.
  useEffect(() => {
    return window.nib.onStickyClosed((noteId) => {
      ops.setPinned(noteId, false)
    })
  }, [ops])

  /**
   * What a Ctrl+K row does when it is chosen.
   *
   * The row is data and this is the only place that acts on it, so the palette
   * itself has no idea how a note is made or how the sidebar is moved. Every
   * branch ends somewhere visible: nothing selected silently.
   */
  const runLauncherRow = (row: LauncherRow): void => {
    if (row.kind === 'open' && row.noteId !== undefined) {
      const target = index.categories
        .flatMap((category) => category.notes)
        .find((candidate) => candidate.id === row.noteId)
      if (target !== undefined) {
        revealNote(target)
      }
      return
    }
    if (row.kind === 'goto') {
      if (row.tagId !== undefined) {
        setSelection({ kind: 'tag', tagId: row.tagId })
        return
      }
      if (row.place !== undefined) {
        showPlace(row.place.categoryId, row.place.subId)
      }
      return
    }
    if (row.kind === 'new' && row.place !== undefined) {
      const template = index.templates.find((candidate) => candidate.id === row.templateId)
      // The list follows the note, so the new note is not made into a folder
      // that is nowhere on screen - which reads as nothing having happened.
      showPlace(row.place.categoryId, row.place.subId)
      void createNote(
        { categoryId: row.place.categoryId, subId: row.place.subId },
        template,
        row.typed ?? ''
      )
    }
  }

  /**
   * Throw away a note's audio without opening it.
   *
   * The block STAYS, marked as having lost its file. It says where the meeting
   * was and how long it ran, and a note whose recording simply vanished reads as
   * one that lost something rather than one you tidied.
   *
   * The note is read and written here rather than in the editor, because the
   * whole point of a housekeeping list is acting on notes you are not in. When
   * it happens to be the open one, the editor reloads it from the index change.
   */
  const discardAudio = async (note: NoteMeta): Promise<void> => {
    const doc = await window.nib.readNote(note.id)
    /*
     * The FOLDER decides what gets deleted, not the note.
     *
     * A file the note has no block for is the kind that accumulates: the startup
     * sweep will not take it either, because the note it is named after still
     * exists. Clearing a card out has to mean clearing its bytes, so the list
     * from the folder is the list that is deleted - and the note's own blocks
     * are added to it, for a block left pointing somewhere unexpected.
     */
    const marked = doc === null ? { html: '', paths: [] } : withoutAudio(doc.html)
    const paths = new Set([...(audioFiles.get(note.id) ?? []), ...marked.paths])
    // The files first: a delete that failed must not leave a note claiming its
    // audio is gone when it is still on disk and still costing the space.
    for (const path of paths) {
      await window.nib.deleteRecording(path)
    }
    if (doc !== null) {
      const edited = await window.nib.writeNote({ ...doc, html: marked.html })
      ops.patchNoteMeta(note.id, { edited })
    }
    refreshAudio()
  }

  const confirmDelete = async (): Promise<void> => {
    const pending = pendingDelete
    setPendingDelete(null)
    if (pending === null) {
      return
    }
    if (pending.kind === 'note') {
      const taken = takeNote(index, pending.note.id)
      await deleteNote(pending.note)
      offerUndo(taken)
    } else if (pending.kind === 'category') {
      const taken = takeCategory(index, pending.category.id)
      await deleteCategory(pending.category)
      offerUndo(taken)
    } else if (pending.kind === 'tag') {
      const taken = takeTag(index, pending.tagId)
      ops.deleteTag(pending.tagId)
      // The list you were looking at just stopped existing.
      if (selection.kind === 'tag' && selection.tagId === pending.tagId) {
        setSelection({ kind: 'all' })
      }
      offerUndo(taken)
    } else {
      const taken = takeSub(index, pending.categoryId, pending.subId)
      ops.deleteSub(pending.categoryId, pending.subId)
      offerUndo(taken)
    }
  }


  /*
   * Quick record - what the Ctrl+Alt+, prompt asks of this window.
   *
   * On `window` because the main process calls it with `executeJavaScript`,
   * which hands back the answer as the call's own value. Refs throughout: the
   * functions are installed once and must see this render's index, not the one
   * from when they were installed.
   */
  const recordingControl = useRef<RecordingControl | null>(null)
  const quickIndex = useRef(index)
  quickIndex.current = index
  const quickReveal = useRef(revealNote)
  quickReveal.current = revealNote
  useEffect(() => {
    /*
     * Not before the index is in. The main process takes "installed" to mean
     * "ready", and a start before the load would find no Inbox in the EMPTY
     * placeholder, add one, and save an index holding only that - over the real
     * one, in a synced folder.
     */
    if (!loaded) {
      return
    }
    const api = {
      start: async (request: QuickStart): Promise<QuickResult> => {
        const control = recordingControl.current
        if (control === null) {
          return { ok: false, error: 'Nib is still starting.' }
        }
        if (control.recordingNoteId() !== null) {
          return { ok: false, error: 'Already recording.' }
        }
        // The Inbox folder, made the first time. Found by name, so one renamed
        // away is simply replaced - see quick-record.ts.
        const categoryId = findInbox(quickIndex.current) ?? ops.addCategory(INBOX_NAME)
        const title = quickTitle(request.name)
        const noteId = ops.addNote(categoryId, null, title)
        // No language: it is chosen when the recording is transcribed - see
        // lib/language.ts. Labelled with the last one used until then.
        const started = await control.start(noteId, lastLanguage(), Number(request.lead) || 0)
        if (!started.ok) {
          // An empty note for a recording that never began is only clutter.
          ops.deleteNote(noteId)
          return started
        }
        // Opened, so the note is in front of you whenever you come back to the
        // window - without bringing the window forward over the call.
        setScope('all')
        setSearch('')
        setSelection({ kind: 'category', categoryId })
        setActiveNoteId(noteId)
        return { ok: true, noteId, title }
      },
      stop: async (): Promise<{ ok: boolean; error?: string }> =>
        recordingControl.current?.stop() ?? { ok: false, error: 'Nib is still starting.' },
      reveal: (): void => {
        const noteId = recordingControl.current?.recordingNoteId() ?? null
        const target = quickIndex.current.categories
          .flatMap((category) => category.notes)
          .find((candidate) => candidate.id === noteId)
        if (target !== undefined) {
          quickReveal.current(target)
        }
      }
    }
    ;(window as unknown as { __nibQuick?: typeof api }).__nibQuick = api
    return () => {
      delete (window as unknown as { __nibQuick?: typeof api }).__nibQuick
    }
    // `ops` is rebuilt every render but only ever closes over `mutate`, which is stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loaded])

  /*
   * Listening - the buffer of the last minutes, and saving it. See
   * lib/replay.ts and DECISIONS 2026-12-07.
   *
   * A save lands in a new Inbox note titled with the span it covers, and is
   * transcribed at once. From the Save button the note is opened, the way quick
   * record opens its note; from Ctrl+Alt+S it is not, because that key is
   * pressed from inside a call, maybe while typing in another note, and a
   * window that changes note under the caret loses the sentence being written.
   */
  const [saveProgress, setSaveProgress] = useState<number | null>(null)
  const [listenFlash, setListenFlash] = useState<string | null>(null)
  const [listenError, setListenError] = useState<string | null>(null)
  const [confirmStopListening, setConfirmStopListening] = useState(false)
  const [confirmCloseListening, setConfirmCloseListening] = useState(false)
  const flashTimer = useRef(0)
  const flash = useCallback((text: string) => {
    window.clearTimeout(flashTimer.current)
    setListenFlash(text)
    flashTimer.current = window.setTimeout(() => setListenFlash(null), 2500)
  }, [])
  const savingListen = useRef(false)

  const listen = useCallback(async (): Promise<void> => {
    setListenError(null)
    try {
      await startListening(prefs.listenMinutes)
    } catch (error) {
      setListenError(error instanceof Error ? error.message : String(error))
    }
  }, [prefs.listenMinutes])

  useEffect(() => {
    setListeningMinutes(prefs.listenMinutes)
  }, [prefs.listenMinutes])

  const askStopListening = useCallback(() => {
    if (listeningState().seconds > 60) {
      setConfirmStopListening(true)
    } else {
      void stopListening()
    }
  }, [])

  const saveListened = useCallback(
    async (open: boolean): Promise<{ ok: boolean; error?: string }> => {
      const control = recordingControl.current
      if (control === null) {
        return { ok: false, error: 'Nib is still starting.' }
      }
      const state = listeningState()
      if (!state.on) {
        return { ok: false, error: 'Nib is not listening.' }
      }
      if (savingListen.current) {
        return { ok: false, error: 'Already saving.' }
      }
      if (state.seconds < 1) {
        return { ok: false, error: 'Nothing has been heard yet.' }
      }
      savingListen.current = true
      let noteId: string | null = null
      window.nib.replay.saving(true)
      setSaveProgress(0)
      try {
        const categoryId = findInbox(quickIndex.current) ?? ops.addCategory(INBOX_NAME)
        noteId = ops.addNote(categoryId, null, replayTitle(listenedSince(), Date.now()))
        if (open) {
          setScope('all')
          setSearch('')
          setSelection({ kind: 'category', categoryId })
          setActiveNoteId(noteId)
        }
        const result = await control.saveListening(noteId, lastLanguage(), (fraction) => {
          setSaveProgress(fraction)
          window.nib.replay.saving(true, fraction)
        })
        if (!result.ok) {
          ops.deleteNote(noteId)
          setListenError(result.error)
          return result
        }
        flash(`Saved ${Math.max(1, Math.round(result.seconds / 60))} min to ${INBOX_NAME}`)
        if (result.partial !== undefined) {
          setListenError(`only part of the buffer could be saved (${Math.round(result.seconds / 60)} min): ${result.partial}`)
        }
        return { ok: true }
      } catch (error) {
        const why = error instanceof Error ? error.message : String(error)
        setListenError(`The buffer could not be saved: ${why}`)
        if (noteId !== null) {
          ops.deleteNote(noteId)
        }
        return { ok: false, error: why }
      } finally {
        savingListen.current = false
        window.nib.replay.saving(false)
        setSaveProgress(null)
      }
    },
    // `ops` is rebuilt every render but only ever closes over `mutate`, which is stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [flash]
  )

  const bookmarkNow = useCallback((): { ok: boolean; error?: string } => {
    // Said in the corner box as well, which is what is on screen when the key
    // is pressed from inside a call - see main/corner.ts.
    if (recordingControl.current?.bookmark() === true) {
      flash('Bookmark in the recording')
      window.nib.replay.bookmarked({ count: 0, recording: true })
      return { ok: true }
    }
    if (bookmarkListening()) {
      flash('Bookmarked')
      window.nib.replay.bookmarked({ count: listeningState().bookmarks, recording: false })
      return { ok: true }
    }
    return { ok: false, error: 'Nothing is listening or recording.' }
  }, [flash])

  /*
   * What the main process calls from Ctrl+Alt+S, Ctrl+Alt+B and the quick
   * prompt's Save, and what it is told whenever listening changes - so the keys
   * are registered only while they mean something, and the taskbar ring is true.
   */
  const saveListenedRef = useRef(saveListened)
  saveListenedRef.current = saveListened
  const bookmarkRef = useRef(bookmarkNow)
  bookmarkRef.current = bookmarkNow
  useEffect(() => {
    const api = {
      save: () => saveListenedRef.current(false),
      bookmark: () => bookmarkRef.current(),
      state: () => listeningState(),
      saving: () => savingListen.current
    }
    ;(window as unknown as { __nibReplay?: typeof api }).__nibReplay = api
    const report = (): void => {
      const state = listeningState()
      window.nib.replay.report({
        listening: state.on,
        seconds: state.seconds,
        bookmarks: state.bookmarks,
        held: state.held
      })
    }
    report()
    const off = onListeningChange(report)
    // Not while it is off: nothing to say, and an idle app should stay idle.
    const timer = window.setInterval(() => {
      if (listeningState().on) {
        report()
      }
    }, 5000)
    return () => {
      off()
      window.clearInterval(timer)
      delete (window as unknown as { __nibReplay?: typeof api }).__nibReplay
    }
  }, [])

  return (
    <div className="app">
      <header className="app-header">
        {/* Frameless window: this row is the drag handle. */}
        <div className="brand">
          <NibMark />
          <span className="wordmark">Nib</span>
          <span className="version">v{__APP_VERSION__}</span>
        </div>
        <div className="header-right">
          <div className="search-field">
            <input
              ref={searchRef}
              className="search"
              placeholder="Search notes  (Ctrl+Shift+F)"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              onKeyDown={(event) => {
                // Escape clears rather than merely blurring: a stale filter you
                // cannot see the end of is worse than no filter.
                if (event.key === 'Escape') {
                  setSearch('')
                }
              }}
            />
            {search.length > 0 && (
              <button
                type="button"
                className="search-clear"
                title="Clear the search"
                onClick={() => {
                  setSearch('')
                  searchRef.current?.focus()
                }}
              >
                ×
              </button>
            )}
          </div>
          {/*
            A shortcut nobody knows about is a shortcut nobody uses.
            
            Helm carries the same hint for the same reason, and it is a button
            rather than a label so the discovery and the use are one click apart
            rather than a thing you read and then have to remember.
          */}
          <ListenControl
            onStart={() => void listen()}
            onStop={askStopListening}
            onSave={() => void saveListened(true)}
            saving={saveProgress}
            flash={listenFlash}
          />
          <button
            type="button"
            className="cmdk-hint"
            title="Quick open: a name, a note, a folder"
            onClick={() => setLauncherOpen(true)}
          >
            Ctrl+K
          </button>
          <Settings prefs={prefs} onChange={setPrefs} />
          <div className="window-controls">
            <button type="button" onClick={() => void window.nib.minimizeWindow()} title="Minimise">
              –
            </button>
            <button
              type="button"
              onClick={() => void window.nib.toggleMaximizeWindow()}
              title="Maximise"
            >
              □
            </button>
            <button
              type="button"
              className="danger"
              onClick={() => {
                // Closing the window ends its page, and the buffer with it.
                if (listeningState().seconds > 60) {
                  setConfirmCloseListening(true)
                } else {
                  void window.nib.closeWindow()
                }
              }}
              title="Close"
            >
              ×
            </button>
          </div>
        </div>
      </header>

      <UpdateStrip />
      <HotkeyStrip />
      {listenError !== null && (
        <div className="update-strip listen-error" role="alert">
          <span>Listen: {listenError}</span>
          <button type="button" className="update-later" onClick={() => setListenError(null)}>
            Dismiss
          </button>
        </div>
      )}
      {confirmCloseListening && (
        <ConfirmModal
          title="Close Nib while listening?"
          message={`Listen holds the last ${Math.max(1, Math.round(listeningState().seconds / 60))} min in memory only, and closing forgets them. Save them first if anything in them matters.`}
          confirmLabel="Close and forget"
          onConfirm={() => {
            setConfirmCloseListening(false)
            void window.nib.closeWindow()
          }}
          onCancel={() => setConfirmCloseListening(false)}
        />
      )}
      {confirmStopListening && (
        <ConfirmModal
          title="Stop listening?"
          message={`The last ${Math.max(1, Math.round(listeningState().seconds / 60))} min are forgotten. Save them first if anything in them matters.`}
          confirmLabel="Stop and forget"
          onConfirm={() => {
            setConfirmStopListening(false)
            void stopListening()
          }}
          onCancel={() => setConfirmStopListening(false)}
        />
      )}

      <AlertStrip
        index={index}
        scope={scope}
        onOpen={(note, alertId) => {
          revealNote(note)
          setFocusAlertId(alertId)
        }}
        onShowAll={() => setSelection({ kind: 'alerts' })}
        onClear={(note, alertId) => void tickAlert(note, alertId)}
      />

      {/* Under the alert strip, never in it: what is owed and what is being
          practised are different claims, and one row holding both means neither.
          See PracticeStrip. */}
      <PracticeStrip
        index={index}
        scope={scope}
        onOpen={(note) => revealNote(note)}
        onShowAll={() => setSelection({ kind: 'practice' })}
      />

      <main className="panes">
        <Sidebar
          index={index}
          audio={audio}
          selection={selection}
          onSelect={setSelection}
          scope={scope}
          onScope={setScope}
          ops={ops}
          onDeleteCategory={(category) => setPendingDelete({ kind: 'category', category })}
          onDeleteSub={(categoryId, subId, name) =>
            setPendingDelete({ kind: 'sub', categoryId, subId, name })
          }
          onDeleteTag={(tagId, name) =>
            setPendingDelete({
              kind: 'tag',
              tagId,
              name,
              notes: index.categories.reduce(
                (total, category) =>
                  total + category.notes.filter((note) => note.tags.includes(tagId)).length,
                0
              )
            })
          }
        />

        <NoteList
          width={prefs.listWidth}
          index={index}
          selection={selection}
          notes={notes}
          snippets={snippets}
          audio={audio}
          onDiscardAudio={(note) =>
            setPendingAudio({ note, bytes: audio.get(note.id) ?? 0 })
          }
          activeNoteId={activeNoteId}
          onOpen={setActiveNoteId}
          onAdd={(title, template) => {
            if (standing !== null) {
              void createNote(standing, template, title)
            }
          }}
          onSaveTemplate={
            activeNote === null
              ? null
              : () => {
                  setSavingTemplate(activeNote)
                  setTemplateBody(null)
                  void window.nib.readNote(activeNote.id).then((doc) => {
                    setTemplateBody(doc?.html ?? '')
                  })
                }
          }
          onDeleteTemplate={(templateId) => ops.deleteTemplate(templateId)}
          onDelete={(note) => {
            // No question first: the toast offers it back - see lib/undo.ts.
            const taken = takeNote(index, note.id)
            void deleteNote(note).then(() => offerUndo(taken))
          }}
          onArchive={(note) => void archiveNote(note)}
          archivedHits={archived}
          includeArchived={includeArchived}
          onIncludeArchived={setIncludeArchived}
          onTogglePin={(note) => void togglePin(note)}
          onReorder={(noteId, landing) => {
            // A drop can be a move and a reorder at once: in the flat lists the
            // card you drop on decides which category the note joins.
            const note = index.categories
              .flatMap((category) => category.notes)
              .find((candidate) => candidate.id === noteId)
            if (note === undefined) {
              return
            }
            if (note.categoryId !== landing.categoryId || note.subId !== landing.subId) {
              ops.moveNote(noteId, landing.categoryId, landing.subId)
            }
            ops.moveNoteBefore(landing.categoryId, noteId, landing.beforeNoteId)
          }}
          onCycleFlag={(note) => ops.cycleFlag(note.id)}
          onTickAlert={(note, alertId, done) => void tickAlert(note, alertId, done)}
          onToggleTag={(note, tagId) => ops.toggleNoteTag(note.id, tagId)}
          onCreateTag={(note, name) => {
            // Created and applied in one go: the moment a tag is worth
            // making is the moment you are looking at the note that needs
            // it, and a trip to Settings and back is where that stops.
            const id = ops.addTag(name, NOTE_COLORS[index.tags.length % NOTE_COLORS.length], '')
            ops.toggleNoteTag(note.id, id)
          }}
        />

        {/*
          The list's width is a drag, not a setting.
          
          It belongs to the thing being sized rather than to a panel three clicks
          away: the reason to widen it is a truncated title you are looking at
          right now. It is remembered per machine, like the editor's measure and
          for the same reason - a width chosen for this screen should not follow
          the notes to another one.
        */}
        <Splitter
          label="Note list width"
          value={prefs.listWidth}
          min={LIST_MIN}
          max={LIST_MAX}
          reset={280}
          onChange={(listWidth) => setPrefs((current) => ({ ...current, listWidth }))}
        />

        <Editor
          index={index}
          note={activeNote}
          measure={prefs.measure}
          mentionsOpen={prefs.mentionsOpen}
          onToggleMentions={() =>
            setPrefs((current) => ({ ...current, mentionsOpen: !current.mentionsOpen }))
          }
          focusAlertId={focusAlertId}
          onAlertFocused={() => setFocusAlertId(null)}
          onSaved={(noteId, patch) => ops.patchNoteMeta(noteId, patch)}
          onAudioChanged={refreshAudio}
          recordingControl={recordingControl}
          onTogglePin={(note) => void togglePin(note)}
          onCycleFlag={(note) => ops.cycleFlag(note.id)}
          onOpenNote={(noteId) => {
            // The link carries an id; where it lives is looked up here, because
            // that is what `revealNote` needs to open the right category.
            const target = index.categories
              .flatMap((category) => category.notes)
              .find((candidate) => candidate.id === noteId)
            if (target !== undefined) {
              revealNote(target)
            }
          }}
        />
      </main>

      {loaded && index.categories.length === 0 && (
        <p className="first-run">Add a category in the sidebar to start writing.</p>
      )}

      {savingTemplate !== null && (
        <TemplateModal
          suggestedName={savingTemplate.title}
          tagCount={savingTemplate.tags.length}
          bodyPreview={templateBody === null ? null : asPlainText(templateBody)}
          onCancel={() => {
            setSavingTemplate(null)
            setTemplateBody(null)
          }}
          onSave={(fields) => {
            const note = savingTemplate
            const body = templateBody
            setSavingTemplate(null)
            setTemplateBody(null)
            // Read when the dialog opened rather than now, so what was shown is
            // exactly what gets saved. Reading again here would let a note edited
            // in another window between opening and confirming produce a template
            // nobody looked at.
            if (body === null || body.trim().length === 0) {
              return
            }
            ops.addTemplate({
              name: fields.name,
              title: fields.title,
              description: fields.description,
              body,
              tags: [...note.tags]
            })
          }}
        />
      )}

      {launcherOpen && (
        <Launcher
          index={index}
          standing={standing}
          onRun={runLauncherRow}
          onClose={() => setLauncherOpen(false)}
        />
      )}

      {/*
        The same warning the block's own control carries, because it is the same
        act with the same cost - and the size, which is the reason somebody came
        to this list at all.
      */}
      {pendingAudio !== null && (
        <ConfirmModal
          title="Släng ljudet?"
          message={
            `${audioSize(pendingAudio.bytes)} försvinner från disken och det går inte att ångra. ` +
            'Transkriptet blir kvar, men inspelningen går inte att transkribera om. ' +
            'Läs igenom transkriptet först: det är hela poängen med att ljudet ligger kvar.'
          }
          confirmLabel="Släng ljudet"
          onConfirm={() => {
            const note = pendingAudio.note
            setPendingAudio(null)
            void discardAudio(note)
          }}
          onCancel={() => setPendingAudio(null)}
        />
      )}

      {undo !== null && <UndoToast key={undo.id} label={undo.label} onUndo={() => void undoDelete()} />}

      {pendingDelete !== null && (
        <ConfirmModal
          title={deleteTitle(pendingDelete)}
          message={deleteMessage(pendingDelete)}
          confirmLabel="Delete"
          onConfirm={() => void confirmDelete()}
          onCancel={() => setPendingDelete(null)}
        />
      )}
    </div>
  )
}
