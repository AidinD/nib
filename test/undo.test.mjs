/**
 * Undo after a delete: what is taken out of the index, and putting it back in
 * the same place - see src/renderer/src/lib/undo.ts.
 *
 * The positions are the point. "Back" that appends to the end of the list is a
 * note moved, not a note restored, and nothing else checks it: the e2e run
 * sees the note exist, not where it sits.
 */

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

import { heldNoteIds, putBack, takeCategory, takeNote, takeSub, takeTag, takenLabel } from '../src/renderer/src/lib/undo.ts'

const note = (id, subId = null) => ({ id, categoryId: 'c1', subId, title: id, tags: [] })
const index = () => ({
  version: 2,
  tags: [{ id: 't1', name: 'one' }, { id: 't2', name: 'two' }],
  templates: [],
  categories: [
    { id: 'c1', name: 'Work', subs: [{ id: 's1', name: 'Sub' }, { id: 's2', name: 'Other' }], notes: [note('a'), note('b', 's1'), note('c')] },
    { id: 'c2', name: 'Home', subs: [], notes: [note('d')] }
  ]
})
const without = (base, change) => change(structuredClone(base))

describe('undo after a delete', () => {
  it('puts a note back at the same place in its category', () => {
    const before = index()
    const taken = takeNote(before, 'b')
    const after = without(before, (i) => { i.categories[0].notes.splice(1, 1); return i })
    const { index: back, restored } = putBack(after, taken)
    assert.equal(restored, true)
    assert.deepEqual(back.categories[0].notes.map((n) => n.id), ['a', 'b', 'c'])
    assert.equal(back.categories[0].notes[1].subId, 's1')
  })

  it('keeps what changed in between', () => {
    const before = index()
    const taken = takeNote(before, 'a')
    const after = without(before, (i) => {
      i.categories[0].notes.shift()
      i.categories[1].notes.push(note('e'))
      return i
    })
    const { index: back } = putBack(after, taken)
    assert.deepEqual(back.categories[1].notes.map((n) => n.id), ['d', 'e'])
    assert.deepEqual(back.categories[0].notes.map((n) => n.id), ['a', 'b', 'c'])
  })

  it('makes a note loose when its sub-category went in between, and refuses when its category did', () => {
    const before = index()
    const taken = takeNote(before, 'b')
    const noSub = without(before, (i) => { i.categories[0].notes.splice(1, 1); i.categories[0].subs = []; return i })
    assert.equal(putBack(noSub, taken).index.categories[0].notes[1].subId, null)
    const noCategory = without(before, (i) => { i.categories.shift(); return i })
    assert.equal(putBack(noCategory, taken).restored, false)
  })

  it('does not put a note back twice', () => {
    const before = index()
    assert.equal(putBack(before, takeNote(before, 'a')).restored, false)
  })

  it('puts a category back with its sub-categories and notes, in its place', () => {
    const before = index()
    const taken = takeCategory(before, 'c1')
    const after = without(before, (i) => { i.categories.shift(); return i })
    const { index: back } = putBack(after, taken)
    assert.deepEqual(back.categories.map((c) => c.id), ['c1', 'c2'])
    assert.deepEqual(back.categories[0].notes.map((n) => n.id), ['a', 'b', 'c'])
    assert.deepEqual(back.categories[0].subs.map((s) => s.id), ['s1', 's2'])
    assert.deepEqual(heldNoteIds(taken), ['a', 'b', 'c'])
    assert.equal(takenLabel(taken), 'Deleted "Work" and 3 notes')
  })

  it('puts a sub-category back and its notes back into it, but not one moved on purpose since', () => {
    const before = without(index(), (i) => { i.categories[0].notes.push(note('x', 's1')); return i })
    const taken = takeSub(before, 'c1', 's1')
    assert.deepEqual(taken.noteIds, ['b', 'x'])
    const after = without(before, (i) => {
      const c = i.categories[0]
      c.subs.shift()
      c.notes = c.notes.map((n) => (n.subId === 's1' ? { ...n, subId: null } : n))
      c.notes = c.notes.map((n) => (n.id === 'x' ? { ...n, subId: 's2' } : n))
      return i
    })
    const { index: back } = putBack(after, taken)
    assert.deepEqual(back.categories[0].subs.map((s) => s.id), ['s1', 's2'])
    assert.equal(back.categories[0].notes.find((n) => n.id === 'b').subId, 's1')
    assert.equal(back.categories[0].notes.find((n) => n.id === 'x').subId, 's2')
    assert.deepEqual(heldNoteIds(taken), [])
  })

  it('puts a tag back in its place in the catalog', () => {
    const before = index()
    const taken = takeTag(before, 't1')
    const after = without(before, (i) => { i.tags.shift(); return i })
    assert.deepEqual(putBack(after, taken).index.tags.map((t) => t.id), ['t1', 't2'])
  })
})
