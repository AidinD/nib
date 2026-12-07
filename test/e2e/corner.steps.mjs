/**
 * The corner box (src/main/corner.ts), in the built app with generated tones
 * for the two captures:
 *
 * - it comes up when Listen starts, says Listening and counts the held time;
 * - a bookmark from the key, and one from the box's own button, are confirmed
 *   on the box at once;
 * - × dismisses it without stopping the capture, the strip offers it back, and a
 *   bookmark while it is dismissed shows it for a moment and puts it away;
 * - a save from the box says it is saving and then transcribing, and a note
 *   opened while its transcript is being made says so instead of offering
 *   "click to transcribe";
 * - during a recording it says Recording and counts that recording's bookmarks;
 * - it goes when the capture stops, and a dismissal does not outlast it.
 *
 * The keys are called the way the main process calls them, as in
 * listen.steps.mjs: a real key press would go to the whole desktop.
 */

import { check } from './editor.mjs'

const fakeCaptures = (page) =>
  page.eval(`
    const ctx = new AudioContext()
    const tone = (f, level) => () => {
      const osc = ctx.createOscillator(); osc.frequency.value = f
      const gain = ctx.createGain(); gain.gain.value = level
      const out = ctx.createMediaStreamDestination()
      osc.connect(gain); gain.connect(out); osc.start()
      return out.stream
    }
    navigator.mediaDevices.getUserMedia = async () => { await ctx.resume(); return tone(220, 0.3)() }
    navigator.mediaDevices.getDisplayMedia = async () => { await ctx.resume(); return tone(330, 0.1)() }
    return true`)

const press = (page, which) => page.eval(`await window.nib.replay.e2ePress(${JSON.stringify(which)}); return true`)
const visible = (page) => page.eval(`return await window.nib.corner.e2eVisible()`)
const detail = (box) => box.eval(`return document.querySelector('.corner-detail')?.textContent ?? ''`)

async function waitVisible(page, want, label, seconds = 10) {
  for (let tries = 0; tries < seconds * 5; tries++) {
    if ((await visible(page)) === want) {
      return
    }
    await page.sleep(200)
  }
  throw new Error(`timed out: ${label}`)
}

export default async (page) => {
  await page.waitFor(`document.querySelector('.card') !== null`)
  await fakeCaptures(page)
  check((await visible(page)) === false, 'no box before anything is captured')

  // 1. Listen brings the box up.
  await page.click('.listen-start')
  await waitVisible(page, true, 'the box on screen')
  const box = await page.window('#corner')
  await box.waitFor(`document.querySelector('.corner-badge')?.textContent === 'Listening'`, 'the box says Listening')
  check(true, 'Listen brings up the corner box, saying Listening')
  await page.sleep(3000)
  const time = await box.eval(`return document.querySelector('.corner-time')?.textContent`)
  check(/^0:0[2-5]$/.test(time), `it counts the time held (${time})`)
  check(await box.eval(`return document.querySelector('.corner-save')?.disabled === false`), 'Save is offered on the box')

  // 2. Bookmarks are confirmed on the box.
  await press(page, 'bookmark')
  await box.waitFor(`document.querySelector('.corner-card.has-flash .corner-detail')?.textContent === 'Bookmarked'`, 'the key bookmark confirmed', 2)
  check(true, 'a bookmark from the key is confirmed on the box at once')
  await page.sleep(1200)
  await box.click('.corner-bookmark')
  await box.waitFor(`document.querySelector('.corner-detail')?.textContent === 'Bookmarked · 2'`, 'the box bookmark confirmed', 2)
  const marks = await page.eval(`return window.__nibReplay.state().bookmarks`)
  check(marks === 2, `the box's own button bookmarks too (${marks} held)`)
  await box.waitFor(`document.querySelector('.corner-card.has-flash') === null`, 'the confirmation goes', 5)
  check((await detail(box)) === '2 bookmarks', 'and then the box counts them')

  // 3. Dismissed, the capture carries on; the strip offers it back.
  await box.click('.corner-close')
  await waitVisible(page, false, 'the box dismissed', 3)
  const before = await page.eval(`return window.__nibReplay.state().seconds`)
  await page.waitFor(`document.querySelector('.listen-strip .corner-show') !== null`, 'Show box on the strip')
  check(true, '× hides the box, and the Listen strip offers it back')
  await page.sleep(2000)
  const state = await page.eval(`return window.__nibReplay.state()`)
  check(state.on && state.seconds > before, `listening carries on while it is hidden (${before}s -> ${state.seconds}s)`)

  // A bookmark while it is dismissed shows it for a moment, then puts it away.
  await press(page, 'bookmark')
  await waitVisible(page, true, 'the box shown for the bookmark', 2)
  check((await detail(box)).startsWith('Bookmarked'), 'a bookmark while it is hidden shows it, confirmed')
  await waitVisible(page, false, 'the box put away again', 5)
  check(true, 'and puts it away again')

  await page.click('.corner-show')
  await waitVisible(page, true, 'the box back', 3)
  check(await page.eval(`return document.querySelector('.corner-show') === null`), 'Show box brings it back')

  // 4. Save from the box: saving, then transcribing - and the note says so too.
  await page.sleep(15000)
  const seen = new Set()
  const notesBefore = await page.eval(`
    const index = await window.nib.loadIndex()
    return index.categories.flatMap(c => c.notes.map(n => n.id))`)
  await box.click('.corner-save')
  let saved = null
  for (let tries = 0; tries < 100 && saved === null; tries++) {
    seen.add(await detail(box))
    saved = await page.eval(`
      const before = new Set(${JSON.stringify(notesBefore)})
      const index = await window.nib.loadIndex()
      const inbox = index.categories.find(c => c.name === 'Inbox')
      return inbox?.notes.find(n => !before.has(n.id)) ?? null`)
    if (saved === null) await page.sleep(100)
  }
  check(saved !== null, `the box's Save files the buffer in the Inbox (${saved?.title})`)

  const ready = await page.eval(`return (await window.nib.transcribeStatus('sv')).ready`)
  if (ready) {
    // Open the saved note while its transcript is being made.
    await page.eval(`[...document.querySelectorAll('.category-row')].find(r => r.textContent.includes('Inbox')).click(); return true`)
    await page.waitFor(
      `[...document.querySelectorAll('.card')].some(c => c.querySelector('.card-title')?.textContent === ${JSON.stringify(saved.title)})`,
      'the saved note in the list'
    )
    await page.eval(`[...document.querySelectorAll('.card')].find(c => c.querySelector('.card-title')?.textContent === ${JSON.stringify(saved.title)}).click(); return true`)
    await page.waitFor(`document.querySelector('.doc-body [data-recording]') !== null`, 'the saved block on screen')
    const block = await page.eval(`return document.querySelector('.doc-body [data-recording]').textContent`)
    const transcribed = await page.eval(`return document.querySelector('.doc-body [data-transcript]') !== null`)
    check(!block.includes('click to transcribe'), `a note opened during its transcription does not offer the click (${transcribed ? 'already transcribed' : block})`)
    if (!transcribed) {
      check(/transcribing|separating/.test(block), 'it says the transcription is running')
    }

    for (let tries = 0; tries < 600; tries++) {
      const text = await detail(box)
      seen.add(text)
      if (text === 'Transcript ready') break
      await page.sleep(100)
    }
    const said = [...seen]
    check(said.some((text) => text.startsWith('Transcribing')), `the box says it is transcribing (${said.join(' | ')})`)
    check(said.includes('Transcript ready'), 'and that the transcript is ready')
    await page.waitFor(`document.querySelector('.doc-body [data-transcript]') !== null`, 'the transcript in the open note', 60)
    check(true, 'the open note gets its transcript when it is done')
  } else {
    console.log('  SKIPPED: no whisper here, so the transcribing progress is not checked')
  }

  // 5. A recording: the box says so, and counts that recording's bookmarks.
  await page.eval(`await window.nib.quick.e2ePress(); return true`)
  const prompt = await page.window('#quick')
  await prompt.waitFor(`document.activeElement?.classList.contains('quick-name')`, 'the prompt')
  await prompt.type('Corner recording')
  await prompt.key(13, 'Enter', 'Enter')
  await box.waitFor(`document.querySelector('.corner-badge')?.textContent === 'Recording'`, 'the box says Recording')
  check(await box.eval(`return document.querySelector('.corner-save') === null`), 'a recording shows Recording, without Save')
  await page.sleep(2000)
  await press(page, 'bookmark')
  await box.waitFor(`document.querySelector('.corner-detail')?.textContent === 'Bookmarked'`, 'the recording bookmark confirmed', 2)
  check(true, "a bookmark in the recording is confirmed - counted from the recording's own")
  await page.eval(`return await window.__nibQuick.stop()`)
  await box.waitFor(`document.querySelector('.corner-badge')?.textContent.startsWith('Listening')`, 'back to Listening')
  check(true, 'when the recording stops the box is back to Listening')

  // 6. Dismissed, then the capture stops: the next one shows the box again.
  await box.click('.corner-close')
  await waitVisible(page, false, 'dismissed', 3)
  await page.click('.listen-stop')
  await page.sleep(400)
  const confirm = await page.eval(`return document.querySelector('.modal button.is-danger, .confirm-modal button.is-danger') !== null`)
  if (confirm) {
    await page.eval(`document.querySelector('.modal button.is-danger, .confirm-modal button.is-danger').click(); return true`)
  }
  await page.waitFor(`document.querySelector('.listen-start') !== null`, 'Listen off')
  check((await visible(page)) === false, 'the box goes when the capture stops')
  await page.click('.listen-start')
  await waitVisible(page, true, 'the box on the next Listen', 10)
  check(true, 'a dismissal lasts only as long as the capture: the next Listen shows the box')
  await page.click('.listen-stop')
}
