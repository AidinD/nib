/**
 * Listening: the buffer of the last minutes, in the built app, with generated
 * audio only - no device, no room, nobody's meeting.
 *
 * Both captures are replaced in the page: the microphone by a 220 Hz tone, the
 * computer's sound by a 330 Hz tone at another level, so the file a save
 * writes can be checked channel by channel after the Opus round trip. With
 * NIB_E2E_CALL set to a fixture from scripts/make-call-fixture.mjs, a last
 * part plays that call through the two captures, saves it, and reads the
 * transcript - the words, the bookmark, and who said what.
 *
 *   1. Listen opens the devices; the strip says so; a bookmark is counted.
 *   2. A recording started while listening, reaching back into the buffer: no
 *      device is opened again, the buffer holds while it runs, and the
 *      recording begins with the buffer's seconds and carries both bookmarks.
 *   3. After it stops the buffer takes audio again - and a save (the hotkey
 *      path, which does not change the note on screen) holds only what came
 *      after the recording: nothing in both.
 *   4. The saved file is an ordinary two-channel recording: the microphone's
 *      tone on the left and the call's on the right, at their levels.
 *   5. The saved block is transcribed at once, though its note is not open.
 *   6. Save from the button opens the note; Stop closes the devices.
 *
 * The keys themselves are not pressed - Ctrl+Alt+S and +B would go to the
 * whole desktop - so the script calls what they call, through the door the app
 * opens under NIB_E2E (src/main/replay.ts). Their registration is real.
 */

import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { check } from './editor.mjs'

const fakeCaptures = (page) =>
  page.eval(`
    const ctx = new AudioContext()
    window.__opens = { mic: 0, system: 0 }
    window.__tracks = []
    const tone = (f, level) => () => {
      const osc = ctx.createOscillator(); osc.frequency.value = f
      const gain = ctx.createGain(); gain.gain.value = level
      const out = ctx.createMediaStreamDestination()
      osc.connect(gain); gain.connect(out); osc.start()
      window.__tracks.push(out.stream.getAudioTracks()[0])
      return out.stream
    }
    window.__hz = { mic: 220, system: 330 }
    window.__defaults = { input: 'Default - Microphone (Built-in)', output: 'Default - Speakers (Built-in)' }
    navigator.mediaDevices.enumerateDevices = async () => [
      { kind: 'audioinput', deviceId: 'default', label: window.__defaults.input, groupId: 'a' },
      { kind: 'audiooutput', deviceId: 'default', label: window.__defaults.output, groupId: 'b' }
    ]
    navigator.mediaDevices.getUserMedia = async () => { await ctx.resume(); window.__opens.mic += 1; const s = tone(window.__hz.mic, 0.3)(); window.__micTrack = s.getAudioTracks()[0]; return s }
    navigator.mediaDevices.getDisplayMedia = async () => { await ctx.resume(); window.__opens.system += 1; const s = tone(window.__hz.system, 0.1)(); window.__systemTrack = s.getAudioTracks()[0]; return s }
    return true`)

const inbox = (page) =>
  page.eval(`
    const index = await window.nib.loadIndex()
    return index.categories.filter(c => c.name === 'Inbox').flatMap(c => c.notes.map(n => ({ id: n.id, title: n.title })))`)

const html = (page, id) => page.eval(`return (await window.nib.readNote(${JSON.stringify(id)}))?.html ?? ''`)

/** The recording blocks in a note's HTML, as attribute maps. */
function blocks(text) {
  return [...text.matchAll(/<div ([^>]*data-recording=[^>]*)>/g)].map((match) =>
    Object.fromEntries([...match[1].matchAll(/data-([a-z-]+)="([^"]*)"/g)].map((pair) => [pair[1], pair[2]]))
  )
}

/** A 16-bit stereo WAV, as two channels of floats. */
function readWav(path) {
  const buffer = readFileSync(path)
  const channels = buffer.readUInt16LE(22)
  const rate = buffer.readUInt32LE(24)
  const frames = (buffer.length - 44) / (2 * channels)
  const left = new Float32Array(frames)
  const right = new Float32Array(frames)
  for (let i = 0; i < frames; i++) {
    left[i] = buffer.readInt16LE(44 + i * 4) / 32768
    right[i] = buffer.readInt16LE(46 + i * 4) / 32768
  }
  return { channels, rate, seconds: frames / rate, left, right }
}

/** Frequency by zero crossings, and RMS, over the middle of a channel. */
function measure(samples, rate) {
  const from = Math.floor(samples.length * 0.25)
  const to = Math.floor(samples.length * 0.75)
  let crossings = 0
  let sum = 0
  for (let i = from + 1; i < to; i++) {
    if ((samples[i - 1] < 0) !== (samples[i] < 0)) crossings++
    sum += samples[i] * samples[i]
  }
  return { hz: (crossings / 2) / ((to - from) / rate), rms: Math.sqrt(sum / (to - from)) }
}

const listening = (page) => page.eval(`return window.__nibReplay.state()`)
const press = (page, which) => page.eval(`await window.nib.replay.e2ePress(${JSON.stringify(which)}); return true`)

export default async (page) => {
  await page.waitFor(`document.querySelector('.card') !== null`)
  await fakeCaptures(page)

  // 1. Listen.
  await page.click('.listen-start')
  await page.waitFor(`document.querySelector('.listen-strip') !== null`, 'the listening strip')
  check(true, 'Listen turns on, and the header says so')
  await page.sleep(5000)
  await press(page, 'bookmark')
  await page.waitFor(`document.querySelector('.listen-marks')?.textContent.includes('1 bookmark')`, 'the bookmark counted')
  check(true, 'a bookmark while listening is counted on the strip')
  await page.sleep(5000)
  const before = await listening(page)
  check(before.seconds >= 9 && before.seconds <= 12, `about ten seconds are held (${before.seconds}s)`)
  check(before.bytes > 0 && before.bytes < 200000, `compressed in memory (${before.bytes} bytes for ${before.seconds}s)`)

  // 2. A recording that reaches back into the buffer - from the Ctrl+Alt+, prompt.
  await page.eval(`await window.nib.quick.e2ePress(); return true`)
  const prompt = await page.window('#quick')
  await prompt.waitFor(`document.querySelectorAll('.lead-chip').length >= 2`, 'where to start from, in the prompt')
  check(await prompt.eval(`return document.querySelector('.quick-save')?.textContent.startsWith('Save the last')`), 'the prompt offers where to start from, and Save')
  await prompt.waitFor(`document.activeElement?.classList.contains('quick-name')`, 'the name field has the focus')
  await prompt.type('Reached back')
  await prompt.eval(`[...document.querySelectorAll('.lead-chip')].pop().click(); document.querySelector('.quick').focus(); return true`)
  check(await prompt.eval(`return document.querySelector('.lead-chip.is-selected')?.textContent.startsWith('all')`), '"all of it" chosen')
  await prompt.key(13, 'Enter', 'Enter')
  await page.waitFor(`document.querySelector('.recording-bar') !== null`, 'recording from the prompt')
  check(true, 'a recording starts while listening')
  await page.waitFor(`document.querySelector('.listen-strip.is-held') !== null`, 'the strip held')
  check(true, 'the buffer holds while the recording runs')
  await page.sleep(4000)
  await press(page, 'bookmark')
  await page.sleep(1500)
  const opens = await page.eval(`return window.__opens`)
  check(opens.mic === 1 && opens.system === 1, `the devices were opened once, for both (${JSON.stringify(opens)})`)
  await page.eval(`return await window.__nibQuick.stop()`)
  await page.waitFor(`document.querySelector('.listen-strip.is-held') === null`, 'the strip back')
  const recordedNote = (await inbox(page)).find((note) => note.title === 'Reached back')
  check(recordedNote !== undefined, 'the recording landed in its Inbox note')
  const recorded = blocks(await html(page, recordedNote.id))[0]
  const recordedSeconds = Number(recorded.seconds)
  check(recordedSeconds >= 14 && recordedSeconds <= 18, `it began with the buffer's ten seconds (${recordedSeconds}s)`)
  const marks = (recorded.bookmarks ?? '').split(',').map(Number)
  check(marks.length === 2 && Math.abs(marks[0] - 5) <= 1 && Math.abs(marks[1] - 15) <= 2, `and carries both bookmarks, at their seconds (${recorded.bookmarks})`)
  check(existsSync(recorded.recording), 'its audio is on disk')
  const recordedWav = readWav(recorded.recording)
  const early = { left: recordedWav.left.subarray(16000, 16000 * 8), right: recordedWav.right.subarray(16000, 16000 * 8) }
  const earlyLeft = measure(early.left, 16000)
  check(Math.abs(earlyLeft.hz - 220) < 10, `the lead part of the file is the microphone's tone (${earlyLeft.hz.toFixed(1)} Hz)`)

  // 3. Listening again after the recording; a save holds only what came after it.
  await page.sleep(6000)
  const after = await listening(page)
  check(after.seconds >= 5 && after.seconds <= 8, `the buffer took audio again from the stop, and nothing from before (${after.seconds}s)`)
  const shownBefore = await page.eval(`const t = document.querySelector('.doc-title'); return t === null ? null : (t.value ?? t.textContent)`)
  const notesBefore = new Set((await inbox(page)).map((note) => note.id))
  await press(page, 'save')
  await page.waitFor(`document.querySelector('.listen-label')?.textContent.startsWith('Saved')`, 'the save confirmed', 30)
  const savedNote = (await inbox(page)).filter((note) => !notesBefore.has(note.id)).find((note) => /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}–\d{2}:\d{2}$/.test(note.title))
  check(savedNote !== undefined, `the save is a new Inbox note named for its span (${savedNote?.title})`, JSON.stringify(await inbox(page)))
  const shownAfter = await page.eval(`const t = document.querySelector('.doc-title'); return t === null ? null : (t.value ?? t.textContent)`)
  check(shownBefore === shownAfter, 'the hotkey save did not change the note on screen')
  const saved = blocks(await html(page, savedNote.id))[0]
  check(saved.source === 'listening', 'the block says it is a saved listening')
  check(Number(saved.seconds) >= 5 && Number(saved.seconds) <= 9, `it holds only the seconds after the recording (${saved.seconds}s)`)
  const fresh = await listening(page)
  check(fresh.on && fresh.seconds <= 3, `the buffer goes on listening, from empty (${fresh.seconds}s)`)

  // 4. The saved file, channel by channel, after Opus and back.
  const wav = readWav(saved.recording)
  check(wav.channels === 2 && wav.rate === 16000, 'the saved file is 16 kHz two-channel, as a recording is')
  const left = measure(wav.left, wav.rate)
  const right = measure(wav.right, wav.rate)
  check(Math.abs(left.hz - 220) < 10 && Math.abs(right.hz - 330) < 10, `the microphone is on the left and the call on the right (${left.hz.toFixed(1)} / ${right.hz.toFixed(1)} Hz)`)
  // Tones at 0.3 and 0.1 are RMS 0.212 and 0.071 - the lead survives the codec.
  const lead = 20 * Math.log10(left.rms / right.rms)
  check(Math.abs(left.rms - 0.212) < 0.03 && Math.abs(lead - 9.5) < 1.5, `and their levels survive the codec (${left.rms.toFixed(3)} / ${right.rms.toFixed(3)}, ${lead.toFixed(1)} dB apart)`)

  // 5. Transcribed at once, though the note is not on screen.
  const ready = await page.eval(`return (await window.nib.transcribeStatus('sv')).ready`)
  if (ready) {
    await page.waitFor(
      `(async () => (await window.nib.readNote(${JSON.stringify(savedNote.id)}))?.html.includes('data-transcript'))()`,
      'the transcript written into the closed note',
      240
    )
    check(true, 'the saved buffer was transcribed without its note being opened')
  } else {
    console.log('  SKIPPED: no whisper here, so the transcription itself is not checked')
  }

  // 6. The default devices change under a running capture, and a source ends.
  await page.eval(`return (window.__oldMic = window.__micTrack, true)`)
  await page.eval(`window.__hz.mic = 440; window.__defaults.input = 'Default - Headset (USB)'; navigator.mediaDevices.dispatchEvent(new Event('devicechange')); return true`)
  await page.waitFor(`window.__opens.mic === 2`, 'the microphone opened again on the new default', 10)
  check(await page.eval(`return window.__oldMic.readyState === 'ended'`), 'a changed default input is followed, and the old device let go')
  await page.eval(`window.__hz.system = 550; window.__systemTrack.dispatchEvent(new Event('ended')); return true`)
  await page.waitFor(`window.__opens.system === 2`, 'the loopback opened again after it ended', 10)
  check(await page.eval(`return document.querySelector('.listen-label')?.textContent.includes('stopped') !== true`), 'a source that ended and came back is not reported as a problem')
  await page.sleep(5000)

  // 7. A hotkey save with the window minimised: the decode must not be throttled.
  await page.eval(`await window.nib.minimizeWindow(); return true`)
  await page.sleep(500)
  const minimisedBefore = new Set((await inbox(page)).map((note) => note.id))
  const started = Date.now()
  await press(page, 'save')
  await page.waitFor(`document.querySelector('.listen-label')?.textContent.startsWith('Saved')`, 'the minimised save confirmed', 30)
  const minimisedTook = (Date.now() - started) / 1000
  const minimised = (await inbox(page)).find((note) => !minimisedBefore.has(note.id))
  check(minimised !== undefined && minimisedTook < 10, `a save while minimised finishes (${minimisedTook.toFixed(1)}s)`)
  const switched = readWav(blocks(await html(page, minimised.id))[0].recording)
  const tail = { left: switched.left.subarray(switched.left.length - 16000 * 3), right: switched.right.subarray(switched.right.length - 16000 * 3) }
  const tailLeft = measure(tail.left, 16000)
  const tailRight = measure(tail.right, 16000)
  check(Math.abs(tailLeft.hz - 440) < 15 && Math.abs(tailRight.hz - 550) < 15, `after the change the buffer holds the new devices (${tailLeft.hz.toFixed(1)} / ${tailRight.hz.toFixed(1)} Hz)`)

  // 8. Save from the button opens the note; Stop closes the devices.
  await page.sleep(3000)
  await page.click('.listen-save')
  await page.waitFor(`document.querySelector('.doc-body [data-recording][data-source="listening"]') !== null`, 'the saved block on screen', 30)
  check(true, 'Save from the button opens the saved note, with its block')
  await page.click('.listen-stop')
  await page.waitFor(`document.querySelector('.listen-start') !== null`, 'Listen off')
  const live = await page.eval(`return window.__tracks.filter(t => t.readyState === 'live').length`)
  check(live === 0, `stopping closes the devices (${live} still live)`)

  // The real engines on a call, when a fixture is given.
  const dir = (process.env.NIB_E2E_CALL ?? '').trim()
  if (dir.length === 0) {
    console.log('  SKIPPED: NIB_E2E_CALL is not set - the call part needs scripts/make-call-fixture.mjs')
    return
  }
  await callPart(page, dir)
}

/** Play a fixture call through the two captures, listen to it, save, and read the transcript. */
async function callPart(page, dir) {
  const schedule = JSON.parse(readFileSync(join(dir, 'schedule.json'), 'utf-8'))
  const bytes = readFileSync(join(dir, 'call.wav'))
  await page.eval(`window.__wav = []; return true`)
  const base64 = bytes.toString('base64')
  for (let at = 0; at < base64.length; at += 1_000_000) {
    await page.eval(`window.__wav.push(${JSON.stringify(base64.slice(at, at + 1_000_000))}); return true`)
  }
  await page.eval(`
    const raw = Uint8Array.from(atob(window.__wav.join('')), c => c.charCodeAt(0))
    const view = new DataView(raw.buffer)
    const frames = (raw.length - 44) / 4
    const ctx = new AudioContext()
    const channel = (which) => {
      const buffer = ctx.createBuffer(1, frames, 16000)
      const data = buffer.getChannelData(0)
      for (let i = 0; i < frames; i++) data[i] = view.getInt16(44 + i * 4 + which * 2, true) / 32768
      return buffer
    }
    const buffers = [channel(0), channel(1)]
    const play = (which) => {
      const source = ctx.createBufferSource(); source.buffer = buffers[which]
      const out = ctx.createMediaStreamDestination(); source.connect(out); source.start()
      return out.stream
    }
    navigator.mediaDevices.getUserMedia = async () => { await ctx.resume(); return play(0) }
    navigator.mediaDevices.getDisplayMedia = async () => { await ctx.resume(); return play(1) }
    return true`)
  // The fixture speaks English; the block takes the last language used.
  await page.eval(`localStorage.setItem('nib.language', 'en'); return true`)
  await page.click('.listen-start')
  await page.waitFor(`document.querySelector('.listen-strip') !== null`, 'listening to the call')
  const started = Date.now()
  // A bookmark three seconds into the fourth turn.
  const turn = schedule.turns[3]
  await page.sleep((turn.from + 3) * 1000 - (Date.now() - started))
  await press(page, 'bookmark')
  await page.sleep(schedule.seconds * 1000 + 1500 - (Date.now() - started))
  await page.click('.listen-save')
  await page.waitFor(`document.querySelector('.doc-body [data-recording][data-source="listening"]') !== null`, 'the call saved', 60)
  await page.waitFor(`document.querySelector('.doc-body [data-transcript]') !== null`, 'the call transcribed', 600)
  const text = await page.eval(`return document.querySelector('.doc-body [data-transcript]').textContent`)
  check(/release plan/i.test(text), 'the transcript has the call\'s words in it')
  const marked = await page.eval(`return [...document.querySelectorAll('.doc-body [data-transcript] p[data-bookmark]')].map(p => p.textContent)`)
  check(marked.length === 1, `one line is bookmarked (${JSON.stringify(marked)})`)
  check(/test results/i.test(marked[0] ?? ''), 'the line that was being said when it was pressed')
  const owner = await page.eval(`
    return [...document.querySelectorAll('.doc-body [data-transcript] [data-speaker]')].map(s => s.dataset.speaker)`)
  check(owner.includes('mine'), `the owner's lines are labelled as the owner's (${[...new Set(owner)].join(',')})`)
  await page.click('.listen-stop')
}
