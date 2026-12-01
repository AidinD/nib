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
 * So the channels no longer say who spoke; voices do. The two channels are mixed
 * and the voices separated (the same models a one-microphone recording uses), and
 * the channels are asked one question instead, over the whole meeting: which of
 * those voices is the one nearest the microphone. A stretch where the channel
 * test goes wrong cannot move a whole voice, because the answer is read off the
 * best fifth of everything that voice said - and the voice, not the channel,
 * decides each line. The best fifth rather than the middle, because the stretch
 * that went wrong on that meeting was more than half of it: a voice in the room
 * still has its moments of being clearly nearest the microphone, and a voice on
 * the call never has one, since it reaches the microphone only through the room.
 *
 * The owner's voice is printed as the microphone side ("Jag"), as before. The
 * others are the far side: one of them prints as the far side's name, as before;
 * two or more print as Speaker 1, Speaker 2 and are named the way a one-microphone
 * recording's are.
 *
 * When it cannot tell - fewer than two voices, no voice clearly nearer the
 * microphone than the rest, or nobody on the speaker channel at all - nothing is
 * relabelled and whisper's channel labels
 * stand. That is the old behaviour, kept as the fallback rather than replaced by a
 * guess. See DECISIONS 2026-12-01.
 *
 * Pure, so `npm test` reaches it without an app or an engine.
 */

/** How long one level frame is. Fine enough to follow a reply, coarse enough to be cheap. */
export const FRAME_SECONDS = 0.1

/** Below this a frame is silence on both channels and says nothing about either. */
export const SILENCE_DB = -50

/** Where decibels stop: below this a channel is treated as silent, not as minus infinity. */
export const FLOOR_DB = -70

/** The least a voice must have said - two seconds of sound - to take part. */
export const MIN_FRAMES = 20

/** Which share of a voice's frames its lead is read at: the 80th percentile. */
export const LEAD_PERCENTILE = 0.8

/**
 * How much nearer the microphone the owner's voice must be than the nearest of
 * the others, at that percentile, before it is trusted.
 *
 * A voice in the room reaches a desk microphone first and directly, and reaches
 * the speaker channel not at all; a voice on the call reaches the speaker channel
 * directly and the microphone only through the room. On a working setup the gap
 * is twenty decibels or more. Six is a margin that a voice merely sitting on the
 * louder side of a bad stretch does not clear.
 */
export const MIC_MARGIN_DB = 6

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
  /** Frames with sound in them, inside this voice's lines. */
  frames: number
  /** Microphone minus speakers, in dB, at LEAD_PERCENTILE of those frames. */
  lead: number
}

export interface CallVerdict {
  /** Voices the separation found in the lines. */
  voices: number
  /** The voice taken for the owner, as the separation numbered it, or null. */
  mine: number | null
  /** Voices on the far side, after the owner's is taken out. */
  far: number
  /** Why nothing was relabelled, when nothing was. */
  why?: string
  leads: VoiceLead[]
}

/**
 * Label a two-channel call by voice, with the channels deciding which voice is
 * the owner's.
 *
 * `segments` come from `labelSegments`: whisper's lines with `voice` set where the
 * separation placed them. Returns them relabelled:
 *
 *  - the owner's voice: `speaker: '0'`, no `voice` - printed as the microphone side;
 *  - one far voice: `speaker: '1'`, no `voice` - printed as the far side's name;
 *  - two or more far voices: `voice` 1..n in the order they first speak;
 *  - a line no voice was placed on: as whisper labelled it, except that a far-side
 *    label becomes `?` when the far side is more than one person.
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
        lead: leads.length === 0 ? FLOOR_DB : Math.round(percentile(leads, LEAD_PERCENTILE) * 10) / 10
      }
    })
    .sort((a, b) => b.lead - a.lead)
  // A voice with a couple of seconds or less - a laugh, a cough - neither wins
  // nor stands in the way of the one that does.
  const heard = table.filter((row) => row.frames >= MIN_FRAMES)

  const give = (why: string): { segments: null; far: number; verdict: CallVerdict } => ({
    segments: null,
    far: 0,
    verdict: { voices: table.length, mine: null, far: 0, why, leads: table }
  })
  if (heard.length < 2) {
    return give(heard.length === 0 ? 'no voice was heard' : 'only one voice was heard')
  }
  const [nearest, next] = heard
  /*
   * A call has its far side on the speaker channel. When even the second-nearest
   * voice is louder on the microphone, nobody is: a meeting in the room, recorded
   * with nothing playing - and then "nearest the microphone" only means
   * "loudest", which would hand the owner's name to whoever sat closer.
   */
  if (next.lead >= 0) {
    return give(`the other voices are not on the speaker channel, so this is not a call (${next.lead} dB)`)
  }
  if (nearest.lead - next.lead < MIC_MARGIN_DB) {
    return give(`no voice was clearly nearest the microphone (${nearest.lead} against ${next.lead} dB)`)
  }

  const mine = nearest.voice
  const numbers = new Map<number, number>()
  for (const segment of segments) {
    if (segment.voice !== undefined && segment.voice !== mine && !numbers.has(segment.voice)) {
      numbers.set(segment.voice, numbers.size + 1)
    }
  }
  const far = numbers.size
  const relabelled = segments.map((segment) => {
    if (segment.voice === undefined) {
      // A far-side line no voice was placed on cannot carry the far side's one
      // name when the far side is several people; it is a question mark.
      return far >= 2 && segment.speaker === '1' ? ({ ...segment, speaker: '?' } as S) : segment
    }
    const { voice, ...rest } = segment
    if (voice === mine) {
      return { ...rest, speaker: '0' } as S
    }
    return far >= 2 ? ({ ...rest, speaker: '1', voice: numbers.get(voice) } as S) : ({ ...rest, speaker: '1' } as S)
  })
  return { segments: relabelled, far, verdict: { voices: table.length, mine, far, leads: table } }
}
