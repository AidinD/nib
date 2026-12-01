/**
 * Columns: getting out of a row, making one from a selection, and lists inside
 * one - the three reported together on 2026-11-27.
 *
 *   1. Out of a row. The Columns button is a toggle and turns a row back into
 *      ordinary lines, in reading order; the row's own controls show up when
 *      the caret arrives by keyboard, not only on a click, and say "Back to
 *      text" rather than a red "Remove". Backspace at the start of the first
 *      column does the same; at the start of a later column it moves back a
 *      column, and Delete at the end of one moves forward.
 *   2. From a selection. Lines selected and Columns pressed: those lines are the
 *      first column, the second is empty, and the caret is in it.
 *   3. Lists in a column. Turning Bullets off in a column used to leave the text
 *      loose in the cell, after which "- " stayed a dash and Enter made a new
 *      COLUMN. A column now always holds lines, so bullets work again, in
 *      either column; and the Bullets button no longer leaves `<p><ul>` behind.
 *   4. A column is a hard edge for lists. With the left column ending in a list,
 *      a bullet on the right column's FIRST line was joined onto the end of the
 *      left one's list, and the emptied right column was deleted (2026-11-29).
 *   5. The row's strip floats over the row: the note does not move when the
 *      caret goes into a row or out of it.
 *   6. Tab in a list inside a column moves to the next column, Shift+Tab to the
 *      previous one, and neither nests or un-nests the item; Tab at the last
 *      column and Shift+Tab at the first do nothing (2026-12-01).
 */

import { body, check, keys, openNote, setBody } from './editor.mjs'

const button = (page, name) =>
  page.eval(`[...document.querySelectorAll('.toolbar button')].find(b => b.textContent.trim() === ${JSON.stringify(name)}).click(); return true`)
const row = (left, right) => `<p>Start</p><div data-cols="2"><div data-col="">${left}</div><div data-col="">${right}</div></div><p>End</p>`
const cells = (page) => page.eval(`return [...document.querySelectorAll('.doc-body [data-col]')].map(c => c.innerHTML)`)

export default async (page) => {
  await openNote(page)

  // --- 1. Out of a row.
  const filled = row('<p>a</p><ul><li>b</li></ul>', '<p>c</p><p><br></p>')
  await setBody(page, filled, ['c', 1])
  await page.waitFor(`document.querySelector('.columns-toolbar') !== null`, 'the row controls follow the caret')
  check(await page.eval(`return document.querySelector('.columns-toolbar').textContent.includes('Back to text') && document.querySelector('.columns-toolbar .danger') === null`), 'they offer "Back to text", not a red Remove')
  check(await page.eval(`return [...document.querySelectorAll('.toolbar button')].find(b => b.textContent.trim() === 'Columns').classList.contains('is-active')`), 'the Columns button is lit inside a row')
  await button(page, 'Columns')
  check((await body(page)) === '<p>Start</p><p>a</p><ul><li>b</li></ul><p>c</p><p>End</p>', 'Columns again turns the row back into lines, in order, nothing lost', await body(page))
  await page.waitFor(`document.querySelector('.columns-toolbar') === null`, 'and the row controls go with it')

  await setBody(page, filled, ['c', 1])
  await page.waitFor(`document.querySelector('.columns-toolbar') !== null`, 'the row controls')
  await page.eval(`[...document.querySelectorAll('.columns-toolbar button')].find(b => b.textContent.trim() === 'Back to text').click(); return true`)
  check((await body(page)) === '<p>Start</p><p>a</p><ul><li>b</li></ul><p>c</p><p>End</p>', '"Back to text" does the same', await body(page))

  await setBody(page, filled, ['a', 0])
  await keys.backspace(page)
  await page.type('X')
  check((await body(page)) === '<p>Start</p><p>Xa</p><ul><li>b</li></ul><p>c</p><p>End</p>', 'Backspace at the start of the first column takes the row apart, caret where it was', await body(page))

  await setBody(page, filled, ['c', 0])
  await keys.backspace(page)
  await page.type('X')
  check((await cells(page))[0] === '<p>a</p><ul><li>bX</li></ul>', 'Backspace at the start of the second column goes to the end of the first', JSON.stringify(await cells(page)))

  await setBody(page, filled, ['b', 1])
  await page.key(46, 'Delete', 'Delete')
  await page.type('Y')
  check((await cells(page))[1] === '<p>Yc</p><p><br></p>', 'Delete at the end of the first column goes to the start of the second', JSON.stringify(await cells(page)))

  // --- 2. From a selection.
  await page.eval(`
    const root = document.querySelector('.doc-body'); root.innerHTML = '<p>Start</p><p>one</p><ul><li>two</li></ul><p>three</p>'; root.focus()
    const range = document.createRange()
    range.setStart(root.children[1].firstChild, 1)
    range.setEnd(root.children[2].querySelector('li').firstChild, 2)
    getSelection().removeAllRanges(); getSelection().addRange(range)
    return true`)
  await button(page, 'Columns')
  await page.type('Z')
  check(
    (await body(page)) === '<p>Start</p><div data-cols="2"><div data-col=""><p>one</p><ul><li>two</li></ul></div><div data-col=""><p>Z</p></div></div><p>three</p>',
    'the selected lines are the first column, the second is empty and has the caret',
    await body(page)
  )
  // A selection ending at the start of a line - a triple-click - leaves that line out.
  await page.eval(`
    const root = document.querySelector('.doc-body'); root.innerHTML = '<p>Start</p><p>one</p><p>two</p>'; root.focus()
    const range = document.createRange()
    range.setStart(root.children[1].firstChild, 0)
    range.setEnd(root.children[2].firstChild, 0)
    getSelection().removeAllRanges(); getSelection().addRange(range)
    return true`)
  await button(page, 'Columns')
  check(
    (await body(page)) === '<p>Start</p><div data-cols="2"><div data-col=""><p>one</p></div><div data-col=""><p><br></p></div></div><p>two</p>',
    'a selection ending at the start of a line does not take that line',
    await body(page)
  )

  // --- 3. Lists in a column, both sides.
  for (const side of [0, 1]) {
    const name = side === 0 ? 'left' : 'right'
    const html = side === 0 ? row('<ul><li>A</li></ul>', '<p>R</p>') : row('<p>L</p>', '<ul><li>A</li></ul>')
    await setBody(page, html, ['A', 1])
    await button(page, 'Bullets')
    check((await cells(page))[side] === '<p>A</p>', `${name}: Bullets off leaves a line, not loose text`, JSON.stringify(await cells(page)))
    await page.enter()
    await page.type('- x')
    await page.enter()
    await page.type('y')
    check((await cells(page))[side] === '<p>A</p><ul><li>x</li><li>y</li></ul>', `${name}: and "- " makes bullets after it, Enter a second item`, JSON.stringify(await cells(page)))
    check(await page.eval(`return document.querySelectorAll('.doc-body [data-col]').length`) === 2, `${name}: still two columns`)

    await setBody(page, side === 0 ? row('<p>A</p>', '<p>R</p>') : row('<p>L</p>', '<p>A</p>'), ['A', 1])
    await button(page, 'Bullets')
    check((await cells(page))[side] === '<ul><li>A</li></ul>', `${name}: the Bullets button makes a list, not a list inside a paragraph`, JSON.stringify(await cells(page)))
  }

  // Text loose in a cell, from a note written that way, is a line once loaded.
  await page.eval(`
    const doc = await window.nib.readNote('note-e2e')
    await window.nib.writeNote({ ...doc, html: ${JSON.stringify(row('<p>L</p>', 'loose<br>second'))} })
    return true`)
  await page.eval(`location.reload(); return true`)
  await page.waitFor(`document.querySelector('.card') !== null`)
  await page.click('.card')
  await page.waitFor(`document.querySelector('.doc-body [data-cols]') !== null`, 'the note with loose text, reloaded')
  const loose = await page.eval(`return [...document.querySelectorAll('.doc-body [data-col]')].flatMap(c => [...c.childNodes]).filter(n => n.nodeType === 3 || n.nodeName === 'BR' || n.nodeName === 'SPAN').length`)
  check(loose === 0 && (await cells(page))[1].startsWith('<p>loose'), 'loose text in a column is in a line once loaded', JSON.stringify(await cells(page)))

  // --- 4. A bullet on the right column’s first line, the left ending in a list.
  const listLeft = row('<ul><li>a</li><li>b</li></ul>', '<p><br></p>')
  const caretTopRight = (html) =>
    page.eval(`const root = document.querySelector('.doc-body'); root.innerHTML = ${JSON.stringify(html)}; root.focus(); const p = root.querySelectorAll('[data-col]')[1].firstElementChild; const r = document.createRange(); r.setStart(p.firstChild?.nodeType === 3 ? p.firstChild : p, 0); r.collapse(true); getSelection().removeAllRanges(); getSelection().addRange(r); return true`)
  await caretTopRight(listLeft)
  await page.type('- x')
  check(
    JSON.stringify(await cells(page)) === JSON.stringify(['<ul><li>a</li><li>b</li></ul>', '<ul><li>x</li></ul>']),
    'typed "- " on the right column’s first line stays in the right column',
    await body(page)
  )
  await page.enter()
  await page.type('y')
  check((await cells(page))[1] === '<ul><li>x</li><li>y</li></ul>', 'and Enter makes its second item there', await body(page))
  await caretTopRight(row('<ul><li>a</li><li>b</li></ul>', '<p>R</p><p>S</p>'))
  await button(page, 'Bullets')
  check(
    JSON.stringify(await cells(page)) === JSON.stringify(['<ul><li>a</li><li>b</li></ul>', '<ul><li>R</li></ul><p>S</p>']),
    'the Bullets button on the right column’s first line too',
    await body(page)
  )
  // The other edges: the right column's list does not swallow a bullet made at
  // the end of the left one, nor a list after the row a bullet on its last line.
  await setBody(page, row('<p>a</p>', '<ul><li>r</li></ul>'), ['a', 1])
  await button(page, 'Bullets')
  check(JSON.stringify(await cells(page)) === JSON.stringify(['<ul><li>a</li></ul>', '<ul><li>r</li></ul>']), 'a bullet at the end of the left column stays there', await body(page))
  await setBody(page, '<p>Start</p><div data-cols="2"><div data-col=""><p>L</p></div><div data-col=""><p>r</p></div></div><ul><li>after</li></ul>', ['r', 1])
  await button(page, 'Bullets')
  check((await cells(page))[1] === '<ul><li>r</li></ul>' && (await body(page)).endsWith('</div><ul><li>after</li></ul>'), 'nor joins the list below the row', await body(page))

  // --- 5. The strip floats: nothing in the note moves when it comes and goes.
  await setBody(page, '<p>Start</p><p>above</p>' + row('<p>left</p>', '<p>right</p>').replace('<p>Start</p>', ''), ['above', 2])
  await page.waitFor(`document.querySelector('.columns-toolbar') === null`, 'no strip outside a row')
  const where = () => page.eval(`const b = document.querySelector('.doc-body'); return { body: b.getBoundingClientRect().top, row: b.querySelector('[data-cols]').getBoundingClientRect().top }`)
  const before = await where()
  await page.key(40, 'ArrowDown', 'ArrowDown')
  await page.waitFor(`document.querySelector('.columns-toolbar') !== null`, 'the strip, with the caret moved into the row by keyboard')
  const inside = await where()
  check(inside.body === before.body && inside.row === before.row, `the note does not move when the strip appears (${JSON.stringify(before)} -> ${JSON.stringify(inside)})`)
  const strip = await page.eval(`const s = document.querySelector('.columns-toolbar').getBoundingClientRect(), r = document.querySelector('.doc-body [data-cols]').getBoundingClientRect(); return { bottom: s.bottom, rowTop: r.top, right: s.right, rowRight: r.right, height: s.height }`)
  check(strip.height > 10 && Math.abs(strip.bottom - strip.rowTop) < 8 && Math.abs(strip.right - strip.rowRight) < 2, `it sits on the row's top-right corner (${JSON.stringify(strip)})`)
  await page.key(38, 'ArrowUp', 'ArrowUp')
  await page.waitFor(`document.querySelector('.columns-toolbar') === null`, 'the strip goes when the caret leaves')
  const after = await where()
  check(after.body === before.body && after.row === before.row, 'and the note does not move when it goes')

  // --- 6. Tab in a list in a column goes to the next column.
  const lists = row('<ul><li>a</li><li>b</li></ul>', '<ul><li>c</li></ul>')
  await setBody(page, lists, ['b', 1])
  await page.tab()
  await page.type('X')
  check(
    JSON.stringify(await cells(page)) === JSON.stringify(['<ul><li>a</li><li>b</li></ul>', '<ul><li>cX</li></ul>']),
    'Tab on a bullet in the left column goes to the end of the right column, nothing nested',
    await body(page)
  )
  await page.tab(true)
  await page.type('Y')
  check(
    JSON.stringify(await cells(page)) === JSON.stringify(['<ul><li>a</li><li>bY</li></ul>', '<ul><li>cX</li></ul>']),
    'Shift+Tab on a bullet in the right column goes back to the end of the left, nothing taken out of its list',
    await body(page)
  )
  await setBody(page, lists, ['c', 1])
  await page.tab()
  await page.type('Z')
  check((await cells(page))[1] === '<ul><li>cZ</li></ul>', 'Tab in the last column stays where it is', await body(page))
  await setBody(page, lists, ['a', 1])
  await page.tab(true)
  await page.type('W')
  check((await cells(page))[0] === '<ul><li>aW</li><li>b</li></ul>', 'Shift+Tab in the first column stays where it is, the bullet kept', await body(page))
  await setBody(page, row('<p>left</p>', '<ul><li>c</li></ul>'), ['left', 4])
  await page.tab()
  await page.type('V')
  check((await cells(page))[1] === '<ul><li>cV</li></ul>', 'Tab from a plain line lands at the end of a list in the next column', await body(page))
  // Outside a row, Tab in a list still nests.
  await setBody(page, '<p>Start</p><ul><li>one</li><li>two</li></ul>', ['two', 3])
  await page.tab()
  check((await body(page)).includes('<li>one<ul><li>two</li></ul></li>'), 'outside a row, Tab still indents a bullet', await body(page))

  // Tab, Tab with nothing typed between: the first lands at the end of a list,
  // and the second must still know which column it is in.
  await setBody(page, '<p>Start</p><div data-cols="3"><div data-col=""><p>one</p></div><div data-col=""><ul><li>two</li></ul></div><div data-col=""><p>three</p></div></div><p>End</p>', ['one', 3])
  await page.tab()
  console.log(`  anchor after the first Tab: ${await page.eval(`return getSelection().anchorNode.nodeName`)}`)
  await page.tab()
  await page.type('X')
  check((await cells(page))[2] === '<p>threeX</p>', 'Tab, Tab through a column ending in a list reaches the third column', await body(page))
  await page.tab(true)
  await page.tab(true)
  await page.type('Y')
  check((await cells(page))[0] === '<p>oneY</p>', 'and Shift+Tab, Shift+Tab back to the first', await body(page))
  // A column ending in a divider: Tab lands on a line that can be typed in.
  await setBody(page, row('<p>left</p>', '<p>r</p><hr>'), ['left', 4])
  await page.tab()
  await page.type('Q')
  check(/<hr><p>Q<\/p>$/.test((await cells(page))[1]), 'Tab into a column ending in a divider lands on a line after it', JSON.stringify(await cells(page)))
}
