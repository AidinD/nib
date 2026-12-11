import { promises as fs } from 'fs'
import { join } from 'path'
import type { WebContents } from 'electron'
import { transcribe } from 'keel/whisper'
import { labelSegments } from 'keel/diarize'
import type { VoiceTurn } from 'keel/diarize'
import { labelCall } from '@shared/call-voices'
import type { ChannelLevels } from '@shared/call-voices'
import { diarizeFile, voicesStatus } from './diarize'
import { describeVerdict, logLabelling, mixFolder, readCallLevels, writeLevelledMix } from './call-levels'
import { cornerWorking } from './corner'

/*
 * A recording turned into words, and then told who said them - the main
 * process's half of a transcription, from whisper to the labelled lines.
 *
 * This exists so that the words are in the note the moment whisper has them.
 * Who spoke is the slow half - separating the voices runs on the CPU and takes
 * longer than the words - and from 0.24.22 to 0.25.3 the transcript waited for
 * it: the block said "the words are done · separating voices" for minutes while
 * the words sat here, finished, unread. Now they go to the page as soon as they
 * exist, labelled by what is known at once (the microphone side and the far
 * side of a call; nothing, for a recording with one microphone), and the
 * finished labels follow when the separation is done.
 *
 * Rejected: separating the voices instead of the words, or before them. The
 * words are what a person waits for, and a separation that fails or is stopped
 * must never cost them - every failure below is answered by keeping the labels
 * the words came with, and saying why.
 */

export type Transcribed = Awaited<ReturnType<typeof transcribe>>
export type Finished = Transcribed & {
  /** Voices told apart, and how many - or not, and why. */
  voices?: { count: number; why?: string; took: number }
  /** For a two-channel call whose voices were not used: why the lines are labelled by channel. */
  call?: { why: string }
}

/**
 * Seconds of separation per second of audio, for the estimate the page shows.
 * Measured in the app on 2026-12-11 on the owner's machine (six cores, five
 * threads), five runs of a 30-minute call: 299 to 475 s, 0.17 to 0.26 - the
 * spread is whatever else the machine was doing. Rounded up past the top of it,
 * because an estimate that runs out before the labels come reads as stuck. The
 * page used a tenth until now, which is how a 50-minute call said "about
 * 5 min". See DECISIONS 2026-12-11.
 */
export const SEPARATION_RATE = 0.3

/**
 * Whether the separation starts beside the words rather than after them - no.
 * Measured on 2026-12-11, side by side made the words late, which is the one
 * thing this file exists to prevent: a 30-minute call's words took 443 s
 * instead of 304, an hour's 1252 s instead of 418 - later even than words and
 * separation one after the other (993 s). whisper is on the GPU, but the five
 * separation threads take the cores that feed it. Kept as a switch because the
 * answer belongs to the machine: see DECISIONS 2026-12-11 before turning it on.
 */
export const SEPARATE_BESIDE_WORDS = false

/** What the separation came to, before the words are given to it. */
type Separation =
  /** Nothing to separate: one channel, so no call; or no voices asked for. */
  | { kind: 'none' }
  /** Not separated, for a reason - the words keep the labels they came with. */
  | { kind: 'kept'; why: string; levels?: ChannelLevels }
  | { kind: 'turns'; turns: VoiceTurn[]; levels?: ChannelLevels; took: number }

/**
 * A two-channel call: the channels measured, mixed into one levelled track, and
 * its voices separated - see shared/call-voices.ts for why a mix rather than
 * either channel. Never rejects.
 */
async function separateCall(path: string, seconds: number, roots: string[], stop: AbortSignal): Promise<Separation> {
  let levels: ChannelLevels | null
  try {
    levels = await readCallLevels(path)
  } catch (error) {
    return { kind: 'kept', why: `the recording could not be read for its levels: ${error instanceof Error ? error.message : String(error)}` }
  }
  if (levels === null) {
    return { kind: 'none' }
  }
  const ready = voicesStatus(roots)
  if (!ready.ready) {
    return { kind: 'kept', why: `the voice models are not ready: ${ready.why ?? 'no reason given'}`, levels }
  }
  // Its own folder, emptied first: anything in it is a mix a run that died
  // part-way left behind. See mixFolder.
  const folder = mixFolder(path)
  await fs.rm(folder, { recursive: true, force: true }).catch(() => undefined)
  const mix = join(folder, `mix-${Date.now()}.wav`)
  try {
    const started = Date.now()
    await writeLevelledMix(path, levels, mix)
    if (stop.aborted) {
      return { kind: 'kept', why: 'the separation was stopped', levels }
    }
    const found = await diarizeFile(mix, seconds, roots, stop)
    const took = Math.round((Date.now() - started) / 1000)
    return found.ok ? { kind: 'turns', turns: found.turns, levels, took } : { kind: 'kept', why: found.why, levels }
  } catch (error) {
    console.error('[nib] call labelling failed', error)
    return { kind: 'kept', why: `the voice labelling failed: ${error instanceof Error ? error.message : String(error)}`, levels }
  } finally {
    await fs.rm(mix, { force: true }).catch(() => undefined)
  }
}

/** A recording with one microphone - an import - separated as it is. Never rejects. */
async function separateOneMicrophone(path: string, seconds: number, roots: string[], stop: AbortSignal): Promise<Separation> {
  const started = Date.now()
  const found = await diarizeFile(path, seconds, roots, stop)
  const took = Math.round((Date.now() - started) / 1000)
  return found.ok ? { kind: 'turns', turns: found.turns, took } : { kind: 'kept', why: found.why }
}

/** The words of a two-channel call, given to the voices that said them. */
async function labelCallWords(path: string, result: Transcribed, separation: Separation): Promise<Finished> {
  if (separation.kind === 'none') {
    return result
  }
  if (separation.kind === 'kept') {
    console.log(`[nib] call kept channel labels: ${separation.why}`)
    if (separation.levels !== undefined) {
      await logLabelling(path, separation.levels, {
        voices: 0, mine: [], theirs: [], coherent: false, far: 0, why: separation.why, leads: []
      })
    }
    return { ...result, call: { why: separation.why } }
  }
  const levels = separation.levels as ChannelLevels
  const placed = labelSegments(result.segments, separation.turns)
  const call = labelCall(placed.segments, levels)
  console.log(`[nib] call in ${separation.took}s: ${describeVerdict(call.verdict)}`)
  await logLabelling(path, levels, call.verdict)
  if (call.segments === null) {
    return { ...result, call: { why: call.verdict.why ?? 'no reason given' } }
  }
  return {
    ...result,
    segments: call.segments,
    ...(call.far >= 2 ? { voices: { count: call.far, took: separation.took } } : {})
  }
}

/**
 * The words of a one-microphone recording, given to its voices. One voice is
 * reported as one voice rather than as "Speaker 1" on every line, which would
 * say something was told apart when nothing was.
 */
function labelOneMicrophoneWords(result: Transcribed, separation: Separation, seconds: number): Finished {
  if (separation.kind !== 'turns') {
    const why = separation.kind === 'kept' ? separation.why : 'the voices were not separated'
    console.log(`[nib] voices not separated: ${why}`)
    return { ...result, voices: { count: 0, why, took: 0 } }
  }
  const labelled = labelSegments(result.segments, separation.turns)
  const took = separation.took
  console.log(`[nib] ${labelled.voices} voice(s) in ${seconds}s of audio, separated in ${took}s`)
  if (labelled.voices < 2) {
    return {
      ...result,
      voices: { count: labelled.voices, why: labelled.voices === 0 ? 'no voice was found in it' : 'only one voice was heard', took }
    }
  }
  return { ...result, segments: labelled.segments, voices: { count: labelled.voices, took } }
}

/** Whether a promise has settled, asked without waiting for it. */
function settledFlag(promise: Promise<unknown>): () => boolean {
  let settled = false
  void promise.then(() => (settled = true), () => (settled = true))
  return () => settled
}

/**
 * Transcribe, and label by voice.
 *
 * `transcribe:words` carries the words to the page the moment they exist, with
 * an estimate of how long the labels will take; the promise resolves with the
 * finished, labelled result. When there is nothing to wait for - one channel,
 * no voices asked for, or a separation already done - no words are sent early
 * and the result is the only answer.
 */
export async function transcribeAndLabel(
  sender: WebContents,
  request: { path: string; language: 'sv' | 'en'; seconds: number; voices?: boolean },
  roots: string[]
): Promise<Finished> {
  const { path, language, seconds } = request
  const oneMicrophone = request.voices === true
  const stop = new AbortController()
  let separationStarted = 0
  const separate = (): Promise<Separation> => {
    separationStarted = Date.now()
    return oneMicrophone
      ? separateOneMicrophone(path, seconds, roots, stop.signal)
      : separateCall(path, seconds, roots, stop.signal)
  }
  let separation = SEPARATE_BESIDE_WORDS ? separate() : null

  let result: Transcribed
  try {
    result = await transcribe({
      file: path,
      language,
      seconds,
      roots,
      onProgress: (fraction) => {
        if (!sender.isDestroyed()) {
          sender.send('transcribe:progress', fraction)
        }
        cornerWorking(path, `Transcribing… ${Math.round(fraction * 100)}%`)
      }
    })
  } catch (error) {
    // No words, so nothing to label: the separation is stopped, not left to run.
    stop.abort()
    throw error
  }

  // A call is recognised by whisper having labelled its sides. Without them
  // there is nothing to put on a side, and the separation is not waited for.
  if (!oneMicrophone && !result.segments.some((segment) => segment.speaker !== undefined)) {
    stop.abort()
    return result
  }

  separation ??= separate()
  const done = settledFlag(separation)
  // Let a separation that has already finished say so before deciding.
  await new Promise((resolve) => setImmediate(resolve))
  if (!done()) {
    const left = Math.max(0, Math.round(SEPARATION_RATE * seconds - (Date.now() - separationStarted) / 1000))
    if (!sender.isDestroyed()) {
      sender.send('transcribe:words', { path, segments: result.segments, left })
    }
    cornerWorking(path, `Words ready · separating speakers…`)
  }

  const found = await separation
  return oneMicrophone ? labelOneMicrophoneWords(result, found, seconds) : await labelCallWords(path, result, found)
}
