/**
 * Tests for labelling a two-channel call by voice - see src/shared/call-voices.ts.
 *
 * Synthetic throughout: the levels are built frame by frame, and the voices are
 * what the separation would have put on each line. The separation itself, and
 * whisper, are exercised against real engines by test/e2e/call-voices.steps.mjs.
 *
 * The setup being modelled is a desk microphone and desk speakers. A voice in
 * the room is loud on the microphone and absent from the speaker channel; a voice
 * on the call is loud on the speaker channel and reaches the microphone only as
 * bleed through the room, much quieter.
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { FRAME_SECONDS, labelCall, levelsPerSecond, measureFrames } from '../src/shared/call-voices.ts'
import { transcriptHtml } from '../src/renderer/src/lib/notes.ts'

const amp = (db) => 10 ** (db / 20)

/** Levels for `seconds` of call, filled in by `fill(second) -> [micDb, sysDb]`. */
function levels(seconds, fill) {
  const per = Math.round(1 / FRAME_SECONDS)
  const mic = []
  const sys = []
  for (let frame = 0; frame < seconds * per; frame += 1) {
    const [m, s] = fill(Math.floor(frame / per))
    mic.push(amp(m))
    sys.push(amp(s))
  }
  return { frame: FRAME_SECONDS, mic, sys }
}

const clock = (s) => `00:${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`

/** A line from `from` to `to` seconds, placed on `voice` by the separation, labelled `speaker` by whisper. */
const line = (from, to, voice, speaker) => ({
  start: clock(from),
  end: clock(to),
  startMs: from * 1000,
  endMs: to * 1000,
  text: `line at ${from}`,
  ...(voice === undefined ? {} : { voice }),
  ...(speaker === undefined ? {} : { speaker })
})

const OWNER = [-20, -60] // near the mic, nothing on the speakers
const FAR = [-38, -20] // on the speakers, bleeding into the mic
const SILENT = [-70, -70]

/**
 * A call in turns of ten seconds: owner, far voice A, owner, far voice B, ...
 * The separation numbered them as it found them: the owner is voice 2 here, to
 * prove nothing depends on the owner speaking first.
 */
function call(turns, ownerLevels = () => OWNER) {
  const segments = []
  const who = []
  turns.forEach((voice, index) => {
    const from = index * 10
    segments.push(line(from, from + 9, voice, voice === 2 ? '0' : '1'))
    for (let s = from; s < from + 10; s += 1) {
      who[s] = s < from + 9 ? voice : null
    }
  })
  const lv = levels(turns.length * 10, (s) => (who[s] === null ? SILENT : who[s] === 2 ? ownerLevels(s) : FAR))
  return { segments, levels: lv }
}

describe('a call with two people on the far side', () => {
  it('splits them into two speakers, and keeps the owner as the microphone side', () => {
    const { segments, levels: lv } = call([1, 2, 3, 2, 1, 2, 3, 2])
    const result = labelCall(segments, lv)
    assert.equal(result.far, 2)
    assert.deepEqual(result.verdict.mine, [2])
    const labels = result.segments.map((s) => (s.voice === undefined ? `side${s.speaker}` : `v${s.voice}`))
    assert.deepEqual(labels, ['v1', 'side0', 'v2', 'side0', 'v1', 'side0', 'v2', 'side0'])
  })

  it('prints as the owner\'s name and Speaker 1, Speaker 2', () => {
    const { segments, levels: lv } = call([1, 2, 3, 2, 1, 2, 3, 2])
    const result = labelCall(segments, lv)
    const html = transcriptHtml(result.segments, 1, { mine: 'Jag', theirs: 'De' }, { count: result.far })
    assert.match(html, /data-speaker="v1">Speaker 1</)
    assert.match(html, /data-speaker="mine">Jag</)
    assert.match(html, /data-speaker="v2">Speaker 2</)
    assert.doesNotMatch(html, /data-speaker="theirs"/)
  })
})

describe('the owner\'s channel going wrong for a stretch', () => {
  // Ten owner turns; from the sixth on, the owner's voice is louder on the
  // speaker channel than on the microphone - the bleed case.
  const turns = [2, 1, 2, 3, 2, 1, 2, 3, 2, 1, 2, 3, 2, 1, 2, 3, 2, 1, 2, 3]

  it('still gives the owner every line when the speakers win the last stretch', () => {
    const { segments, levels: lv } = call(turns, (s) => (s >= 120 ? [-40, -22] : OWNER))
    // whisper's own labels say the far side for those lines, which is the fault.
    assert.ok(segments.some((s, i) => s.voice === 2 && i * 10 >= 120))
    for (const s of segments) {
      if (s.voice === 2 && s.startMs >= 120000) {
        s.speaker = '1'
      }
    }
    const result = labelCall(segments, lv)
    const owner = result.segments.filter((_, i) => turns[i] === 2)
    assert.ok(owner.every((s) => s.speaker === '0' && s.voice === undefined), JSON.stringify(owner))
    assert.equal(result.far, 2)
  })

  it('still does when the stretch is more than half the call', () => {
    // From the ninth turn of twenty: about 60% of the owner's lines.
    const { segments, levels: lv } = call(turns, (s) => (s >= 80 ? [-40, -22] : OWNER))
    const result = labelCall(segments, lv)
    const owner = result.segments.filter((_, i) => turns[i] === 2)
    assert.ok(owner.every((s) => s.speaker === '0'), JSON.stringify(result.verdict))
  })

  it('still gives the owner every line when the microphone goes quiet', () => {
    const { segments, levels: lv } = call(turns, (s) => (s >= 120 ? [-58, -66] : OWNER))
    const result = labelCall(segments, lv)
    const owner = result.segments.filter((_, i) => turns[i] === 2)
    assert.ok(owner.every((s) => s.speaker === '0'), JSON.stringify(owner))
  })

  it('keeps whisper\'s labels when the channels cannot say which voice is the owner\'s', () => {
    // The owner is louder on the speakers for almost the whole call.
    const { segments, levels: lv } = call(turns, (s) => (s >= 20 ? [-40, -22] : OWNER))
    const result = labelCall(segments, lv)
    assert.equal(result.segments, null)
    assert.match(result.verdict.why, /clearly nearer/)
  })
})

describe('what is left alone', () => {
  it('one far voice is the far side, not "Speaker 1"', () => {
    const { segments, levels: lv } = call([1, 2, 1, 2])
    const result = labelCall(segments, lv)
    assert.equal(result.far, 1)
    assert.ok(result.segments.every((s) => s.voice === undefined))
    assert.deepEqual(result.segments.map((s) => s.speaker), ['1', '0', '1', '0'])
  })

  it('one voice in all is not a split', () => {
    const { segments, levels: lv } = call([2, 2, 2])
    assert.equal(labelCall(segments, lv).segments, null)
  })

  it('a line the separation placed nowhere keeps whisper\'s label', () => {
    const { segments, levels: lv } = call([1, 2, 3])
    segments.push(line(30, 31, undefined, '?'))
    const result = labelCall(segments, lv)
    assert.deepEqual(result.segments.at(-1), segments.at(-1))
  })
})

describe('what the review found', () => {
  it('a meeting in the room, with nothing playing, is not a call - the louder person is not made the owner', () => {
    // Two people at the table: both only on the microphone, the speakers digital zero.
    const segments = [line(0, 9, 1, '0'), line(10, 19, 2, '0'), line(20, 29, 1, '0'), line(30, 39, 2, '0')]
    const lv = levels(40, (s) => (s % 20 < 10 ? [-15, -200] : [-25, -200]))
    const result = labelCall(segments, lv)
    assert.equal(result.segments, null)
    assert.match(result.verdict.why, /louder on the speaker channel/)
  })

  it('a noisy microphone in the far side\'s pauses does not make a far voice the owner', () => {
    // Far voices speak for half of each line and pause for the rest; in the
    // pauses the microphone is a fan at -45 dB and the speakers are silent.
    const { segments } = call([1, 2, 3, 2, 1, 2, 3, 2])
    const lv = levels(80, (s) => {
      const turn = Math.floor(s / 10)
      const voice = [1, 2, 3, 2, 1, 2, 3, 2][turn]
      if (s % 10 === 9) return [-45, -200]
      if (voice === 2) return OWNER
      return s % 10 < 5 ? FAR : [-45, -200]
    })
    const result = labelCall(segments, lv)
    assert.deepEqual(result.verdict.mine, [2], JSON.stringify(result.verdict))
    assert.equal(result.far, 2)
  })

  it('a voice with a second of sound neither wins nor blocks', () => {
    const { segments, levels: lv } = call([1, 2, 3, 2, 1, 2])
    // A one-second "mm" from a fourth cluster, as clean as the owner.
    segments.push({ ...line(59, 60, 4, '0') })
    for (let f = 590; f < 600; f += 1) {
      lv.mic[f] = 10 ** (-18 / 20)
      lv.sys[f] = 10 ** (-60 / 20)
    }
    const result = labelCall(segments, lv)
    // As clean as the owner, so on his side - and it does not stop the far side
    // being split, because the owner is still one voice for nearly all of it.
    assert.ok(result.verdict.mine.includes(2) && result.verdict.coherent, JSON.stringify(result.verdict))
    assert.equal(result.segments.at(-1).speaker, '0')
  })

  it('a far-side line no voice was placed on is "?" when the far side is several people', () => {
    const { segments, levels: lv } = call([1, 2, 3, 2, 1, 2, 3, 2])
    segments.push(line(80, 81, undefined, '1'))
    const result = labelCall(segments, lv)
    assert.equal(result.far, 2)
    assert.equal(result.segments.at(-1).speaker, '?')
  })
})

describe('a separation that splits people into fragments', () => {
  /*
   * The first real call: two people came back as 56 voices. 0.24.22 compared the
   * owner's biggest fragment with the runner-up - another fragment of the owner -
   * decided "not a call", and kept whisper's labels without saying so. Here the
   * owner is five fragments and the one far-side person is three, two of them big.
   */
  const OWNER_PARTS = [2, 4, 5, 6, 7]
  const FAR_PARTS = [1, 1, 3, 1, 3, 8]
  function fragmented() {
    const segments = []
    const who = []
    let at = 0
    for (let turn = 0; turn < 12; turn += 1) {
      const owner = turn % 2 === 1
      const voice = owner ? OWNER_PARTS[Math.floor(turn / 2) % OWNER_PARTS.length] : FAR_PARTS[Math.floor(turn / 2) % FAR_PARTS.length]
      segments.push(line(at, at + 9, voice, owner ? '0' : '1'))
      for (let s = at; s < at + 10; s += 1) who[s] = s < at + 9 ? (owner ? 'owner' : 'far') : null
      at += 10
    }
    const lv = levels(at, (s) => (who[s] === null ? SILENT : who[s] === 'owner' ? OWNER : FAR))
    return { segments, levels: lv }
  }

  it('still gives every owner line to the owner', () => {
    const { segments, levels: lv } = fragmented()
    const result = labelCall(segments, lv)
    assert.notEqual(result.segments, null, JSON.stringify(result.verdict))
    const owner = result.segments.filter((_, i) => i % 2 === 1)
    assert.ok(owner.every((s) => s.speaker === '0' && s.voice === undefined), JSON.stringify(owner))
    assert.deepEqual([...result.verdict.mine].sort(), [2, 4, 5, 6, 7])
  })

  it('prints the far side as one person, because the owner\'s own split shows the count cannot be trusted', () => {
    const { segments, levels: lv } = fragmented()
    const result = labelCall(segments, lv)
    assert.equal(result.verdict.coherent, false)
    assert.equal(result.far, 1)
    const far = result.segments.filter((_, i) => i % 2 === 0)
    assert.ok(far.every((s) => s.speaker === '1' && s.voice === undefined), JSON.stringify(far))
    const html = transcriptHtml(result.segments, 2, { mine: 'Jag', theirs: 'De' }, undefined)
    assert.match(html, /data-speaker="theirs">De</)
    assert.doesNotMatch(html, /data-speaker="v\d/)
  })

  it('says why when it keeps whisper\'s labels, so nothing falls back unseen', () => {
    const segments = [line(0, 9, 1, '0'), line(10, 19, 2, '0')]
    const lv = levels(20, () => [-20, -200])
    const result = labelCall(segments, lv)
    assert.equal(result.segments, null)
    assert.ok((result.verdict.why ?? '').length > 0)
  })
})

describe('the levels', () => {
  it('are measured per channel from interleaved stereo', () => {
    const samples = new Int16Array(3200)
    for (let i = 0; i < 1600; i += 1) {
      samples[i * 2] = 16384 // the microphone, at half scale
      samples[i * 2 + 1] = 0
    }
    const { mic, sys } = measureFrames(samples, 1600)
    assert.equal(mic.length, 1)
    assert.ok(Math.abs(mic[0] - 0.5) < 1e-9)
    assert.equal(sys[0], 0)
  })

  it('are logged one number a second, in decibels', () => {
    const lv = levels(3, (s) => (s === 1 ? [-20, -60] : [-60, -20]))
    const per = levelsPerSecond(lv)
    assert.deepEqual(per.mic, [-60, -20, -60])
    assert.deepEqual(per.sys, [-20, -60, -20])
  })
})
