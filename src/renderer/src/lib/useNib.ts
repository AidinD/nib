import { useCallback, useEffect, useRef, useState } from 'react'
import type { Category, NibIndex, NoteFlag, NoteKind, NoteMeta, Scope, SubCategory, Tag, Template } from '@shared/types'
import { NOTE_COLORS } from '@shared/types'
import { newId } from './notes'
import { putBack } from './undo'
import type { Taken } from './undo'

const EMPTY: NibIndex = { version: 1, categories: [], tags: [], templates: [] }

/**
 * The index, in memory, with every mutation writing straight through to disk.
 *
 * There is no separate "dirty" state for the index: it is small (no note bodies
 * live in it), so a rename or a reorder can just persist immediately. Note
 * bodies are the opposite case and are debounced by the editor instead.
 */
export function useNib(): {
  index: NibIndex
  loaded: boolean
  ops: NibOps
} {
  const [index, setIndex] = useState<NibIndex>(EMPTY)
  const [loaded, setLoaded] = useState(false)
  /*
   * The states we wrote, newest last, so a change event caused by our own write
   * does not clobber newer local edits that have not been persisted yet.
   *
   * Several, not one. Two changes in a row - the Inbox folder and then its
   * note, from Ctrl+Alt+, - are two writes and two change events, and the first
   * event's read can land after the second write was made locally. Compared
   * against the newest write only, that read of our OWN older state looked like
   * an external change and rolled the index back, and the note vanished from the
   * window until something else changed. Measured: one e2e run in seven.
   */
  const ownWrites = useRef<string[]>([])

  /*
   * Bumped by every local change. A read that was already in flight when one
   * was made can only hold the state from before it, so it is dropped: our own
   * write follows, and its change event brings the file back in line. Without
   * this, the index briefly lost the note Ctrl+Alt+, had just made - and the
   * app, seeing its open note gone, closed it.
   */
  const generation = useRef(0)
  /*
   * Our own writes not yet on disk. A read made meanwhile can find the file
   * from before them - not a state we wrote, so it would pass for an external
   * change - and roll the index back. Skipped; the last write's change event
   * reads the file again once it is whole.
   */
  const pending = useRef(0)

  const reload = useCallback(async (first = false) => {
    const asked = generation.current
    const next = await window.nib.loadIndex()
    // Never the first load: there is nothing newer than the file to protect yet.
    if (!first && (asked !== generation.current || pending.current > 0)) {
      return
    }
    const serialised = JSON.stringify(next)
    if (ownWrites.current.includes(serialised)) {
      return
    }
    ownWrites.current = [serialised]
    setIndex(next)
  }, [])

  useEffect(() => {
    void reload(true).finally(() => setLoaded(true))
    return window.nib.onIndexChanged(() => {
      void reload()
    })
  }, [reload])

  /** Apply a pure change to the index, then persist it. */
  const mutate = useCallback((change: (current: NibIndex) => NibIndex) => {
    setIndex((current) => {
      const next = change(current)
      generation.current += 1
      ownWrites.current = [...ownWrites.current, JSON.stringify(next)].slice(-8)
      pending.current += 1
      void window.nib
        .saveIndex(next)
        .catch((error) => {
          console.error('Failed to save the Nib index', error)
        })
        .finally(() => {
          pending.current -= 1
          generation.current += 1
        })
      return next
    })
  }, [])

  const ops = useNibOps(mutate)
  return { index, loaded, ops }
}

export interface NibOps {
  /** Returns the new category's id. */
  addCategory: (name: string) => string
  renameCategory: (categoryId: string, name: string) => void
  deleteCategory: (categoryId: string) => void
  setCategoryOpen: (categoryId: string, open: boolean) => void
  cycleCategoryScope: (categoryId: string) => void
  /** Reorder: place the category just before `beforeCategoryId`, or last when null. */
  moveCategoryBefore: (categoryId: string, beforeCategoryId: string | null) => void
  addSub: (categoryId: string, name: string) => void
  renameSub: (categoryId: string, subId: string, name: string) => void
  deleteSub: (categoryId: string, subId: string) => void
  /** Reorder within a category: place the sub just before `beforeSubId`, or last when null. */
  moveSubBefore: (categoryId: string, subId: string, beforeSubId: string | null) => void
  /** Move a sub, and every note filed in it, into another category. */
  moveSub: (fromCategoryId: string, subId: string, toCategoryId: string) => void
  addNote: (
    categoryId: string,
    subId: string | null,
    title: string,
    kind?: NoteKind,
    tags?: string[]
  ) => string
  deleteNote: (noteId: string) => void
  togglePin: (noteId: string) => void
  /** Cycle the whole note's flag: none, needs you, dealt with. */
  cycleFlag: (noteId: string) => void
  setFlag: (noteId: string, flag: NoteFlag) => void
  setPinned: (noteId: string, pinned: boolean) => void
  /** Out of the way, not gone: filter the note out of every list but Archive. */
  setArchived: (noteId: string, archived: boolean) => void
  moveNote: (noteId: string, categoryId: string, subId: string | null) => void
  /** Reorder within a category: place the note just before `beforeNoteId`, or last when null. */
  moveNoteBefore: (categoryId: string, noteId: string, beforeNoteId: string | null) => void
  patchNoteMeta: (noteId: string, patch: Partial<NoteMeta>) => void
  /** Add a tag to the catalog and return its id. */
  addTag: (name: string, color: string, description: string) => string
  addTemplate: (template: Omit<Template, 'id'>) => string
  editTemplate: (templateId: string, patch: Partial<Omit<Template, 'id'>>) => void
  deleteTemplate: (templateId: string) => void
  editTag: (tagId: string, patch: Partial<Omit<Tag, 'id'>>) => void
  /** Remove it from the catalog. Notes keep the id; it simply renders as nothing. */
  deleteTag: (tagId: string) => void
  /** Put the tag on the note, or take it off. */
  toggleNoteTag: (noteId: string, tagId: string) => void
  /** Undo a delete: what it took, back where it was - see lib/undo.ts. */
  putBack: (taken: Taken) => void
}

const SCOPE_CYCLE: Scope[] = ['', 'W', 'P']

function mapCategory(
  index: NibIndex,
  categoryId: string,
  change: (category: Category) => Category
): NibIndex {
  return {
    ...index,
    categories: index.categories.map((category) =>
      category.id === categoryId ? change(category) : category
    )
  }
}

/** Applies a change to whichever category holds the note. */
function mapNote(
  index: NibIndex,
  noteId: string,
  change: (note: NoteMeta, category: Category) => NoteMeta
): NibIndex {
  return {
    ...index,
    categories: index.categories.map((category) =>
      category.notes.some((note) => note.id === noteId)
        ? {
            ...category,
            notes: category.notes.map((note) =>
              note.id === noteId ? change(note, category) : note
            )
          }
        : category
    )
  }
}

/**
 * Move the item with `id` so it sits immediately before `beforeId`, or last when
 * `beforeId` is null.
 *
 * Expressed as "before this one" rather than "at index N" on purpose: the drop
 * target knows which row the pointer is over, and an index would have to be
 * corrected for the fact that pulling the item out shifts everything after it.
 * Doing that arithmetic here, once, is how the off-by-one stays fixed.
 */
function moveBefore<T extends { id: string }>(items: T[], id: string, beforeId: string | null): T[] {
  const item = items.find((candidate) => candidate.id === id)
  if (item === undefined || id === beforeId) {
    return items
  }
  const without = items.filter((candidate) => candidate.id !== id)
  const at = beforeId === null ? -1 : without.findIndex((candidate) => candidate.id === beforeId)
  const target = at === -1 ? without.length : at
  return [...without.slice(0, target), item, ...without.slice(target)]
}

function useNibOps(mutate: (change: (current: NibIndex) => NibIndex) => void): NibOps {
  return {
    addCategory: (name) => {
      const id = newId('cat')
      mutate((index) => ({
        ...index,
        categories: [
          ...index.categories,
          {
            id,
            name: name.trim(),
            color: NOTE_COLORS[index.categories.length % NOTE_COLORS.length],
            scope: '',
            open: true,
            subs: [],
            notes: []
          }
        ]
      }))
      return id
    },

    renameCategory: (categoryId, name) =>
      mutate((index) => mapCategory(index, categoryId, (c) => ({ ...c, name: name.trim() }))),

    // The note files are removed by the caller in App, which knows the ids; the
    // index only loses the category.
    deleteCategory: (categoryId) =>
      mutate((index) => ({
        ...index,
        categories: index.categories.filter((category) => category.id !== categoryId)
      })),

    setCategoryOpen: (categoryId, open) =>
      mutate((index) => mapCategory(index, categoryId, (c) => ({ ...c, open }))),

    cycleCategoryScope: (categoryId) =>
      mutate((index) =>
        mapCategory(index, categoryId, (c) => ({
          ...c,
          scope: SCOPE_CYCLE[(SCOPE_CYCLE.indexOf(c.scope) + 1) % SCOPE_CYCLE.length]
        }))
      ),

    moveCategoryBefore: (categoryId, beforeCategoryId) =>
      mutate((index) => ({
        ...index,
        categories: moveBefore(index.categories, categoryId, beforeCategoryId)
      })),

    addSub: (categoryId, name) =>
      mutate((index) =>
        mapCategory(index, categoryId, (c) => ({
          ...c,
          subs: [...c.subs, { id: newId('sub'), name: name.trim() } satisfies SubCategory]
        }))
      ),

    renameSub: (categoryId, subId, name) =>
      mutate((index) =>
        mapCategory(index, categoryId, (c) => ({
          ...c,
          subs: c.subs.map((sub) => (sub.id === subId ? { ...sub, name: name.trim() } : sub))
        }))
      ),

    // Deleting a sub-category keeps its notes: they fall back to the category's
    // loose notes rather than disappearing with the folder they sat in.
    deleteSub: (categoryId, subId) =>
      mutate((index) =>
        mapCategory(index, categoryId, (c) => ({
          ...c,
          subs: c.subs.filter((sub) => sub.id !== subId),
          notes: c.notes.map((note) => (note.subId === subId ? { ...note, subId: null } : note))
        }))
      ),

    moveSubBefore: (categoryId, subId, beforeSubId) =>
      mutate((index) =>
        mapCategory(index, categoryId, (c) => ({ ...c, subs: moveBefore(c.subs, subId, beforeSubId) }))
      ),

    /**
     * Move a sub-category into another category, taking its notes with it.
     *
     * The notes are the reason this is not a two-line splice. A category holds
     * a FLAT list of notes, each carrying the `subId` it belongs to - so a sub
     * that moved without its notes would leave them behind as loose notes in
     * the old category, which is data loss wearing the clothes of a reorder.
     *
     * `categoryId` on each note is rewritten as it crosses. The index is the
     * authority on where a note lives and the storage layer normalises that
     * field against it on load, so a stale one would be corrected rather than
     * honoured - but leaving it wrong would mean the file on disk disagrees
     * with the index until something happens to rewrite it, and a disagreement
     * nobody can see is the kind that surfaces months later.
     */
    moveSub: (fromCategoryId, subId, toCategoryId) =>
      mutate((index) => {
        if (fromCategoryId === toCategoryId) {
          return index
        }
        const source = index.categories.find((category) => category.id === fromCategoryId)
        const sub = source?.subs.find((s) => s.id === subId)
        if (source === undefined || sub === undefined) {
          return index
        }
        const moving = source.notes.filter((note) => note.subId === subId)

        return {
          ...index,
          categories: index.categories.map((category) => {
            if (category.id === fromCategoryId) {
              return {
                ...category,
                subs: category.subs.filter((s) => s.id !== subId),
                notes: category.notes.filter((note) => note.subId !== subId)
              }
            }
            if (category.id === toCategoryId) {
              return {
                ...category,
                subs: [...category.subs, sub],
                notes: [...moving.map((note) => ({ ...note, categoryId: toCategoryId })), ...category.notes]
              }
            }
            return category
          })
        }
      }),

    addNote: (categoryId, subId, title, kind = '', tags = []) => {
      const id = newId('note')
      const now = Date.now()
      mutate((index) =>
        mapCategory(index, categoryId, (c) => ({
          ...c,
          notes: [
            {
              id,
              categoryId,
              subId,
              title: title.trim(),
              preview: '',
              created: now,
              edited: now,
              pinned: false,
              tint: '',
              alerts: [],
              links: [],
              flag: '',
              kind,
              tags,
              archived: false,
              hasImage: false,
              hasDrawing: false
            },
            ...c.notes
          ]
        }))
      )
      return id
    },

    deleteNote: (noteId) =>
      mutate((index) => ({
        ...index,
        categories: index.categories.map((category) => ({
          ...category,
          notes: category.notes.filter((note) => note.id !== noteId)
        }))
      })),

    togglePin: (noteId) => mutate((index) => mapNote(index, noteId, (n) => ({ ...n, pinned: !n.pinned }))),

    // The same three states a flagged line has, in the same order, so the two
    // levels behave alike.
    cycleFlag: (noteId) =>
      mutate((index) =>
        mapNote(index, noteId, (n) => ({
          ...n,
          flag: n.flag === '' ? 'open' : n.flag === 'open' ? 'done' : ''
        }))
      ),

    setFlag: (noteId, flag) => mutate((index) => mapNote(index, noteId, (n) => ({ ...n, flag }))),

    /** Used when a sticky window is closed: the card must not stay marked sticky. */
    setPinned: (noteId, pinned) =>
      mutate((index) => mapNote(index, noteId, (n) => ({ ...n, pinned }))),

    setArchived: (noteId, archived) =>
      mutate((index) => mapNote(index, noteId, (n) => ({ ...n, archived }))),

    moveNote: (noteId, categoryId, subId) =>
      mutate((index) => {
        const source = index.categories.find((category) =>
          category.notes.some((note) => note.id === noteId)
        )
        const note = source?.notes.find((n) => n.id === noteId)
        if (source === undefined || note === undefined) {
          return index
        }
        // Same category: one field write, which is the whole point of keeping the
        // notes flat with a subId rather than nested inside each sub-category.
        if (source.id === categoryId) {
          return mapNote(index, noteId, (n) => ({ ...n, subId }))
        }
        return {
          ...index,
          categories: index.categories.map((category) => {
            if (category.id === source.id) {
              return { ...category, notes: category.notes.filter((n) => n.id !== noteId) }
            }
            if (category.id === categoryId) {
              return { ...category, notes: [{ ...note, categoryId, subId }, ...category.notes] }
            }
            return category
          })
        }
      }),

    moveNoteBefore: (categoryId, noteId, beforeNoteId) =>
      mutate((index) =>
        mapCategory(index, categoryId, (c) => ({
          ...c,
          notes: moveBefore(c.notes, noteId, beforeNoteId)
        }))
      ),

    patchNoteMeta: (noteId, patch) =>
      mutate((index) => mapNote(index, noteId, (note) => ({ ...note, ...patch }))),

    addTemplate: (template) => {
      const id = newId('tpl')
      mutate((index) => ({ ...index, templates: [...index.templates, { ...template, id }] }))
      return id
    },

    editTemplate: (templateId, patch) =>
      mutate((index) => ({
        ...index,
        templates: index.templates.map((t) => (t.id === templateId ? { ...t, ...patch } : t))
      })),

    /**
     * Deleting a template takes it out of the catalog and touches no note.
     *
     * Unlike a tag there is nothing left behind to bring back: a template is
     * only ever read at the moment a note is created, so the notes it produced
     * are ordinary notes and stay exactly as they are.
     */
    deleteTemplate: (templateId) =>
      mutate((index) => ({
        ...index,
        templates: index.templates.filter((t) => t.id !== templateId)
      })),

    addTag: (name, color, description) => {
      const id = newId('tag')
      mutate((index) => ({
        ...index,
        tags: [...index.tags, { id, name: name.trim(), color, description: description.trim() }]
      }))
      return id
    },

    editTag: (tagId, patch) =>
      mutate((index) => ({
        ...index,
        tags: index.tags.map((tag) => (tag.id === tagId ? { ...tag, ...patch } : tag))
      })),

    /**
     * Deleting a tag removes it from the catalog and leaves the ids on the
     * notes alone.
     *
     * Sweeping them would make one click erase a piece of every note that ever
     * carried it, with nothing to undo it with. Left in place, re-creating the
     * tag with the same id brings them all back, and until then the id renders
     * as nothing at all.
     */
    deleteTag: (tagId) =>
      mutate((index) => ({ ...index, tags: index.tags.filter((tag) => tag.id !== tagId) })),

    putBack: (taken) => mutate((index) => putBack(index, taken).index),

    toggleNoteTag: (noteId, tagId) =>
      mutate((index) =>
        mapNote(index, noteId, (note) => ({
          ...note,
          tags: note.tags.includes(tagId)
            ? note.tags.filter((id) => id !== tagId)
            : [...note.tags, tagId]
        }))
      )
  }
}
