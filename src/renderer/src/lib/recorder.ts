/*
 * Capturing a meeting: both sides of it.
 *
 * The microphone is your half. The other half comes out of the speakers, so it is
 * taken from the machine's own output - see `allowLoopbackAudio` in the main
 * process. Recording only the microphone gets one side of a conversation, which
 * is worse than useless for a transcript: it reads as a monologue with pauses.
 *
 * The two are kept APART, as the two channels of one 16 kHz stereo stream: your
 * microphone on the left, the machine's output on the right. That is what lets
 * the transcript say who spoke, and it is bookkeeping rather than voice
 * recognition - whisper compares the two channels and reports which was louder,
 * so the answer is as good as the separation was. See keel's whisper module.
 *
 * They used to be summed. The reasons not to have both gone: the audio is kept
 * now rather than deleted with the transcript, so there is something to label,
 * and the cost turned out to be eighteen percent of the transcription rather
 * than double it. What it does cost is the file - 3.8 MB a minute against 1.9.
 *
 * ## Echo cancellation stays off, even on speakers
 *
 * On speakers the microphone also hears the far side, so the left channel is not
 * purely you. It survives anyway: the right channel has the call at full level
 * straight off the machine and the left has it through a room, so the right one
 * still wins those segments - and while you talk there is usually nothing coming
 * out of the speakers at all. Where they genuinely overlap whisper answers
 * `speaker ?`, which is the honest answer rather than a wrong name.
 *
 * Turning `echoCancellation` on would clean the left channel up and is the lever
 * to reach for if the labels do smear. It is off because it also processes the
 * one recording of a conversation that cannot be made again, and a transcript is
 * worth more than a label on it.
 *
 * ## The devices are not opened here
 *
 * Since 0.25 the microphone and the computer's sound are opened once, by
 * capture.ts, and shared with the level check and the listening buffer
 * (replay.ts). A recording is a sink on that capture. Started while the buffer
 * listens, it takes the audio from the very next chunk, and can begin with the
 * buffer's last minutes - see `startRecording`.
 *
 * `ScriptProcessorNode` is deprecated and used anyway. Its replacement needs a
 * separate module loaded by URL, which fights the bundler for no gain here, and
 * the samples have to reach the main process every few hundred milliseconds
 * regardless. The same trade the editor makes with `execCommand`, for the same
 * reason: the deprecated thing works and the replacement costs more than it
 * returns.
 */

import { chunkStats, MicWatch } from './mic-health'
import type { MicProblem } from './mic-health'
import { acquire, addSink, CHANNELS, deviceNames, levels, release, removeSink, SAMPLE_RATE } from './capture'
import type { Levels } from './capture'
import { decodeStore, holdForRecording, listeningState, resumeAfterRecording } from './replay'
import { interleave, RATE } from './replay-store'

export type { Levels } from './capture'

export interface Recorder {
  /** Where the file is being written, for deleting it after transcription. */
  path: string
  levels: () => Levels
  /**
   * Seconds into the file so far, from the samples themselves rather than a
   * clock - the buffer's minutes it began with included.
   */
  seconds: () => number
  /**
   * The device the left channel comes from, as the system names it.
   *
   * The Windows default, always - no device is asked for - which is exactly why
   * it is named in the warning: a meeting app can be using another one.
   */
  microphone: string
  /** What is wrong with the microphone channel right now, or null. See mic-health.ts. */
  micProblem: () => MicProblem | null
  /** A bookmark at this moment of the recording - Ctrl+Alt+B. */
  bookmark: () => void
  /** Every bookmark so far, in seconds into the file. */
  bookmarks: () => number[]
  /** Seconds the recording began with from the listening buffer. Zero without one. */
  lead: () => number
  stop: () => Promise<{ path: string; seconds: number; bytes: number } | null>
}

/**
 * Watch the levels without recording, so the wrong device can be noticed.
 *
 * The five seconds before a meeting are the only chance to notice that the wrong
 * device is selected. Afterwards it is forty-five minutes of silence, and there
 * is no way to get the conversation back.
 *
 * A share of the one capture (capture.ts): when the buffer is already
 * listening, this opens nothing, and a recording started from here keeps the
 * very same sources rather than closing and opening them again.
 */
export async function openSelfTest(): Promise<{
  levels: () => Levels
  close: () => Promise<void>
  microphone: string
  system: string
}> {
  await acquire('meter')
  const names = deviceNames()
  return {
    microphone: names.microphone,
    system: names.system,
    levels,
    close: () => release('meter')
  }
}

/**
 * Start capturing into the note's own file.
 *
 * `leadSeconds` reaches back into the listening buffer: the recording begins
 * with that much of what the buffer holds, so a press made late loses nothing.
 * Ignored when nothing is listening.
 */
export async function startRecording(noteId: string, leadSeconds = 0): Promise<Recorder> {
  await acquire('record')
  // Whether there is a lead to write: the buffer is listening, and taking audio.
  const reaching = leadSeconds > 0 && listeningState().on && !listeningState().held
  let path: string
  try {
    path = await window.nib.startRecording(noteId, CHANNELS, reaching)
  } catch (error) {
    // Refused - already recording, or the folder could not be written. The
    // devices were opened for nothing; left open, the microphone stays in use
    // (and says so in the tray) until the window goes.
    await release('record')
    throw error
  }

  let samples = 0
  let leadFrames = 0
  const marks: number[] = []
  // Judged from the very samples being written, so the warning is about what is
  // in the file rather than about a meter that could disagree with it.
  const watch = new MicWatch()

  /*
   * The seam. In this one tick the buffer stops taking audio and the recording
   * starts to: the chunk after this is the recording's and not the buffer's,
   * and the chunk before it was the buffer's and is in the lead if one was
   * asked for. Nothing between them, nothing in both.
   *
   * The live audio goes to disk at once, as it always has. The lead is decoded
   * beside it into a file of its own, and the main process joins the two when
   * the recording stops (recordings.ts) - so nothing live waits in memory for
   * the lead, and a crash part-way costs the lead and not the meeting.
   */
  const tail = holdForRecording(reaching ? leadSeconds : 0)
  const sink = (left: Float32Array, right: Float32Array): void => {
    watch.push(chunkStats(left, right))
    const frames = interleave(left, right)
    // Frames, not samples - so `seconds` stays a length in time whatever the
    // channel count is.
    samples += left.length
    window.nib.sendChunk(new Uint8Array(frames.buffer))
  }
  addSink(sink)

  const leading: Promise<void> =
    tail === null || !reaching
      ? Promise.resolve()
      : (async () => {
          let sent = 0
          try {
            const lead = await tail
            // Counted ahead of the decoding, so a screenshot pasted meanwhile
            // already gets its second in the finished file.
            leadFrames = Math.max(0, lead.cursor - lead.start())
            for (const at of lead.bookmarkSeconds()) {
              marks.push(at)
            }
            if (leadFrames > 0) {
              await decodeStore(lead, (frames) => {
                sent += frames.length / CHANNELS
                window.nib.sendLead(new Uint8Array(frames.buffer, frames.byteOffset, frames.byteLength))
              })
            }
            leadFrames = sent
          } catch (error) {
            // The live recording matters more than its lead: it goes on with
            // as much of the lead as was written.
            console.error('[nib] the buffer could not be written into the recording', error)
            leadFrames = sent
          }
        })()

  const seconds = (): number => Math.round((leadFrames + samples) / SAMPLE_RATE)

  return {
    path,
    levels,
    seconds,
    microphone: deviceNames().microphone,
    micProblem: () => watch.problem(),
    bookmark: () => {
      const at = seconds()
      if (marks.length === 0 || at - marks[marks.length - 1] >= 1) {
        marks.push(at)
      }
    },
    bookmarks: () => [...marks],
    lead: () => Math.round(leadFrames / RATE),
    stop: async () => {
      removeSink(sink)
      // The buffer takes audio again from the next chunk - once its own last
      // minutes have been taken out of it, which is a matter of milliseconds.
      await tail?.catch(() => undefined)
      resumeAfterRecording()
      // The lead has to be in the file before the file is closed.
      await leading
      const done = await window.nib.stopRecording()
      await release('record')
      return done
    }
  }
}
