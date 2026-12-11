/**
 * A two-channel call, transcribed and labelled by voice - in the built app,
 * against the real engines.
 *
 * Opt-in, like import-voices: needs a fixture made locally, never committed,
 *
 *   node scripts/make-call-fixture.mjs <dir>
 *   NIB_E2E_CALL=<dir> node test/e2e/run.mjs call-voices
 *
 * and whisper's English model plus the voice models installed. The fixture is
 * the owner on the microphone and two people on the speaker channel; from the
 * middle on, the owner's channel goes wrong (microphone 24 dB down, the owner's
 * voice on the speaker channel). Checked:
 *
 *   - every owner line is the owner's - including the bad stretch, where
 *     whisper's channel test says the far side;
 *   - the two far voices are two speakers, each line on the right one;
 *   - the level log was written, with what the labeller decided;
 *   - the words came first: in the note, labelled by side, while the block
 *     says the speakers are still being separated - and once there, the
 *     transcript was never missing and stayed open through the relabelling.
 *     Timings are printed (`words at`, `labels at`); a short fixture can be
 *     separated before whisper is done, and then there is nothing to go ahead.
 */

import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { check } from './editor.mjs'

export default async (page) => {
  /*
   * Always, engines or not: a call whose voices could not be used says so on its
   * block, with the reason - 0.24.22 fell back on a real call and only the log
   * knew. Written as transcribed with a reason, the way a fallback leaves it.
   */
  // A real file, or the block loads as lost: a second of stereo silence.
  const scratch = join(tmpdir(), `nib-e2e-${process.pid}`, 'recordings')
  mkdirSync(scratch, { recursive: true })
  const silent = join(scratch, 'note-e2e-2026-12-01T09-00-00.wav')
  const header = Buffer.alloc(44)
  header.write('RIFF', 0, 'ascii'); header.writeUInt32LE(36 + 64000, 4); header.write('WAVEfmt ', 8, 'ascii')
  header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(2, 22); header.writeUInt32LE(16000, 24)
  header.writeUInt32LE(64000, 28); header.writeUInt16LE(4, 32); header.writeUInt16LE(16, 34); header.write('data', 36, 'ascii'); header.writeUInt32LE(64000, 40)
  writeFileSync(silent, Buffer.concat([header, Buffer.alloc(64000)]))
  await page.waitFor(`document.querySelector('.card') !== null`)
  await page.eval(`
    const doc = await window.nib.readNote('note-e2e')
    const block = '<div data-recording="${silent.replace(/\\/g, '\\\\\\\\')}" data-seconds="1" data-language="sv" data-state="transcribed" data-call-why="no voice was clearly nearer the microphone than the speakers"></div><p><br></p>'
    await window.nib.writeNote({ ...doc, html: doc.html + block })
    return true`)
  await page.click('.card')
  await page.waitFor(`[...document.querySelectorAll('.doc-body [data-recording]')].some(b => b.textContent.includes('labelled by channel only: no voice was clearly nearer'))`, 'the reason on the block')
  check(true, 'a call that fell back says so on its block, with the reason')

  const dir = (process.env.NIB_E2E_CALL ?? '').trim()
  if (dir.length === 0) {
    console.log('  SKIPPED: NIB_E2E_CALL is not set - make a fixture with scripts/make-call-fixture.mjs')
    return
  }
  const schedule = JSON.parse(readFileSync(join(dir, 'schedule.json'), 'utf-8'))
  // English by default; NIB_E2E_CALL_LANGUAGE=sv times it the way the owner's calls run.
  const language = (process.env.NIB_E2E_CALL_LANGUAGE ?? 'en').trim() || 'en'

  // Into this run's scratch userData, named the way the recorder names a file.
  const recordings = join(tmpdir(), `nib-e2e-${process.pid}`, 'recordings')
  mkdirSync(recordings, { recursive: true })
  const path = join(recordings, 'note-e2e-2026-12-01T10-00-00.wav')
  copyFileSync(join(dir, 'call.wav'), path)

  await page.waitFor(`document.querySelector('.card') !== null`)
  await page.eval(`
    const doc = await window.nib.readNote('note-e2e')
    const block = '<div data-recording="${path.replace(/\\/g, '\\\\\\\\')}" data-seconds="${schedule.seconds}" data-language="${language}" data-state="recorded"></div><p><br></p>'
    await window.nib.writeNote({ ...doc, html: doc.html + block })
    return true`)
  // The note is already open from the check above; a reload reads it from disk again.
  await page.eval(`location.reload(); return true`)
  await page.waitFor(`document.querySelector('.card') !== null`)
  await page.click('.card')
  await page.waitFor(`document.querySelector('.doc-body [data-recording][data-state="recorded"]') !== null`, 'the recording block')

  const started = Date.now()
  await page.eval(`document.querySelector('.doc-body [data-recording][data-state="recorded"]').click(); return true`)
  await page.waitFor(`document.querySelector('.doc-body [data-transcript]') !== null`, 'the transcript', 3600)
  const wordsAt = Math.round((Date.now() - started) / 1000)
  const early = await page.eval(`
    const block = document.querySelector('.doc-body [data-recording]:not([data-state="transcribed"])') ?? document.querySelector('.doc-body [data-recording][data-labels]')
    const t = document.querySelector('.doc-body [data-transcript]')
    return {
      ahead: block?.dataset.labels === 'pending',
      text: block?.textContent ?? '',
      sides: [...new Set([...t.querySelectorAll('[data-speaker]')].map((s) => s.dataset.speaker))]
    }`)
  if (early.ahead) {
    check(/words ready, speakers still being separated \(/.test(early.text), `the block says what is still coming: "${early.text}"`)
    check(early.sides.every((side) => side === 'mine' || side === 'theirs'), `the words went ahead labelled by side (${early.sides})`)
    // Read with it open, as a person would, and watch it until the labels land.
    await page.eval(`document.querySelector('.doc-body [data-transcript]').open = true; return true`)
    let missing = 0
    let closed = 0
    while (await page.eval(`return document.querySelector('.doc-body [data-recording][data-labels="pending"]') !== null`)) {
      const seen = await page.eval(`
        const all = document.querySelectorAll('.doc-body [data-transcript]')
        return { count: all.length, open: all[0]?.open === true }`)
      if (seen.count !== 1) missing++
      if (!seen.open) closed++
      if ((Date.now() - started) / 1000 > 3600) throw new Error('the labels never came')
      await page.sleep(250)
    }
    check(missing === 0, 'one transcript in the note the whole time the speakers were separated')
    check(closed === 0 && (await page.eval(`return document.querySelector('.doc-body [data-transcript]').open`)), 'and it stayed open through the relabelling')
  } else {
    console.log('  (the separation was done before the words, so nothing went ahead)')
  }
  await page.waitFor(`document.querySelector('.doc-body [data-recording]')?.dataset.state === 'transcribed' && document.querySelector('.doc-body [data-recording]:not([data-state="transcribed"])') === null`, 'labelled', 3600)
  const labelsAt = Math.round((Date.now() - started) / 1000)
  console.log(`  timing: words at ${wordsAt}s, labels at ${labelsAt}s`)

  // Each line, with the label it is under (a label is printed only when it changes).
  const lines = await page.eval(`
    let label = null
    return [...document.querySelectorAll('.doc-body [data-transcript] p')].filter(p => p.querySelector('em')).map(p => {
      const span = p.querySelector('[data-speaker]')
      if (span) label = span.dataset.speaker
      const [m, s] = p.querySelector('em').textContent.split(':').map(Number)
      return { at: m * 60 + s, label }
    })`)

  // The turn a line belongs to: the one that starts nearest it. Each turn is one
  // or two sentences and whisper starts a line where a turn starts, printing the
  // time to the whole second - up to a second early, measured on this fixture.
  const turnAt = (at) => [...schedule.turns].sort((x, y) => Math.abs(x.from - at) - Math.abs(y.from - at))[0]
  const scored = lines.map((line) => ({ ...line, who: turnAt(line.at)?.who ?? null, bad: turnAt(line.at)?.bad ?? false }))
  console.log(`RESULT ${JSON.stringify(scored)}`)

  const owner = scored.filter((line) => line.who === 'owner')
  check(owner.length > 0 && owner.every((line) => line.label === 'mine'), `every owner line is the owner's (${owner.map((l) => l.label).join(',')})`)
  // A fixture made for timing has no bad stretch to score.
  if (schedule.turns.some((turn) => turn.bad)) {
    check(owner.some((line) => line.bad), 'including lines in the stretch where the channel went wrong')
  }

  const far = (who) => [...new Set(scored.filter((line) => line.who === who).map((line) => line.label))]
  const a = far('a')
  const b = far('b')
  check(a.length === 1 && /^v\d+$/.test(a[0]), `the first far voice is one speaker (${a})`)
  check(b.length === 1 && /^v\d+$/.test(b[0]), `the second far voice is one speaker (${b})`)
  check(a[0] !== b[0], 'and they are two different speakers')

  const mixes = join(tmpdir(), `nib-e2e-${process.pid}`, 'call-mix')
  check(!existsSync(mixes) || readdirSync(mixes).length === 0, 'no copy of the call is left behind in the mix folder')

  const log = join(tmpdir(), `nib-e2e-${process.pid}`, 'recording-levels', 'note-e2e-2026-12-01T10-00-00.json')
  check(existsSync(log), 'the level log was written')
  const written = JSON.parse(readFileSync(log, 'utf-8'))
  check(written.mic.length === written.sys.length && written.mic.length >= schedule.seconds - 1, `one level a second on each channel (${written.mic.length})`)
  check((written.labelling?.mine ?? []).length > 0 && written.labelling?.coherent === true && written.labelling?.far === 2, `and what the labeller decided (${JSON.stringify(written.labelling?.leads)})`)
}
