/*
 * Who spoke, on a call recorded as two channels - the microphone on the left,
 * the machine's own output on the right.
 *
 * whisper labels a two-channel file by which channel was louder in each segment,
 * and that is all the old transcript knew. It has two faults, both met on a real
 * meeting with three people, a desk microphone and desk speakers (no headset, and
 * none coming):
 *
 *  - Everyone on the far side comes back as one person, because the far side is
 *    one channel.
 *  - When the microphone channel loses to the speaker channel for a stretch -
 *    the far side bleeding back through the room, the microphone level dropping
 *    - the owner's own words are handed to the far side, silently, for as long as
 *    it lasts. On that meeting it was the last thirteen minutes.
 *
 * So the channels no longer say who spoke on each line; voices do. The two
 * channels are mixed and the voices separated (the same models a one-microphone
 * recording uses), and the channels are asked about each VOICE instead, over the
 * whole call: is it nearer the microphone, or on the speaker channel? A stretch
 * where the channel test goes wrong cannot move a whole voice, because the answer
 * is read off the best fifth of everything that voice said. The best fifth rather
 * than the middle, because the stretch that went wrong on that meeting was more
 * than half of it: a voice in the room still has its moments of being clearly
 * nearest the microphone, and a voice on the call never has one, since it reaches
 * the microphone only through the room.
 *
 * ## Side first, because the separation splits people
 *
 * On the first real call it ran on (two people, 26 minutes) the separation found
 * 56 voices. 0.24.22 looked for ONE voice nearest the microphone and compared it
 * with the runner-up; the runner-up was another fragment of the owner, so it
 * decided "not a call" and kept the channel labels without anyone seeing why. So
 * every voice is now put on a side on its own: clearly louder on the microphone is
 * the owner, however many fragments he comes in; clearly louder on the speakers is
 * the far side. Neither side depends on the separation counting people right.
 *
 * Counting the far side does, so it is only trusted when the separation shows it
 * can count: the owner is one person, so when his side came out as essentially one
 * voice, the far side's voices are taken as people - two to four, each with a real
 * share of the far side's time - and print as Speaker 1, Speaker 2. Otherwise the
 * far side prints as one person, under its name, as before 0.24.22.
 *
 * When it cannot tell - no voice clearly louder on the speaker channel (a meeting
 * in the room with nothing playing, or speakers so loud the microphone hears them
 * as well as the loopback), or none clearly nearer the microphone - nothing
 * is relabelled and whisper's channel labels stand, with the reason given on the
 * recording's block and in the level log. See DECISIONS 2026-12-02.
 *
 * Pure, so `npm test` reaches it without an app or an engine.
 */

/** How long one level frame is. Fine enough to follow a reply, coarse enough to be cheap. */
export const FRAME_SECONDS = 0.1

/** Below this a frame is silence on both channels and says nothing about either. */
export const SILENCE_DB = -50

/** Where decibels stop: below this a channel is treated as silent, not as minus infinity. */
export const FLOOR_DB = -70

/** The least each side must have - two seconds of sound - for there to be a call to label. */
export const MIN_FRAMES = 20

/** Which share of a voice's frames its lead is read at: the 80th percentile. */
export const LEAD_PERCENTILE = 0.8

/**
 * How far a voice's lead must be from level, either way, to put it on a side.
 *
 * A voice in the room reaches a desk microphone directly and the speaker channel
 * not at all; a voice on the call reaches the speaker channel directly and the
 * microphone only through the room. On the first real call the two sides sat at
 * +11 to +45 dB and -6 to -39 dB. A voice within 6 dB of level is on neither, and
 * its lines keep whisper's own label.
 */
export const SIDE_DB = 6

/** The owner's largest voice must hold this share of his side for the separation to be trusted to count. */
export const COHERENT_SHARE = 0.8

/** A far voice counts as a person with at least this share of the far side's time, and ten seconds. */
export const PERSON_SHARE = 0.15
export const PERSON_FRAMES = 100

/** The far side is split into at most this many people. */
export const MAX_FAR = 4

/** Per-frame RMS of each channel, linear, 0..1. */
export interface ChannelLevels {
  frame: number
  mic: number[]
  sys: number[]
}

export function decibels(rms: number): number {
  return 20 * Math.log10(Math.max(rms, 1e-6))
}

/**
 * The RMS of each channel in frames of `frameSamples` samples, from interleaved
 * 16-bit stereo - left the microphone, right the machine's output, which is how
 * the recorder writes them.
 */
export function measureFrames(samples: Int16Array, frameSamples: number): { mic: number[]; sys: number[] } {
  const frames = Math.floor(samples.length / 2 / frameSamples)
  const mic: number[] = new Array(frames)
  const sys: number[] = new Array(frames)
  for (let frame = 0; frame < frames; frame += 1) {
    let left = 0
    let right = 0
    const from = frame * frameSamples * 2
    for (let at = 0; at < frameSamples; at += 1) {
      const l = samples[from + at * 2] / 32768
      const r = samples[from + at * 2 + 1] / 32768
      left += l * l
      right += r * r
    }
    mic[frame] = Math.sqrt(left / frameSamples)
    sys[frame] = Math.sqrt(right / frameSamples)
  }
  return { mic, sys }
}

/**
 * The levels as whole seconds of decibels, one decimal - what the level log keeps.
 *
 * Small on purpose: a 25-minute meeting is 1500 numbers a channel, and that is
 * enough to see a channel drop out, or the speakers win a stretch, minute by
 * minute.
 */
export function levelsPerSecond(levels: ChannelLevels): { mic: number[]; sys: number[] } {
  const per = Math.max(1, Math.round(1 / levels.frame))
  const out = { mic: [] as number[], sys: [] as number[] }
  for (let at = 0; at < levels.mic.length; at += per) {
    const square = (values: number[]): number => {
      const slice = values.slice(at, at + per)
      return Math.sqrt(slice.reduce((sum, value) => sum + value * value, 0) / slice.length)
    }
    out.mic.push(Math.round(decibels(square(levels.mic)) * 10) / 10)
    out.sys.push(Math.round(decibels(square(levels.sys)) * 10) / 10)
  }
  return out
}

interface Timed {
  start: string
  end: string
  startMs?: number
  endMs?: number
  speaker?: string
  voice?: number
}

function clockMs(clock: string): number {
  return clock.split(':').map(Number).reduce((total, part) => total * 60 + part, 0) * 1000
}

function percentile(values: number[], share: number): number {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))]
}

/** One voice, as the channels saw it - kept in the level log so a run can be read afterwards. */
export interface VoiceLead {
  voice: number
  /** Frames where this voice is speaking, inside its lines. */
  frames: number
  /** Microphone minus speakers, in dB, at LEAD_PERCENTILE of those frames. */
  lead: number
}

export interface CallVerdict {
  /** Voices the separation found in the lines. */
  voices: number
  /** The voices taken for the owner, as the separation numbered them. Empty when it fell back. */
  mine: number[]
  /** The voices taken for the far side. */
  theirs: number[]
  /** Whether the owner's side came out as one voice - the test for trusting a far-side count. */
  coherent: boolean
  /** How many people the far side is printed as: 1, or 2 to MAX_FAR when split. 0 when it fell back. */
  far: number
  /** Why nothing was relabelled, when nothing was. */
  why?: string
  leads: VoiceLead[]
}

/**
 * Label a two-channel call by voice, the channels deciding which side each
 * voice is on.
 *
 * `segments` come from `labelSegments`: whisper's lines with `voice` set where the
 * separation placed them. Returns them relabelled:
 *
 *  - a voice on the owner's side: `speaker: '0'`, no `voice` - printed as "Jag";
 *  - the far side as one person: `speaker: '1'`, no `voice` - its name, as before;
 *  - the far side split: `voice` 1..n for each person, in the order they first
 *    speak; a line on a far fragment too small to be a person is `?`;
 *  - a voice on neither side, and a line no voice was placed on: whisper's own
 *    label - except a far-side one becomes `?` when the far side is split.
 *
 * Or `segments: null` when it cannot tell, and the caller keeps whisper's labels.
 */
export function labelCall<S extends Timed>(
  segments: S[],
  levels: ChannelLevels
): { segments: S[] | null; far: number; verdict: CallVerdict } {
  const frameMs = levels.frame * 1000
  // Every frame of every voice's lines, as decibels with a floor: a speaker
  // channel with nothing playing is digital zero, and an unbounded -120 dB would
  // turn any sound on the microphone into a lead of a hundred decibels.
  const heardBy = new Map<number, { mic: number; sys: number }[]>()
  for (const segment of segments) {
    if (segment.voice === undefined) {
      continue
    }
    const from = Math.max(0, Math.floor((segment.startMs ?? clockMs(segment.start)) / frameMs))
    const to = Math.min(levels.mic.length, Math.ceil((segment.endMs ?? clockMs(segment.end)) / frameMs))
    const list = heardBy.get(segment.voice) ?? []
    for (let frame = from; frame < to; frame += 1) {
      list.push({
        mic: Math.max(FLOOR_DB, decibels(levels.mic[frame])),
        sys: Math.max(FLOOR_DB, decibels(levels.sys[frame]))
      })
    }
    heardBy.set(segment.voice, list)
  }

  /*
   * A voice's lead, from the frames where that voice is actually speaking.
   *
   * Not every frame inside its lines: the pauses between words are the room's
   * noise on the microphone against silence on the speakers, which reads as a
   * voice on the call being nearest the microphone. Only frames within 15 dB of
   * the voice's own loudest tenth count.
   */
  const table: VoiceLead[] = [...heardBy]
    .map(([voice, frames]) => {
      const loudness = frames.map((frame) => Math.max(frame.mic, frame.sys))
      const threshold = loudness.length === 0 ? Infinity : Math.max(SILENCE_DB, percentile(loudness, 0.9) - 15)
      const leads = frames.filter((_, at) => loudness[at] >= threshold).map((frame) => frame.mic - frame.sys)
      return {
        voice,
        frames: leads.length,
        lead: leads.length === 0 ? 0 : Math.round(percentile(leads, LEAD_PERCENTILE) * 10) / 10
      }
    })
    .sort((a, b) => b.lead - a.lead)

  const mineRows = table.filter((row) => row.frames > 0 && row.lead >= SIDE_DB)
  const theirRows = table.filter((row) => row.frames > 0 && row.lead <= -SIDE_DB)
  const total = (rows: VoiceLead[]): number => rows.reduce((sum, row) => sum + row.frames, 0)
  const mineFrames = total(mineRows)
  const theirFrames = total(theirRows)
  const coherent =
    mineRows.length > 0 && Math.max(...mineRows.map((row) => row.frames)) >= COHERENT_SHARE * mineFrames

  const give = (why: string): { segments: null; far: number; verdict: CallVerdict } => ({
    segments: null,
    far: 0,
    verdict: { voices: table.length, mine: [], theirs: [], coherent, far: 0, why, leads: table }
  })
  if (theirFrames < MIN_FRAMES) {
    return give('no voice was clearly louder on the speaker channel than on the microphone')
  }
  if (mineFrames < MIN_FRAMES) {
    return give('no voice was clearly nearer the microphone than the speakers')
  }

  // The far side's people, when the separation has shown it can count them.
  const people = theirRows.filter(
    (row) => row.frames >= PERSON_FRAMES && row.frames >= PERSON_SHARE * theirFrames
  )
  const split =
    coherent && people.length >= 2 && people.length <= MAX_FAR && total(people) >= COHERENT_SHARE * theirFrames
  const mine = new Set(mineRows.map((row) => row.voice))
  const theirs = new Set(theirRows.map((row) => row.voice))
  const persons = new Set(people.map((row) => row.voice))
  const numbers = new Map<number, number>()
  if (split) {
    for (const segment of segments) {
      if (segment.voice !== undefined && persons.has(segment.voice) && !numbers.has(segment.voice)) {
        numbers.set(segment.voice, numbers.size + 1)
      }
    }
  }
  const far = split ? numbers.size : 1

  const relabelled = segments.map((segment) => {
    const { voice, ...rest } = segment
    if (voice !== undefined && mine.has(voice)) {
      return { ...rest, speaker: '0' } as S
    }
    if (voice !== undefined && theirs.has(voice)) {
      if (!split) {
        return { ...rest, speaker: '1' } as S
      }
      const number = numbers.get(voice)
      return (number === undefined ? { ...rest, speaker: '?' } : { ...rest, speaker: '1', voice: number }) as S
    }
    // On neither side, or placed on no voice: whisper's label, which cannot name
    // one far-side person when there are several.
    return (split && rest.speaker === '1' ? { ...rest, speaker: '?' } : rest) as S
  })
  return {
    segments: relabelled,
    far,
    verdict: { voices: table.length, mine: [...mine], theirs: [...theirs], coherent, far, leads: table }
  }
}
