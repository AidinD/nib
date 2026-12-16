import type { Category, NibIndex, NoteMeta, SubCategory, Tag } from '@shared/types'

/*
 * What a delete took out of the index, and putting it back exactly where it
 * was - for the Undo the app offers after every delete.
 *
 * This exists so that a delete clicked by mistake costs one click to reverse,
 * not the note. A confirmation before every delete was the alternative, and the
 * one Nib already had: it gets answered by habit, and an accident goes through
 * it as easily as an intention. Undo is there after the fact, which is when the
 * mistake is noticed.
 *
 * Each `take` reads what is about to go - with its position, because "back"
 * means back in the same place in the list, not appended at the end - and each
 * `put` restores it into the index as it is NOW. Whatever changed in the
 * seconds between, another note edited or a category added, is kept; only what
 * the delete removed comes back. The note files are the main process's half:
 * see `deleteNote` in src/main/storage.ts.
 */

export interface TakenNote {
  kind: 'note'
  categoryId: string
  /** Where in the category's list it sat. */
  at: number
  note: NoteMeta
}

export interface TakenCategory {
  kind: 'category'
  at: number
  category: Category
}

export interface TakenSub {
  kind: 'sub'
  categoryId: string
  at: number
  sub: SubCategory
  /** The notes that sat in it, which the delete moved up to the category. */
  noteIds: string[]
}

export interface TakenTag {
  kind: 'tag'
  at: number
  tag: Tag
}

export type Taken = TakenNote | TakenCategory | TakenSub | TakenTag

export function takeNote(index: NibIndex, noteId: string): TakenNote | null {
  for (const category of index.categories) {
    const at = category.notes.findIndex((note) => note.id === noteId)
    if (at >= 0) {
      return { kind: 'note', categoryId: category.id, at, note: category.notes[at] }
    }
  }
  return null
}

export function takeCategory(index: NibIndex, categoryId: string): TakenCategory | null {
  const at = index.categories.findIndex((category) => category.id === categoryId)
  return at < 0 ? null : { kind: 'category', at, category: index.categories[at] }
}

export function takeSub(index: NibIndex, categoryId: string, subId: string): TakenSub | null {
  const category = index.categories.find((candidate) => candidate.id === categoryId)
  const at = category?.subs.findIndex((sub) => sub.id === subId) ?? -1
  if (category === undefined || at < 0) {
    return null
  }
  return {
    kind: 'sub',
    categoryId,
    at,
    sub: category.subs[at],
    noteIds: category.notes.filter((note) => note.subId === subId).map((note) => note.id)
  }
}

export function takeTag(index: NibIndex, tagId: string): TakenTag | null {
  const at = index.tags.findIndex((tag) => tag.id === tagId)
  return at < 0 ? null : { kind: 'tag', at, tag: index.tags[at] }
}

/** `item` into `items` at `at`, or last when the list has since grown shorter. */
function insertAt<T>(items: T[], item: T, at: number): T[] {
  const where = Math.min(Math.max(0, at), items.length)
  return [...items.slice(0, where), item, ...items.slice(where)]
}

/**
 * Put back what a delete took. Returns the index unchanged when there is
 * nowhere left to put it - the note's category deleted since, say - so the
 * caller can say the undo did not happen rather than drop it somewhere
 * unexpected.
 */
export function putBack(index: NibIndex, taken: Taken): { index: NibIndex; restored: boolean } {
  if (taken.kind === 'category') {
    if (index.categories.some((category) => category.id === taken.category.id)) {
      return { index, restored: false }
    }
    return { index: { ...index, categories: insertAt(index.categories, taken.category, taken.at) }, restored: true }
  }
  if (taken.kind === 'tag') {
    if (index.tags.some((tag) => tag.id === taken.tag.id)) {
      return { index, restored: false }
    }
    return { index: { ...index, tags: insertAt(index.tags, taken.tag, taken.at) }, restored: true }
  }
  const home = index.categories.find((category) => category.id === taken.categoryId)
  if (home === undefined) {
    return { index, restored: false }
  }
  if (taken.kind === 'note') {
    if (index.categories.some((category) => category.notes.some((note) => note.id === taken.note.id))) {
      return { index, restored: false }
    }
    // Its sub-category may have gone in the meantime; then it is a loose note.
    const subId = taken.note.subId !== null && home.subs.some((sub) => sub.id === taken.note.subId) ? taken.note.subId : null
    const note = { ...taken.note, subId }
    return {
      index: {
        ...index,
        categories: index.categories.map((category) =>
          category.id === home.id ? { ...category, notes: insertAt(category.notes, note, taken.at) } : category
        )
      },
      restored: true
    }
  }
  if (home.subs.some((sub) => sub.id === taken.sub.id)) {
    return { index, restored: false }
  }
  const moved = new Set(taken.noteIds)
  return {
    index: {
      ...index,
      categories: index.categories.map((category) =>
        category.id !== home.id
          ? category
          : {
              ...category,
              subs: insertAt(category.subs, taken.sub, taken.at),
              // Only the ones still loose in this category: a note moved
              // elsewhere since was moved on purpose.
              notes: category.notes.map((note) =>
                moved.has(note.id) && note.subId === null ? { ...note, subId: taken.sub.id } : note
              )
            }
      )
    },
    restored: true
  }
}

/** The note ids whose files a delete removed - each held by the main process until the undo expires. */
export function heldNoteIds(taken: Taken): string[] {
  if (taken.kind === 'note') {
    return [taken.note.id]
  }
  if (taken.kind === 'category') {
    return taken.category.notes.map((note) => note.id)
  }
  return []
}

/** What the toast says was deleted. */
export function takenLabel(taken: Taken): string {
  if (taken.kind === 'note') {
    const title = taken.note.title.trim()
    return `Deleted "${title.length > 0 ? title : 'Untitled'}"`
  }
  if (taken.kind === 'category') {
    const count = taken.category.notes.length
    return `Deleted "${taken.category.name}"${count > 0 ? ` and ${count} ${count === 1 ? 'note' : 'notes'}` : ''}`
  }
  if (taken.kind === 'sub') {
    return `Deleted "${taken.sub.name}"`
  }
  return `Deleted the tag "${taken.tag.name}"`
}
