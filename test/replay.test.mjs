/**
 * The listening buffer's bookkeeping - what it holds, what it forgets, where a
 * recording's lead is cut, where a bookmark lands - with packets made up here.
 * The encoding itself is WebCodecs and runs in the page; it is exercised in
 * test/e2e/listen.steps.mjs.
 */

import { describe, it } from 'node:test'
import assert from 'node:assert/strict'

import {
  BLOCK_FRAMES,
  Decimator,
  interleave,
  leadChoices,
  RATE,
  ReplayStore
} from '../src/renderer/src/lib/replay-store.ts'
import { transcriptHtml } from '../src/renderer/src/lib/notes.ts'
import { replayTitle } from '../src/shared/replay.ts'

/** 60 ms packets, the size the buffer encodes. */
const PACKET = 960
/** Measured: 60 minutes of a two-channel call at 24 kbit/s was 9.3 MB a channel. */
const PACKET_BYTES = 155

/** Feed `seconds` of audio, the way the sink and the encoders between them do. */
function feed(store, seconds, keepMinutes = Infinity) {
  const frames = Math.round(seconds * RATE)
  const end = store.cursor + frames
  for (let at = store.cursor; at + PACKET <= end; at += PACKET) {
    for (const channel of store.channels) {
      channel.append({ at, data: new Uint8Array(PACKET_BYTES) })
    }
  }
  store.cursor = end
  if (Number.isFinite(keepMinutes)) {
    store.keepLast(keepMinutes * 60 * RATE)
  }
}

describe('what the buffer holds', () => {
  it('keeps the last N minutes - never less, and at most one block more', () => {
    const store = new ReplayStore()
    // Fed in pieces, as it is live, so forgetting happens along the way.
    for (let minute = 0; minute < 90; minute++) {
      feed(store, 60, 60)
    }
    const held = store.seconds()
    assert.ok(held >= 60 * 60, `held ${held}s`)
    assert.ok(held <= 60 * 60 + BLOCK_FRAMES / RATE + 1, `held ${held}s`)
  })

  it('is about 18 MB for an hour of two channels at the measured rate', () => {
    const store = new ReplayStore()
    feed(store, 3600)
    const megabytes = store.bytes() / 1e6
    assert.ok(megabytes > 17 && megabytes < 19.5, `${megabytes} MB`)
  })

  it('forgets a bookmark with the audio it was in', () => {
    const store = new ReplayStore()
    feed(store, 30)
    store.bookmark()
    feed(store, 120, 1)
    assert.deepEqual(store.bookmarks, [])
  })

  it('counts two presses in the same second as one bookmark', () => {
    const store = new ReplayStore()
    feed(store, 10)
    store.bookmark()
    store.bookmark()
    feed(store, 2)
    store.bookmark()
    assert.equal(store.bookmarks.length, 2)
  })

  it('says where a bookmark is in the file a save writes, after the start was forgotten', () => {
    const store = new ReplayStore()
    feed(store, 600)
    store.bookmark() // at 10:00 of listening
    feed(store, 300, 5) // only the last five minutes are kept
    const [at] = store.bookmarkSeconds()
    const start = store.start() / RATE
    assert.equal(at, Math.round(600 - start))
    assert.ok(at >= 0 && at <= 300, `${at}`)
  })
})

describe('a recording that reaches back into the buffer', () => {
  it('takes the last minutes off the end, cut on a packet, and leaves the rest', () => {
    const store = new ReplayStore()
    feed(store, 20 * 60)
    store.bookmark()
    feed(store, 3 * 60)
    const before = store.cursor
    const tail = store.takeLast(5 * 60 * RATE)

    const span = (tail.cursor - tail.start()) / RATE
    assert.ok(span >= 5 * 60 && span < 5 * 60 + PACKET / RATE + 0.001, `the tail is ${span}s`)
    assert.equal(tail.start() % PACKET, 0, 'the cut lands on a packet')
    assert.equal(tail.cursor, before)
    // The bookmark at 20:00 is two minutes into the five-minute lead.
    assert.deepEqual(tail.bookmarkSeconds(), [Math.round((20 * 60 * RATE - tail.start()) / RATE)])
    assert.equal(store.bookmarks.length, 0, 'and is no longer in the buffer')

    // What is left ends where the tail begins, so the timeline stays gapless.
    assert.equal(store.cursor, tail.start())
    assert.ok(Math.abs(store.seconds() - 18 * 60) < 1, `${store.seconds()}s left`)
  })

  it('takes everything when asked for more than is held', () => {
    const store = new ReplayStore()
    feed(store, 90)
    const tail = store.takeLast(60 * 60 * RATE)
    assert.ok(Math.abs(tail.seconds() - 90) < 0.1)
    assert.equal(store.seconds(), 0)
  })

  it('takes nothing for a lead of zero', () => {
    const store = new ReplayStore()
    feed(store, 90)
    const tail = store.takeLast(0)
    assert.equal(tail.seconds(), 0)
    assert.ok(Math.abs(store.seconds() - 90) < 0.1)
  })

  it('takes audio in again after the recording from where the remainder ends', () => {
    const store = new ReplayStore()
    feed(store, 120)
    store.takeLast(60 * RATE)
    feed(store, 30)
    const times = [...store.channels[0].packets()].map((packet) => packet.at)
    const steps = new Set(times.slice(1).map((at, index) => at - times[index]))
    assert.deepEqual([...steps], [PACKET], 'no gap and no overlap in the timeline')
  })

  it('offers only the leads that are shorter than what is held, and all of it', () => {
    assert.deepEqual(leadChoices(0).map((choice) => choice.seconds), [0])
    assert.deepEqual(leadChoices(200).map((choice) => choice.seconds), [0, 120, 200])
    assert.deepEqual(
      leadChoices(3600).map((choice) => choice.label),
      ['now', '2 min back', '5 min back', '15 min back', 'all 60 min']
    )
  })
})

describe('when the held audio was heard', () => {
  it('follows the wall clock across a stretch a recording held the buffer', () => {
    const store = new ReplayStore()
    store.anchor(0)
    feed(store, 600)
    store.takeLast(120 * RATE) // a recording took the last two minutes
    store.anchor(30 * 60 * 1000) // and the buffer resumed half an hour after it began
    feed(store, 60)
    assert.equal(store.wallAt(store.start()), 0)
    assert.equal(store.wallAt(480 * RATE + 30 * RATE), 30 * 60 * 1000 + 30 * 1000)
  })

  it('moves its start forward as the oldest audio is forgotten', () => {
    const store = new ReplayStore()
    store.anchor(1000)
    feed(store, 600, 5)
    const start = store.wallAt(store.start())
    assert.ok(Math.abs(start - (1000 + (store.start() / RATE) * 1000)) < 1)
    assert.ok(start >= 1000 + 290 * 1000)
  })
})

describe('decoding back to the recording format', () => {
  it('drops two samples in three, carrying the phase across chunks', () => {
    const whole = Float32Array.from({ length: 1000 }, (_, index) => index)
    const once = new Decimator().push(whole)
    const pieces = new Decimator()
    const parts = [whole.subarray(0, 7), whole.subarray(7, 500), whole.subarray(500, 501), whole.subarray(501)]
    const joined = parts.flatMap((part) => [...pieces.push(part)])
    assert.deepEqual(joined, [...once])
    assert.equal(once.length, 334)
    assert.equal(once[1], 3)
  })

  it('interleaves left and right, clamped to 16 bits', () => {
    const frames = interleave(Float32Array.from([0.5, 2]), Float32Array.from([-0.5, -2]))
    assert.deepEqual([...frames], [16383, -16384, 32767, -32768])
  })
})

describe('a bookmark in the transcript', () => {
  const segments = [
    { start: '00:00:00', end: '00:00:05', text: 'First.', speaker: '0' },
    { start: '00:00:05', end: '00:00:12', text: 'The important thing.', speaker: '1' },
    { start: '00:00:12', end: '00:00:20', text: 'After it.', speaker: '0' }
  ]

  it('marks the line that was being said when it was pressed', () => {
    const html = transcriptHtml(segments, 1, { mine: 'Jag', theirs: 'Dem' }, undefined, [9])
    const marked = html.match(/<p data-bookmark="1">[^]*?<\/p>/g) ?? []
    assert.equal(marked.length, 1)
    assert.match(marked[0], /The important thing/)
    assert.match(html, /1 bokmärke/)
  })

  it('marks the first line for a bookmark before anything was said, and a line once for two', () => {
    const html = transcriptHtml(segments, 1, undefined, undefined, [0, 1, 2])
    assert.equal((html.match(/data-bookmark/g) ?? []).length, 1)
    assert.match(html, /<p data-bookmark="1"><em>00:00<\/em> First\./)
  })

  it('leaves a transcript without bookmarks as it was', () => {
    assert.equal(transcriptHtml(segments, 1), transcriptHtml(segments, 1, undefined, undefined, []))
  })
})

describe('a saved buffer is named for the time it covers', () => {
  it('as the day and the span', () => {
    const end = new Date(2026, 11, 7, 14, 5).getTime()
    assert.equal(replayTitle(end - 47 * 60 * 1000, end), '2026-12-07 13:18–14:05')
  })
})
