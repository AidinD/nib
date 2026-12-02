import { promises as fs } from 'fs'
import { basename, dirname, join } from 'path'
import {
  FRAME_SECONDS,
  levelsPerSecond,
  measureFrames,
  type CallVerdict,
  type ChannelLevels
} from '../shared/call-voices.ts'

/*
 * The two channels of a call recording, measured - for the labeller, and for a
 * log that outlives the audio.
 *
 * ## The level log
 *
 * Every two-channel recording gets one small JSON file the moment it stops:
 * the microphone's and the speakers' level, one number a second each, in
 * `<userData>/recording-levels/<recording name>.json`. When the recording is
 * transcribed, what the labeller decided is added to the same file - the voices
 * it found, how much nearer the microphone each was, which one it took for the
 * owner, or why it took none.
 *
 * It exists because the meeting that started this work could not be measured:
 * its audio had been thrown away by the time anyone asked why the owner's voice
 * had gone missing from the last thirteen minutes. The audio is the owner's to
 * discard; this file is tens of kilobytes for a long meeting, says nothing anyone said, and stays
 * when the audio goes. It is on this machine only - userData, not the synced
 * notebook - and nothing reads it but a person, or a session asked to look.
 */

const SAMPLE_RATE = 16000

/** Where a recording's level log lives: beside the recordings folder, not in it. */
export function levelLogPath(recording: string): string {
  return join(dirname(dirname(recording)), 'recording-levels', `${basename(recording, '.wav')}.json`)
}

/** Where a WAV's samples are: its channel count and the byte range of its data chunk. */
interface PcmLayout {
  channels: number
  start: number
  bytes: number
}

/**
 * Find the data chunk, rather than assume it at byte 44: a file written elsewhere
 * may carry a LIST chunk in front of it. A recording cut short by a crash says 0
 * for its size, and then what is on disk is the answer.
 */
async function layout(path: string): Promise<PcmLayout> {
  const handle = await fs.open(path, 'r')
  try {
    const { size: fileSize } = await handle.stat()
    const head = Buffer.alloc(Math.min(fileSize, 64 * 1024))
    await handle.read(head, 0, head.length, 0)
    const channels = head.readUInt16LE(22)
    let at = 12
    while (at + 8 <= head.length) {
      const id = head.toString('ascii', at, at + 4)
      const size = head.readUInt32LE(at + 4)
      if (id === 'data') {
        const start = at + 8
        const end = size === 0 ? fileSize : Math.min(fileSize, start + size)
        return { channels, start, bytes: Math.max(0, end - start) }
      }
      at += 8 + size + (size % 2)
    }
    return { channels, start: 44, bytes: 0 }
  } finally {
    await handle.close()
  }
}

/** One stereo frame is this many bytes: 100 ms of two 16-bit channels. */
const FRAME_SAMPLES = Math.round(SAMPLE_RATE * FRAME_SECONDS)
const FRAME_BYTES = FRAME_SAMPLES * 2 * 2

/**
 * Read a stereo recording a slice at a time, handing each slice over as samples.
 *
 * In slices, never whole: a 90-minute call is 350 MB and a recording somebody
 * forgot to stop is several gigabytes, and this runs in the process that owns the
 * windows. Each slice is a whole number of frames, and the await between slices
 * lets everything else in the process - a note being saved, a window being moved -
 * have its turn.
 */
async function eachSlice(
  path: string,
  pcm: PcmLayout,
  visit: (samples: Int16Array) => void | Promise<void>
): Promise<void> {
  const handle = await fs.open(path, 'r')
  try {
    const slice = Buffer.alloc(FRAME_BYTES * 256)
    const view = new Int16Array(slice.buffer, slice.byteOffset, slice.length / 2)
    for (let offset = 0; offset + FRAME_BYTES <= pcm.bytes; offset += slice.length) {
      const wanted = Math.min(slice.length, pcm.bytes - offset)
      const { bytesRead } = await handle.read(slice, 0, wanted, pcm.start + offset)
      const whole = bytesRead - (bytesRead % FRAME_BYTES)
      if (whole === 0) {
        return
      }
      await visit(view.subarray(0, whole / 2))
    }
  } finally {
    await handle.close()
  }
}

/** The per-frame levels of a two-channel recording, or null when it is not one. */
export async function readCallLevels(path: string): Promise<ChannelLevels | null> {
  const pcm = await layout(path)
  if (pcm.channels !== 2) {
    return null
  }
  const mic: number[] = []
  const sys: number[] = []
  await eachSlice(path, pcm, (samples) => {
    const measured = measureFrames(samples, FRAME_SAMPLES)
    mic.push(...measured.mic)
    sys.push(...measured.sys)
  })
  return { frame: FRAME_SECONDS, mic, sys }
}

/**
 * Where the mixes are written while the voices are separated: a folder of its
 * own under userData, emptied before every run.
 *
 * Not the system temp folder. A mix is both sides of a call, and a run that
 * dies part-way - the app quit, a crash, an update restarting it mid-separation
 * - would leave it in a place nothing ever clears. Here the next run clears it.
 */
export function mixFolder(recording: string): string {
  return join(dirname(dirname(recording)), 'call-mix')
}

/**
 * One mono file of both channels, each brought to a steady level first, for the
 * voice separation.
 *
 * Mixed rather than separated per channel, because a voice can turn up on either
 * side - the owner's own words came back on the speaker channel for part of the
 * meeting that started this - and the separation has to see one person as one
 * person wherever they were heard. Levelled over ten-second windows, capped at
 * +24 dB, so a microphone that drops for a stretch is still loud enough in the
 * mix to be found; the cap keeps a silent channel's hiss from being raised into
 * a voice. The window's level is worked out from the frame levels already
 * measured, so the file is read once more, a slice at a time, and never held.
 *
 * `into` is the path to write; the caller owns it from before the first byte, so
 * a write that fails half-way still leaves the caller something to delete.
 */
export async function writeLevelledMix(recording: string, levels: ChannelLevels, into: string): Promise<void> {
  const pcm = await layout(recording)
  const perWindow = Math.round(10 / levels.frame)
  const target = 0.1
  const cap = 10 ** (24 / 20)
  const gains = (values: number[]): Float32Array => {
    const out = new Float32Array(Math.ceil(values.length / perWindow))
    for (let w = 0; w < out.length; w += 1) {
      const slice = values.slice(w * perWindow, (w + 1) * perWindow)
      const rms = Math.sqrt(slice.reduce((sum, value) => sum + value * value, 0) / Math.max(1, slice.length))
      out[w] = rms < 1e-4 ? 1 : Math.min(cap, target / rms)
    }
    return out
  }
  const left = gains(levels.mic)
  const right = gains(levels.sys)
  const frames = Math.floor(pcm.bytes / 4)

  await fs.mkdir(dirname(into), { recursive: true })
  const handle = await fs.open(into, 'w')
  try {
    const header = Buffer.alloc(44)
    header.write('RIFF', 0, 'ascii')
    header.writeUInt32LE(36 + frames * 2, 4)
    header.write('WAVEfmt ', 8, 'ascii')
    header.writeUInt32LE(16, 16)
    header.writeUInt16LE(1, 20)
    header.writeUInt16LE(1, 22)
    header.writeUInt32LE(SAMPLE_RATE, 24)
    header.writeUInt32LE(SAMPLE_RATE * 2, 28)
    header.writeUInt16LE(2, 32)
    header.writeUInt16LE(16, 34)
    header.write('data', 36, 'ascii')
    header.writeUInt32LE(frames * 2, 40)
    await handle.write(header, 0, 44, 0)

    let sample = 0
    let position = 44
    const out = Buffer.alloc(FRAME_BYTES * 256)
    await eachSlice(recording, pcm, async (samples) => {
      const mixed = new Int16Array(out.buffer, out.byteOffset, samples.length / 2)
      for (let at = 0; at < mixed.length; at += 1, sample += 1) {
        const w = Math.min(left.length - 1, Math.floor(sample / (perWindow * FRAME_SAMPLES)))
        const value = ((samples[at * 2] / 32768) * left[w] + (samples[at * 2 + 1] / 32768) * right[w]) / 2
        mixed[at] = Math.max(-32768, Math.min(32767, Math.round(value * 32767)))
      }
      await handle.write(out, 0, mixed.length * 2, position)
      position += mixed.length * 2
    })
  } finally {
    await handle.close()
  }
}

interface LevelLog {
  recording: string
  written: string
  seconds: number
  /** One number a second, dBFS. */
  mic: number[]
  sys: number[]
  /** The share of seconds where the microphone was the louder side, among seconds with sound. */
  micLouder: number
  labelling?: CallVerdict & { at: string }
}

function summarise(recording: string, levels: ChannelLevels): LevelLog {
  const per = levelsPerSecond(levels)
  let sounding = 0
  let micLouder = 0
  for (let at = 0; at < per.mic.length; at += 1) {
    if (Math.max(per.mic[at], per.sys[at]) < -50) {
      continue
    }
    sounding += 1
    if (per.mic[at] > per.sys[at]) {
      micLouder += 1
    }
  }
  return {
    recording: basename(recording),
    written: new Date().toISOString(),
    seconds: per.mic.length,
    mic: per.mic,
    sys: per.sys,
    micLouder: sounding === 0 ? 0 : Math.round((micLouder / sounding) * 100) / 100
  }
}

/**
 * Write a recording's level log. Never throws - a log that cannot be written is
 * not a reason for a recording or a transcript to fail.
 */
export async function writeLevelLog(recording: string, levels?: ChannelLevels): Promise<void> {
  try {
    const measured = levels ?? (await readCallLevels(recording))
    if (measured === null) {
      return
    }
    const path = levelLogPath(recording)
    await fs.mkdir(dirname(path), { recursive: true })
    await fs.writeFile(path, JSON.stringify(summarise(recording, measured)))
  } catch (error) {
    console.error('[nib] level log not written', error)
  }
}

/**
 * Write the level log again, with what the labeller decided.
 *
 * The levels are rewritten from the audio as it is now, not kept from Stop: a
 * recording trimmed to where the call ended in between would otherwise carry
 * levels for audio that is gone beside a verdict about audio that is not.
 */
export async function logLabelling(recording: string, levels: ChannelLevels, verdict: CallVerdict): Promise<void> {
  try {
    const path = levelLogPath(recording)
    const log: LevelLog = summarise(recording, levels)
    log.labelling = { ...verdict, at: new Date().toISOString() }
    await fs.mkdir(dirname(path), { recursive: true })
    await fs.writeFile(path, JSON.stringify(log))
  } catch (error) {
    console.error('[nib] labelling not logged', error)
  }
}

/** For the console line a run leaves: each voice's lead, readable. */
export function describeVerdict(verdict: CallVerdict): string {
  const leads = verdict.leads.map((row) => `v${row.voice} ${row.lead}dB/${row.frames}`).join(', ')
  return verdict.mine.length === 0
    ? `kept channel labels: ${verdict.why} [${leads}]`
    : `owner is ${verdict.mine.length} voice(s)${verdict.coherent ? ', one of them most of it' : ', split up'}, ` +
        `far side ${verdict.theirs.length} voice(s) printed as ${verdict.far} [${leads}]`
}

