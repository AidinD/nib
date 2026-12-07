/*
 * The one place audio comes in: the microphone and the machine's own output,
 * opened once and shared by everything that wants them.
 *
 * Three things listen. The record panel's level check, a recording, and the
 * listening buffer (replay.ts). Until 0.25 each opened the devices for itself:
 * the level check opened them, closed them, and the recording opened them
 * again. With a buffer that can run all day beside a recording that starts in
 * the middle of it, two openings would be two captures of the same call -
 * two clocks, two sets of samples that never quite agree, and no way to say
 * that the recording is "the buffer, kept". So the sources are opened by
 * whichever user comes first and closed when the last one lets go, and every
 * user sees the same samples.
 *
 * The samples arrive here as one chunk of both channels every 256 ms (see
 * recorder.ts for why a ScriptProcessorNode) and are handed, in the same call,
 * to every sink. A recording is a sink that writes them to a file; the buffer is
 * a sink that encodes them into memory. Who gets a chunk is decided per chunk,
 * which is what makes "the buffer stops taking audio and the recording starts"
 * a seam with nothing lost and nothing doubled.
 */

/** What whisper resamples everything to, so there is no point capturing more. */
export const SAMPLE_RATE = 16000

/** ~250 ms at 16 kHz. Small enough that a crash costs a quarter of a second. */
const CHUNK_SAMPLES = 4096

/** You on the left, them on the right - and whisper reads left as speaker 0. */
export const MIC_CHANNEL = 0
export const SYSTEM_CHANNEL = 1
export const CHANNELS = 2

export interface Levels {
  /** 0..1, how loud each side is right now. */
  mic: number
  system: number
}

export type Sink = (left: Float32Array, right: Float32Array) => void

export type CaptureUser = 'meter' | 'record' | 'listen'

type Side = 'mic' | 'system'

interface Source {
  stream: MediaStream
  node: MediaStreamAudioSourceNode
}

interface Defaults {
  input: string
  output: string
}

interface Open {
  mic: Source
  system: Source
  context: AudioContext
  merger: ChannelMergerNode
  micNode: AnalyserNode
  systemNode: AnalyserNode
  processor: ScriptProcessorNode
  scratch: Uint8Array<ArrayBuffer>
  /** The Windows defaults as they were when the sources were last opened. */
  defaults: Defaults
  stopWatching: () => void
}

/*
 * Shares, counted. A start the main process refuses gives back the share it
 * took, and that must not be the share of the recording already running - with
 * a set of names, the refused 'record' would have dropped the running one's.
 */
const users = new Map<CaptureUser, number>()
const shares = (): number => [...users.values()].reduce((sum, count) => sum + count, 0)
const sinks = new Set<Sink>()
let open: Open | null = null
let opening: Promise<Open> | null = null
/** Told when a source ends on its own - a device unplugged, the loopback refused. */
const endedListeners = new Set<(why: string) => void>()

/** Peak deviation from silence in an analyser's buffer, 0..1. */
function peak(analyser: AnalyserNode, scratch: Uint8Array<ArrayBuffer>): number {
  analyser.getByteTimeDomainData(scratch)
  let loudest = 0
  for (const value of scratch) {
    const distance = Math.abs(value - 128)
    if (distance > loudest) {
      loudest = distance
    }
  }
  return Math.min(1, loudest / 128)
}

const openMic = (): Promise<MediaStream> =>
  navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }
  })

const openSystem = (): Promise<MediaStream> =>
  navigator.mediaDevices.getDisplayMedia({ audio: true, video: false })

/** The default input and output as Chromium names them ("Default - Headset ..."). */
async function currentDefaults(): Promise<Defaults> {
  try {
    const devices = await navigator.mediaDevices.enumerateDevices()
    const named = (kind: MediaDeviceKind): string =>
      devices.find((device) => device.kind === kind && device.deviceId === 'default')?.label ?? ''
    return { input: named('audioinput'), output: named('audiooutput') }
  } catch {
    return { input: '', output: '' }
  }
}

/** A stream into its analyser and its channel of the merger. */
function plug(
  context: AudioContext,
  merger: ChannelMergerNode,
  analyser: AnalyserNode,
  stream: MediaStream,
  channel: number
): Source {
  const node = context.createMediaStreamSource(stream)
  node.connect(analyser)
  node.connect(merger, 0, channel)
  return { stream, node }
}

async function openSources(): Promise<Open> {
  const defaults = await currentDefaults()
  const mic = await openMic()
  let system: MediaStream
  try {
    system = await openSystem()
  } catch (error) {
    mic.getTracks().forEach((track) => track.stop())
    throw error
  }

  const context = new AudioContext({ sampleRate: SAMPLE_RATE })
  /*
   * A merger, so each source is one channel of the stream - down-mixed to mono
   * on the way in, which matters because the system capture can arrive already
   * in stereo and would otherwise decide the layout.
   */
  const merger = context.createChannelMerger(CHANNELS)
  const micNode = context.createAnalyser()
  const systemNode = context.createAnalyser()
  micNode.fftSize = 512
  systemNode.fftSize = 512
  // Left is you and right is them, and that order is load-bearing: whisper
  // reports the left channel as speaker 0. Swapping these two lines swaps every
  // label in every meeting.
  const micSource = plug(context, merger, micNode, mic, MIC_CHANNEL)
  const systemSource = plug(context, merger, systemNode, system, SYSTEM_CHANNEL)

  const processor = context.createScriptProcessor(CHUNK_SAMPLES, CHANNELS, CHANNELS)
  processor.onaudioprocess = (event) => {
    const left = event.inputBuffer.getChannelData(MIC_CHANNEL)
    const right = event.inputBuffer.getChannelData(SYSTEM_CHANNEL)
    for (const sink of sinks) {
      sink(left, right)
    }
  }
  merger.connect(processor)
  // A destination the processor can run into. Zero gain, so nothing is played
  // back - a capture that echoes itself into the room is its own feedback loop.
  const silence = context.createGain()
  silence.gain.value = 0
  processor.connect(silence)
  silence.connect(context.destination)

  const sources: Open = {
    mic: micSource,
    system: systemSource,
    context,
    merger,
    micNode,
    systemNode,
    processor,
    scratch: new Uint8Array(new ArrayBuffer(micNode.fftSize)),
    defaults,
    stopWatching: () => undefined
  }
  watchEnded(sources, 'mic')
  watchEnded(sources, 'system')
  const changed = (): void => scheduleFollow(sources)
  navigator.mediaDevices.addEventListener('devicechange', changed)
  sources.stopWatching = () => navigator.mediaDevices.removeEventListener('devicechange', changed)
  return sources
}

const SIDE_NAMES: Record<Side, string> = {
  mic: 'microphone',
  system: "capture of the computer's sound"
}

function tellEnded(side: Side): void {
  for (const listener of endedListeners) {
    listener(`the ${SIDE_NAMES[side]} stopped delivering audio`)
  }
}

/*
 * Until 0.25 a capture lived for one recording. Under Listen it can live all
 * day, so "the devices that were the default this morning" is not good enough:
 * a headset plugged in at lunch would be ignored, and one unplugged would leave
 * a channel of silence until Listen was stopped. So a source that ends on its
 * own is opened again on whatever is the default now, and so is one whose
 * default changed - and only a reopening that fails is said on the strip.
 */
function watchEnded(sources: Open, side: Side): void {
  sources[side].stream.getAudioTracks()[0]?.addEventListener('ended', () => {
    if (open === sources) {
      void follow(sources, [side]).then((failed) => failed.forEach(tellEnded))
    }
  })
}

let followTimer: ReturnType<typeof setTimeout> | null = null

/** Windows announces a change several times while it settles: act once it is quiet. */
function scheduleFollow(sources: Open): void {
  if (followTimer !== null) {
    clearTimeout(followTimer)
  }
  followTimer = setTimeout(() => {
    followTimer = null
    void currentDefaults().then((now) => {
      if (open !== sources) {
        return
      }
      const sides: Side[] = []
      if (now.input !== sources.defaults.input) sides.push('mic')
      if (now.output !== sources.defaults.output) sides.push('system')
      sources.defaults = now
      if (sides.length > 0) {
        void follow(sources, sides).then((failed) => failed.forEach(tellEnded))
      }
    })
  }, 1000)
}

let following: Promise<unknown> = Promise.resolve()
let reopened = 0

/**
 * Open the given sides again on the current defaults, into the same context:
 * the processor, the sinks, and every recording or buffer reading them carry
 * on, and the samples switch from one device to the other between two chunks.
 * A side that cannot be opened keeps what it had. Returns the sides that failed.
 */
function follow(sources: Open, sides: Side[]): Promise<Side[]> {
  const run = following.then(async () => {
    const failed: Side[] = []
    for (const side of sides) {
      if (open !== sources) {
        break
      }
      let stream: MediaStream
      try {
        stream = await (side === 'mic' ? openMic() : openSystem())
      } catch {
        failed.push(side)
        continue
      }
      if (open !== sources) {
        stream.getTracks().forEach((track) => track.stop())
        break
      }
      const old = sources[side]
      const analyser = side === 'mic' ? sources.micNode : sources.systemNode
      const channel = side === 'mic' ? MIC_CHANNEL : SYSTEM_CHANNEL
      sources[side] = plug(sources.context, sources.merger, analyser, stream, channel)
      old.node.disconnect()
      old.stream.getTracks().forEach((track) => track.stop())
      watchEnded(sources, side)
      reopened += 1
    }
    return failed
  })
  following = run.catch(() => undefined)
  return run
}

/** How many times a side was opened again under a running capture - for the e2e. */
export function reopenedCount(): number {
  return reopened
}

async function closeSources(sources: Open): Promise<void> {
  sources.stopWatching()
  sources.processor.disconnect()
  sources.processor.onaudioprocess = null
  sources.mic.stream.getTracks().forEach((track) => track.stop())
  sources.system.stream.getTracks().forEach((track) => track.stop())
  await sources.context.close()
}

/**
 * Take a share of the capture, opening the devices if nobody has yet.
 *
 * A failed opening leaves nothing taken, so the caller can show the reason
 * and the next attempt starts clean.
 */
export async function acquire(user: CaptureUser): Promise<void> {
  if (open === null) {
    if (opening === null) {
      opening = openSources()
    }
    try {
      open = await opening
    } finally {
      opening = null
    }
  }
  users.set(user, (users.get(user) ?? 0) + 1)
}

/** Give a share back; the last one closes the devices. */
export async function release(user: CaptureUser): Promise<void> {
  const left = (users.get(user) ?? 0) - 1
  if (left > 0) {
    users.set(user, left)
  } else {
    users.delete(user)
  }
  if (shares() === 0 && open !== null) {
    const closing = open
    open = null
    sinks.clear()
    await closeSources(closing)
  }
}

/** Whether a share is held - a recording, say. */
export function holds(user: CaptureUser): boolean {
  return (users.get(user) ?? 0) > 0
}

export function isOpen(): boolean {
  return open !== null
}

export function addSink(sink: Sink): void {
  sinks.add(sink)
}

export function removeSink(sink: Sink): void {
  sinks.delete(sink)
}

export function levels(): Levels {
  if (open === null) {
    return { mic: 0, system: 0 }
  }
  return { mic: peak(open.micNode, open.scratch), system: peak(open.systemNode, open.scratch) }
}

/** The devices as the system names them - the Windows default, always. */
export function deviceNames(): { microphone: string; system: string } {
  return {
    microphone: open?.mic.stream.getAudioTracks()[0]?.label ?? '',
    system: open?.system.stream.getAudioTracks()[0]?.label ?? ''
  }
}

export function onSourceEnded(listener: (why: string) => void): () => void {
  endedListeners.add(listener)
  return () => endedListeners.delete(listener)
}
