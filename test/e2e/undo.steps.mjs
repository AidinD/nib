/**
 * Undo after a delete, end to end: a note and a whole category deleted and
 * brought back exactly, and one left to expire - see src/renderer/src/lib/undo.ts.
 *
 * A notebook of two categories; the first has a sub-category and three notes,
 * two of them with an image older than the asset sweep's grace period, so the
 * sweep would take it the moment nothing referred to it. Checked:
 *
 *   - a note is deleted with no question asked, its file leaves the disk, and
 *     Undo - pressed after the sweep that follows a delete has run - writes the
 *     file back byte for byte, puts the note back in its place and its
 *     sub-category, and its image is still there;
 *   - a category asks first, says how much goes with it, and Ctrl+Z brings back
 *     the category, its sub-category, its notes and their files, in order;
 *   - a delete left alone: the offer goes after eight seconds, Ctrl+Z then does
 *     nothing, and once the sweep runs the deleted note's image is gone too.
 *
 * Every name here is invented.
 */

import { existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { check } from './editor.mjs'

const NOTES = [
  { id: 'note-a', sub: null, title: 'Alpha plan', image: null },
  { id: 'note-b', sub: 'sub-x', title: 'Bravo notes', image: 'e2e-undo-b.png' },
  { id: 'note-c', sub: null, title: 'Charlie list', image: 'e2e-undo-c.png' }
]
// A one-pixel PNG.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')

export function notebook(dir) {
  const now = Date.now()
  const meta = (note, categoryId) => ({
    id: note.id, categoryId, subId: note.sub, title: note.title, preview: '', created: now, edited: now,
    pinned: false, tint: '', alerts: [], links: [], flag: '', kind: '', tags: [], archived: false,
    hasImage: note.image !== null, hasDrawing: false
  })
  writeFileSync(join(dir, 'index.json'), JSON.stringify({
    version: 2,
    categories: [
      { id: 'cat-work', name: 'Work', color: 'blue', scope: '', open: true, subs: [{ id: 'sub-x', name: 'Xray' }], notes: NOTES.map((note) => meta(note, 'cat-work')) },
      { id: 'cat-home', name: 'Home', color: 'green', scope: '', open: true, subs: [], notes: [meta({ id: 'note-d', sub: null, title: 'Delta', image: null }, 'cat-home')] }
    ],
    tags: []
  }))
  for (const note of [...NOTES, { id: 'note-d', sub: null, title: 'Delta', image: null }]) {
    const categoryId = note.id === 'note-d' ? 'cat-home' : 'cat-work'
    const image = note.image === null ? '' : `<p><img src="nib-asset://asset/${note.image}" alt=""></p>`
    writeFileSync(join(dir, 'notes', `${note.id}.json`), JSON.stringify({
      id: note.id, categoryId, subId: note.sub ?? '', title: note.title,
      html: `<p>${note.title} body.</p>${image}`, created: now, edited: now
    }))
  }
  const assets = join(dir, 'assets')
  mkdirSync(assets, { recursive: true })
  for (const name of ['e2e-undo-b.png', 'e2e-undo-c.png']) {
    const path = join(assets, name)
    writeFileSync(path, PNG)
    const old = new Date(Date.now() - 60 * 60 * 1000)
    utimesSync(path, old, old)
  }
}

export default async (page) => {
  const dir = process.env.NIB_DATA_DIR
  const file = (id) => join(dir, 'notes', `${id}.json`)
  const asset = (name) => join(dir, 'assets', name)
  const index = () => JSON.parse(readFileSync(join(dir, 'index.json'), 'utf-8'))
  const toast = () => page.eval(`return document.querySelector('.undo-toast')?.textContent ?? null`)
  const ctrlZ = async () => {
    await page.eval(`document.activeElement?.blur(); return true`)
    await page.key(90, 'KeyZ', 'z', 2)
  }
  const deleteCard = (title) =>
    page.eval(`
      const card = [...document.querySelectorAll('.card')].find((c) => c.textContent.includes(${JSON.stringify(title)}))
      card.querySelector('button[title="Delete note"]').click()
      return true`)

  await page.waitFor(`[...document.querySelectorAll('.card')].some((c) => c.textContent.includes('Bravo notes'))`, 'the notes')
  const order = index().categories.map((category) => ({ id: category.id, subs: category.subs.map((s) => s.id), notes: category.notes.map((n) => [n.id, n.subId]) }))

  // --- A note: no question, gone from disk, back by the button after the sweep.
  const bravo = readFileSync(file('note-b'), 'utf-8')
  await deleteCard('Bravo notes')
  await page.waitFor(`document.querySelector('.undo-toast') !== null`, 'the undo offer')
  check((await page.eval(`return document.querySelector('.modal') === null`)), 'a note is deleted without a question')
  check((await toast()).includes('Deleted "Bravo notes"'), `the offer names it: ${await toast()}`)
  await page.waitFor(`![...document.querySelectorAll('.card')].some((c) => c.textContent.includes('Bravo notes'))`, 'the card gone')
  check(!existsSync(file('note-b')), 'its file has left the disk')
  await page.sleep(6500)
  check(existsSync(asset('e2e-undo-b.png')), 'the sweep after the delete left its image alone')
  await page.click('.undo-button')
  await page.waitFor(`[...document.querySelectorAll('.card')].some((c) => c.textContent.includes('Bravo notes'))`, 'the card back')
  check((await toast()) === null, 'the offer is gone once taken')
  check(existsSync(file('note-b')) && readFileSync(file('note-b'), 'utf-8') === bravo, 'its file is back, byte for byte')
  await page.sleep(1500)
  const afterNote = index().categories.map((category) => ({ id: category.id, subs: category.subs.map((s) => s.id), notes: category.notes.map((n) => [n.id, n.subId]) }))
  check(JSON.stringify(afterNote) === JSON.stringify(order), 'back in its place and its sub-category', JSON.stringify(afterNote))
  check(existsSync(asset('e2e-undo-b.png')), 'and its image is there')

  // --- A whole category: asked first, then Ctrl+Z.
  const files = Object.fromEntries(NOTES.map((note) => [note.id, readFileSync(file(note.id), 'utf-8')]))
  await page.eval(`
    const row = [...document.querySelectorAll('button[title="Delete category"]')].find((b) => b.closest('div, li')?.textContent.includes('Work'))
    row.click(); return true`)
  await page.waitFor(`document.querySelector('.modal') !== null`, 'the question for a category')
  const asked = await page.eval(`return document.querySelector('.modal-message').textContent`)
  check(/1 sub-category and 3 notes/.test(asked) && /Undo/.test(asked), `it says what goes with it, and that it can be undone: ${asked}`)
  await page.click('.modal-btn.is-danger')
  await page.waitFor(`document.querySelector('.undo-toast') !== null`, 'the undo offer')
  check((await toast()).includes('Deleted "Work" and 3 notes'), `the offer: ${await toast()}`)
  check(NOTES.every((note) => !existsSync(file(note.id))), 'all three files have left the disk')
  await ctrlZ()
  await page.waitFor(`[...document.querySelectorAll('.card')].some((c) => c.textContent.includes('Alpha plan'))`, 'the category back')
  check(NOTES.every((note) => existsSync(file(note.id)) && readFileSync(file(note.id), 'utf-8') === files[note.id]), 'every file back, byte for byte')
  await page.sleep(1500)
  const afterCategory = index().categories.map((category) => ({ id: category.id, subs: category.subs.map((s) => s.id), notes: category.notes.map((n) => [n.id, n.subId]) }))
  check(JSON.stringify(afterCategory) === JSON.stringify(order), 'the category, its sub-category and its notes, in order', JSON.stringify(afterCategory))

  // --- The note that is open: deleted, and Undo opens it again.
  await page.eval(`[...document.querySelectorAll('.card')].find((c) => c.textContent.includes('Alpha plan')).click(); return true`)
  await page.waitFor(`document.querySelector('.doc-body')?.textContent.includes('Alpha plan body.')`, 'the note open')
  await deleteCard('Alpha plan')
  await page.waitFor(`document.querySelector('.undo-toast') !== null && !document.querySelector('.doc-body')?.textContent.includes('Alpha plan body.')`, 'the open note gone')
  await page.click('.undo-button')
  await page.waitFor(`document.querySelector('.doc-body')?.textContent.includes('Alpha plan body.')`, 'the open note open again')
  check(true, 'the note that was open is open again after Undo')

  // --- Left alone: the offer expires, and then it is gone for good.
  await deleteCard('Charlie list')
  await page.waitFor(`document.querySelector('.undo-toast') !== null`, 'the undo offer')
  await page.sleep(9000)
  check((await toast()) === null, 'the offer is gone after eight seconds')
  await ctrlZ()
  await page.sleep(1000)
  check(!(await page.eval(`return [...document.querySelectorAll('.card')].some((c) => c.textContent.includes('Charlie list'))`)), 'Ctrl+Z after it does not bring the note back')
  check(!existsSync(file('note-c')) && !index().categories[0].notes.some((n) => n.id === 'note-c'), 'not on disk, not in the index')
  await page.sleep(6000)
  check(!existsSync(asset('e2e-undo-c.png')), 'and the sweep has taken its image')
  check(existsSync(asset('e2e-undo-b.png')), 'while an image still in a note stays')
}
