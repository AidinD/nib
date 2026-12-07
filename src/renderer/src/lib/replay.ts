/*
 * Listening: the capture, kept in memory for the last N minutes, so something
 * said in a call can be saved after the fact without a recording having been
 * started. See DECISIONS 2026-12-07.
 *
 * It is not a second recorder. It is a sink on the same capture a recording
 * uses (capture.ts): the same devices, opened once, the same samples. While it
 * runs, the samples are encoded and the oldest forgotten; when a recording
 * starts, the buffer stops taking audio at that chunk and the recording takes
 * it from the next - optionally beginning with the buffer's last minutes, so a
 * late press loses nothing. When the recording stops, the buffer takes audio
 * again. No sample is in both, which is what "never two recordings, never
 * transcribed twice" comes down to.
 *
 * Saving turns everything held into one ordinary recording file and starts the
 * buffer again from empty: what was saved is a recording now, and keeping it in
 * the buffer as well is how it would end up transcribed twice.
 *
 * Nothing is transcribed while it listens - only on save. A machine doing
 * speech recognition all day to catch the one sentence that matters is the
 * wrong trade.
 *
 * The encoding is WebCodecs' Opus, two mono streams at 24 kbit/s; the numbers
 * are in replay-store.ts. Encoding costs about 2.6% of one core.
 */

import { acquire, addSink, holds, onSourceEnded, release, removeSink } from './capture'
import { Decimator, interleave, RATE, ReplayStore } from './replay-store'

const BITRATE = 24000
/** 60 ms packets: a third as many as the default 20, and a cut on one is still fine-grained. */
const FRAME_US = 60000

export const DEFAULT_MINUTES = 60
export const MIN_MINUTES = 5
export const MAX_MINUTES = 180

/** Two mono encoders writing into one store. */
class Encoders {
  private readonly encoders: AudioEncoder[]
  private failed: string | null = null

  constructor(store: ReplayStore) {
    this.encoders = [0, 1].map((channel) => {
      const encoder = new AudioEncoder({
        output: (chunk) => {
          const data = new Uint8Array(chunk.byteLength)
          chunk.copyTo(data)
          store.channels[channel].append({ at: Math.round((chunk.timestamp * RATE) / 1e6), data })
        },
        error: (error) => {
          this.failed = error.message
        }
      })
      encoder.configure({
        codec: 'opus',
        sampleRate: RATE,
        numberOfChannels: 1,
        bitrate: BITRATE,
        opus: { frameDuration: FRAME_US }
      })
      return encoder
    })
  }

  problem(): string | null {
    return this.failed
  }

  encode(left: Float32Array, right: Float32Array, at: number): void {
    const timestamp = Math.round((at * 1e6) / RATE)
    ;[left, right].forEach((samples, channel) => {
      const encoder = this.encoders[channel]
      if (encoder.state !== 'configured') {
        return
      }
      // AudioData copies the samples, which matters: the capture reuses its buffer.
      const data = new AudioData({
        format: 'f32',
        sampleRate: RATE,
        numberOfFrames: samples.length,
        numberOfChannels: 1,
        timestamp,
        // The capture hands out plain ArrayBuffer-backed arrays; the type says
        // "might be shared", which AudioData's own signature will not take.
        data: samples as Float32Array<ArrayBuffer>
      })
      encoder.encode(data)
      data.close()
    })
  }

  /** Everything handed in so far comes out as packets, then the encoders are done with. */
  async finish(): Promise<void> {
    await Promise.all(
      this.encoders.map(async (encoder) => {
        if (encoder.state === 'configured') {
          await encoder.flush().catch(() => undefined)
        }
        if (encoder.state !== 'closed') {
          encoder.close()
        }
      })
    )
  }
}

interface Listening {
  store: ReplayStore
  encoders: Encoders | null
  minutes: number
  /** A recording holds the capture; the buffer takes nothing until it lets go. */
  held: boolean
  since: number
  /** A recording's hold still taking its lead out of the store - a save waits for it. */
  pending: Promise<unknown> | null
  /** The next chunk taken in sets the wall clock on the timeline - see ReplayStore.anchors. */
  anchorDue: boolean
  /** A source that stopped on its own - a device unplugged. Said on the strip. */
  ended: string | null
  stopWatching: () => void
}

let listening: Listening | null = null
const listeners = new Set<() => void>()

function changed(): void {
  for (const listener of listeners) {
    listener()
  }
}

export function onListeningChange(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

const sink = (left: Float32Array, right: Float32Array): void => {
  const live = listening
  if (live === null || live.held || live.encoders === null) {
    return
  }
  if (live.anchorDue) {
    // The chunk's first sample was heard about one chunk ago.
    live.store.anchor(Date.now() - (left.length * 1000) / RATE)
    live.anchorDue = false
  }
  live.encoders.encode(left, right, live.store.cursor)
  live.store.cursor += left.length
  live.store.keepLast(live.minutes * 60 * RATE)
}

export interface ListeningState {
  on: boolean
  /** Seconds of audio held. */
  seconds: number
  bookmarks: number
  /** A recording is running, so the buffer is not taking audio. */
  held: boolean
  minutes: number
  bytes: number
  problem: string | null
}

export function listeningState(): ListeningState {
  if (listening === null) {
    return { on: false, seconds: 0, bookmarks: 0, held: false, minutes: 0, bytes: 0, problem: null }
  }
  return {
    on: true,
    seconds: Math.round(listening.store.seconds()),
    bookmarks: listening.store.bookmarks.length,
    held: listening.held,
    minutes: listening.minutes,
    bytes: listening.store.bytes(),
    problem: listening.ended ?? listening.encoders?.problem() ?? null
  }
}

/** When the oldest audio held was heard, in ms - now when nothing is held. */
export function listenedSince(): number {
  if (listening === null) {
    return Date.now()
  }
  return listening.store.wallAt(listening.store.start()) ?? Date.now()
}

export function clampMinutes(minutes: number): number {
  if (!Number.isFinite(minutes)) {
    return DEFAULT_MINUTES
  }
  return Math.max(MIN_MINUTES, Math.min(MAX_MINUTES, Math.round(minutes)))
}

export async function startListening(minutes: number): Promise<void> {
  if (listening !== null) {
    return
  }
  if (typeof AudioEncoder === 'undefined') {
    throw new Error('this window cannot encode audio (WebCodecs is missing)')
  }
  await acquire('listen')
  const store = new ReplayStore()
  // Turned on during a recording, it starts held: the recording has the audio,
  // and takes it until it stops (recorder.ts resumes the buffer then).
  const recording = holds('record')
  const live: Listening = {
    store,
    encoders: recording ? null : new Encoders(store),
    minutes: clampMinutes(minutes),
    held: recording,
    since: Date.now(),
    anchorDue: true,
    pending: null,
    ended: null,
    stopWatching: () => undefined
  }
  live.stopWatching = onSourceEnded((why) => {
    live.ended = why
    changed()
  })
  listening = live
  addSink(sink)
  changed()
}

/** Stop, and forget everything held. */
export async function stopListening(): Promise<void> {
  const live = listening
  if (live === null) {
    return
  }
  listening = null
  live.stopWatching()
  removeSink(sink)
  await live.encoders?.finish()
  await release('listen')
  changed()
}

/**
 * A new length while listening. Longer applies at once; shorter only from the
 * next Listen - a settings slider dragged from 60 down past 5 on its way to 30
 * must not forget fifty-five minutes on the way.
 */
export function setListeningMinutes(minutes: number): void {
  const wanted = clampMinutes(minutes)
  if (listening !== null && wanted > listening.minutes) {
    listening.minutes = wanted
    changed()
  }
}

/** A bookmark at this moment of the buffer. False when nothing is listening, or a recording holds it. */
export function bookmarkListening(): boolean {
  if (listening === null || listening.held) {
    return false
  }
  listening.store.bookmark()
  changed()
  return true
}

/**
 * Everything held, as a store of its own, and the buffer started again from
 * empty. The encoders are swapped in the same tick, so the next chunk goes into
 * the new store and nothing falls between the two.
 */
export async function takeListening(): Promise<ReplayStore | null> {
  const live = listening
  if (live === null) {
    return null
  }
  // A recording that started a moment ago is still taking its lead out of this
  // store; the save takes what it leaves, not the same packets twice.
  await live.pending
  const taken = live.store
  const finishing = live.encoders
  live.store = new ReplayStore()
  live.anchorDue = true
  live.encoders = live.held ? null : new Encoders(live.store)
  await finishing?.finish()
  changed()
  return taken
}

/**
 * A recording takes the capture. The buffer stops taking audio NOW - this tick,
 * so the chunk the recording starts with is the first the buffer does not get -
 * and the answer, once the encoders have caught up, is the buffer's last
 * `leadSeconds`, taken out of it for the recording to begin with.
 *
 * Null when nothing is listening; an empty store when the lead is zero.
 */
export function holdForRecording(leadSeconds: number): Promise<ReplayStore> | null {
  const live = listening
  if (live === null || live.held) {
    return null
  }
  live.held = true
  const finishing = live.encoders
  live.encoders = null
  const store = live.store
  changed()
  const taking = (async () => {
    await finishing?.finish()
    const tail = store.takeLast(Math.max(0, leadSeconds) * RATE)
    changed()
    return tail
  })()
  live.pending = taking.catch(() => undefined).finally(() => {
    if (live.pending === settled) {
      live.pending = null
    }
  })
  const settled = live.pending
  return taking
}

/** The recording is done: the buffer takes audio again, from where it left off. */
export function resumeAfterRecording(): void {
  const live = listening
  if (live === null || !live.held) {
    return
  }
  live.held = false
  live.anchorDue = true
  live.encoders = new Encoders(live.store)
  changed()
}

/**
 * Let the decoders' answers in, without a timer.
 *
 * A timer in a hidden or minimised window is throttled to once a second, and
 * after five minutes hidden to once a minute - and saving from Ctrl+Alt+S, or a
 * recording reaching back from the quick prompt, is exactly the case where Nib
 * is behind the call. A message posted to ourselves is an ordinary task and is
 * not throttled.
 */
const yieldPort = new MessageChannel()
const waiting: (() => void)[] = []
yieldPort.port1.onmessage = () => waiting.shift()?.()
function yieldToTasks(): Promise<void> {
  return new Promise((resolve) => {
    waiting.push(resolve)
    yieldPort.port2.postMessage(null)
  })
}

/**
 * Decode a store back into 16-bit stereo samples, in pieces, in order.
 *
 * Both channels are decoded side by side and handed on as far as both have got,
 * so an hour is never held decoded: 230 MB of samples go through in pieces of a
 * second or so. Returns the number of frames written.
 */
export async function decodeStore(
  store: ReplayStore,
  write: (frames: Int16Array) => void,
  onProgress?: (fraction: number) => void
): Promise<number> {
  const queues: Float32Array[][] = [[], []]
  const queued = [0, 0]
  const decimators = [new Decimator(), new Decimator()]
  let failed = null as Error | null
  let written = 0

  const decoders = [0, 1].map((channel) => {
    const decoder = new AudioDecoder({
      output: (data) => {
        const samples = new Float32Array(data.numberOfFrames)
        data.copyTo(samples, { planeIndex: 0, format: 'f32-planar' })
        data.close()
        const down = decimators[channel].push(samples)
        queues[channel].push(down)
        queued[channel] += down.length
      },
      error: (error) => {
        failed = error
      }
    })
    decoder.configure({ codec: 'opus', sampleRate: RATE, numberOfChannels: 1 })
    return decoder
  })

  /** Take `count` samples off the front of one channel's queue. */
  const take = (channel: number, count: number): Float32Array => {
    const out = new Float32Array(count)
    let at = 0
    const queue = queues[channel]
    while (at < count && queue.length > 0) {
      const head = queue[0]
      const need = count - at
      if (head.length <= need) {
        out.set(head, at)
        at += head.length
        queue.shift()
      } else {
        out.set(head.subarray(0, need), at)
        queue[0] = head.subarray(need)
        at += need
      }
    }
    queued[channel] -= at
    return out
  }

  const drain = (all: boolean): void => {
    const count = all ? Math.max(queued[0], queued[1]) : Math.min(queued[0], queued[1])
    if (count === 0) {
      return
    }
    // At the very end the longer channel is padded, never cut: a channel short
    // by a packet is silence on that side for 60 ms, not a lost word on the other.
    const frames = interleave(take(0, count), take(1, count))
    written += count
    write(frames)
  }

  const total = Math.max(1, store.cursor - store.start())
  const start = store.start()
  const iterators = store.channels.map((channel) => channel.packets())
  const done = [false, false]
  let fed = 0
  let steps = 0
  while (!done[0] || !done[1]) {
    for (const channel of [0, 1]) {
      if (done[channel]) {
        continue
      }
      const next = iterators[channel].next()
      if (next.done === true) {
        done[channel] = true
        continue
      }
      decoders[channel].decode(
        new EncodedAudioChunk({ type: 'key', timestamp: Math.round((next.value.at * 1e6) / RATE), data: next.value.data })
      )
      if (channel === 0) {
        fed = next.value.at - start
      }
    }
    steps += 1
    // Let the decoders answer, and hand on what they have, every second or so of audio.
    if (steps % 16 === 0 || decoders[0].decodeQueueSize > 32 || decoders[1].decodeQueueSize > 32) {
      await yieldToTasks()
      drain(false)
      onProgress?.(Math.min(1, fed / total))
    }
    if (failed !== null) {
      break
    }
  }
  await Promise.all(decoders.map((decoder) => decoder.flush().catch(() => undefined)))
  decoders.forEach((decoder) => decoder.state !== 'closed' && decoder.close())
  if (failed !== null) {
    throw failed
  }
  drain(true)
  onProgress?.(1)
  return written
}
