import { createReadStream, createWriteStream, WriteStream } from 'fs'
import { promises as fs } from 'fs'
import type { FileHandle } from 'fs/promises'
import { basename, dirname, join, resolve } from 'path'
import { writeLevelLog } from './call-levels.ts'

/*
 * Writing a meeting to disk, while it is still happening.
 *
 * The renderer sends 16-bit samples as they are captured and this appends them
 * to a WAV file straight away. Nothing is buffered until the end: a meeting is
 * forty-five minutes of work that cannot be repeated, and a crash at minute
 * forty must cost the last second rather than the whole thing.
 *
 * WAV rather than a compressed format because whisper reads it directly. The
 * cost is size - 16 kHz stereo is about 3.8 MB a minute, so a long meeting is a
 * couple of hundred megabytes - and the audio is kept until it is discarded on
 * purpose.
 *
 * ## Two channels, because one cannot say who spoke
 *
 * The microphone goes left and the machine's own output goes right - see
 * recorder.ts - which is what lets whisper label the transcript by speaker
 * without any voice recognition at all. The channel count is carried on the
 * recording rather than fixed here, so the header, the byte rate and the length
 * cannot disagree with what is actually being written, and so a mono file made
 * before this still reads back correctly.
 */

/** 16 kHz is what whisper.cpp resamples everything to anyway. */
const SAMPLE_RATE = 16000
const BITS = 16

/** A 44-byte WAV header with the two lengths left at zero until the file closes. */
function header(dataBytes: number, channels: number): Buffer {
  const buffer = Buffer.alloc(44)
  buffer.write('RIFF', 0)
  buffer.writeUInt32LE(36 + dataBytes, 4)
  buffer.write('WAVE', 8)
  buffer.write('fmt ', 12)
  buffer.writeUInt32LE(16, 16) // PCM header length
  buffer.writeUInt16LE(1, 20) // PCM, uncompressed
  buffer.writeUInt16LE(channels, 22)
  buffer.writeUInt32LE(SAMPLE_RATE, 24)
  buffer.writeUInt32LE((SAMPLE_RATE * channels * BITS) / 8, 28) // byte rate
  buffer.writeUInt16LE((channels * BITS) / 8, 32) // block align
  buffer.writeUInt16LE(BITS, 34)
  buffer.write('data', 36)
  buffer.writeUInt32LE(dataBytes, 40)
  return buffer
}

interface Recording {
  path: string
  stream: WriteStream
  bytes: number
  started: number
  channels: number
  /** Whose recording this is - also in the filename, kept here so nothing parses it back out. */
  noteId: string
  /**
   * The listening buffer's minutes a recording begins with, written beside it
   * as raw samples while the live audio goes straight into the recording's own
   * file - and joined in front of it when the recording stops. The live audio
   * is never held back waiting for the lead to be decoded, so a crash part-way
   * costs the lead, not the meeting. See renderer/src/lib/recorder.ts.
   */
  lead?: { path: string; stream: WriteStream; bytes: number }
}

/** One at a time, deliberately: two meetings at once is a mistake, not a feature. */
let current: Recording | null = null

export function isRecording(): boolean {
  return current !== null
}

/** The recording running now - which note, and how long, from the bytes written. */
/** How long the running recording is so far, the listening lead it begins with included. */
export function recordedSeconds(): number {
  if (current === null) {
    return 0
  }
  const bytes = current.bytes + (current.lead?.bytes ?? 0)
  return Math.round(bytes / ((SAMPLE_RATE * current.channels * BITS) / 8))
}

export function currentRecording(): { noteId: string; path: string; seconds: number } | null {
  if (current === null) {
    return null
  }
  return {
    noteId: current.noteId,
    path: current.path,
    seconds: Math.round(current.bytes / ((SAMPLE_RATE * current.channels * BITS) / 8))
  }
}

/**
 * Open a file and write the header.
 *
 * Named after the note it belongs to and the moment it started, so an orphan left
 * by a crash says which meeting it was and when - a folder of `rec-1.wav` tells
 * you nothing when you find it a week later.
 */
export async function startRecording(
  recordingsDir: string,
  noteId: string,
  channels = 2,
  withLead = false
): Promise<string> {
  if (current !== null) {
    throw new Error('Already recording')
  }
  await fs.mkdir(recordingsDir, { recursive: true })
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
  const path = join(recordingsDir, `${noteId}-${stamp}.wav`)

  const stream = createWriteStream(path)
  stream.write(header(0, channels))
  current = { path, stream, bytes: 0, started: Date.now(), channels, noteId }
  if (withLead) {
    const leadPath = `${path}${LEAD_SUFFIX}`
    current.lead = { path: leadPath, stream: createWriteStream(leadPath), bytes: 0 }
  }
  return path
}

/** The lead's own file, beside the recording until it is joined in front of it. */
const LEAD_SUFFIX = '.lead'

/** The lead's samples, decoded from the listening buffer, in order. */
export function appendLead(chunk: Uint8Array): void {
  const lead = current?.lead
  if (lead === undefined) {
    return
  }
  // A whole number of frames only: half a frame would shift every sample after it.
  lead.stream.write(Buffer.from(chunk))
  lead.bytes += chunk.byteLength
}

/**
 * A recording made somewhere else, written as if it had been made here.
 *
 * A meeting recorded on a phone arrives as AAC in an `.m4a`; the renderer
 * decodes it - Chromium already carries the decoder - and hands over 16 kHz mono
 * samples, which is what whisper and the voice models both read. Written under
 * the same name a live recording gets, `<noteId>-<stamp>.wav`, so everything
 * that already reads that name applies to it unchanged: the size on the card,
 * discarding it, moving it to another note, and the startup sweep when its note
 * is gone. The phone's own file is left where it was.
 *
 * One channel, and that is the point rather than a limitation: whisper sees a
 * mono file and does not try to label sides that were never kept apart.
 */
export async function writeImportedRecording(
  recordingsDir: string,
  noteId: string,
  samples: Uint8Array
): Promise<{ path: string; seconds: number; bytes: number }> {
  await fs.mkdir(recordingsDir, { recursive: true })
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
  const path = join(recordingsDir, `${noteId}-${stamp}.wav`)
  // An odd byte would be half a sample; whisper would read the rest shifted.
  const bytes = samples.byteLength - (samples.byteLength % 2)
  const temp = `${path}.${Math.random().toString(36).slice(2)}.tmp`
  await fs.writeFile(temp, Buffer.concat([header(bytes, 1), Buffer.from(samples.buffer, samples.byteOffset, bytes)]))
  await fs.rename(temp, path)
  return { path, bytes, seconds: Math.round(bytes / ((SAMPLE_RATE * BITS) / 8)) }
}

/** Append captured samples. Silently ignored when nothing is recording, because
 *  a chunk in flight when Stop was pressed is normal, not an error. */
export function appendSamples(chunk: Uint8Array): void {
  if (current === null) {
    return
  }
  current.stream.write(Buffer.from(chunk))
  current.bytes += chunk.byteLength
}

/**
 * Close the file and patch the two lengths the header could not know.
 *
 * A WAV whose header still says zero bytes plays as an empty file and transcribes
 * as silence, so this has to happen even when the app is closing - see the
 * `before-quit` handler.
 */
export async function stopRecording(): Promise<{ path: string; seconds: number; bytes: number } | null> {
  const recording = current
  if (recording === null) {
    return null
  }
  current = null
  // The level log is written by `finish` as soon as the file is whole, so it
  // exists even if the audio is discarded before anyone transcribes it. Not
  // awaited: nothing waiting on Stop should wait on a measurement. See
  // call-levels.ts.
  return finish(recording)
}

/*
 * A saved listening buffer, written as a recording of its own.
 *
 * Its own file handles, apart from `current`, because a buffer can be saved
 * while a recording is running - the buffer then holds the minutes before that
 * recording began, and those are a different file. The samples arrive decoded
 * from the renderer (see replay.ts) in pieces, in order, and the header is
 * patched when the last one is in, the same as a recording's. Keyed by path.
 */
const saving = new Map<string, Recording>()

export async function openSavedBuffer(recordingsDir: string, noteId: string, channels = 2): Promise<string> {
  await fs.mkdir(recordingsDir, { recursive: true })
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
  const path = join(recordingsDir, `${noteId}-${stamp}.wav`)
  if (saving.has(path) || current?.path === path) {
    throw new Error('A recording with that name is already being written')
  }
  const stream = createWriteStream(path)
  stream.write(header(0, channels))
  saving.set(path, { path, stream, bytes: 0, started: Date.now(), channels, noteId })
  return path
}

export function appendSavedBuffer(path: string, chunk: Uint8Array): void {
  const recording = saving.get(path)
  if (recording === undefined) {
    return
  }
  recording.stream.write(Buffer.from(chunk))
  recording.bytes += chunk.byteLength
}

export async function closeSavedBuffer(path: string): Promise<{ path: string; seconds: number; bytes: number } | null> {
  const recording = saving.get(path)
  if (recording === undefined) {
    return null
  }
  saving.delete(path)
  return finish(recording)
}

/** Close a file and patch the two lengths its header could not know. */
async function finish(recording: Recording): Promise<{ path: string; seconds: number; bytes: number }> {
  await new Promise<void>((resolve) => recording.stream.end(resolve))
  const handle = await fs.open(recording.path, 'r+')
  try {
    await handle.write(header(recording.bytes, recording.channels), 0, 44, 0)
  } finally {
    await handle.close()
  }
  /*
   * The lead goes in front. Written as a new file and renamed over the
   * recording only once whole: until the rename the recording is a complete
   * file of its own - the live audio, header patched - so whatever happens in
   * between, the meeting is on disk.
   */
  const lead = recording.lead
  if (lead !== undefined) {
    await new Promise<void>((resolve) => lead.stream.end(resolve))
    const frame = (recording.channels * BITS) / 8
    const leadBytes = lead.bytes - (lead.bytes % frame)
    if (leadBytes > 0) {
      try {
        const joining = `${recording.path}.joining`
        const out = createWriteStream(joining)
        out.write(header(leadBytes + recording.bytes, recording.channels))
        await pipeInto(out, lead.path, 0, leadBytes - 1)
        if (recording.bytes > 0) {
          await pipeInto(out, recording.path, 44, 44 + recording.bytes - 1)
        }
        await new Promise<void>((resolve, reject) => out.end((error?: Error | null) => (error ? reject(error) : resolve())))
        await fs.rename(joining, recording.path)
        recording.bytes += leadBytes
      } catch (error) {
        // The recording stays as it is - the live audio, without its lead.
        console.error('[nib] the lead could not be joined to the recording', error)
      }
    }
    await fs.rm(lead.path, { force: true }).catch(() => undefined)
  }
  if (recording.channels === 2) {
    void writeLevelLog(recording.path)
  }
  return {
    path: recording.path,
    bytes: recording.bytes,
    seconds: Math.round(recording.bytes / ((SAMPLE_RATE * recording.channels * BITS) / 8))
  }
}

/** Copy a byte range of a file onto the end of a stream that stays open. */
function pipeInto(out: WriteStream, from: string, start: number, end: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const input = createReadStream(from, { start, end })
    input.on('error', reject)
    input.on('end', () => resolve())
    input.pipe(out, { end: false })
  })
}

/** Every buffer still being written - closed, header and all, when the app quits. */
export async function closeAllSavedBuffers(): Promise<void> {
  await Promise.all([...saving.keys()].map((path) => closeSavedBuffer(path).catch(() => null)))
}

export function isSavingBuffer(): boolean {
  return saving.size > 0
}

/**
 * Remove recordings whose note is gone.
 *
 * A recording outlives its transcript by design - it is discarded from the block
 * on purpose, once the words have been read - so the file nothing can ever point
 * at again is the one whose note was deleted with the audio still attached. The
 * control that would have thrown it away went with the note. 3.8MB a minute adds
 * up quietly in a folder nobody opens.
 *
 * Only orphans. A recording whose note still exists might be transcribed
 * tomorrow, and deleting somebody's meeting because they have not got round to it
 * is not a housekeeping decision an app gets to make.
 *
 * @param recordingsDir Where the files are.
 * @param liveNoteIds   Every note id the index still knows about.
 */
export async function sweepRecordings(
  recordingsDir: string,
  liveNoteIds: Set<string>
): Promise<{ removed: number; bytes: number }> {
  let removed = 0
  let bytes = 0
  let names: string[]
  try {
    names = await fs.readdir(recordingsDir)
  } catch {
    return { removed, bytes }
  }

  for (const name of names) {
    /*
     * A recording's lead, or the join of one, left by a run that died before its
     * recording stopped. The recording itself is whole without it (see
     * `finish`), and these hold call audio nothing points at.
     */
    if (name.endsWith(LEAD_SUFFIX) || name.endsWith('.joining')) {
      const path = join(recordingsDir, name)
      if (current !== null && path.startsWith(current.path)) {
        continue
      }
      await fs.rm(path, { force: true }).catch(() => undefined)
      continue
    }
    if (!name.endsWith('.wav')) {
      continue
    }
    // `<noteId>-<timestamp>.wav`, and a note id has its own hyphens - so the
    // timestamp is peeled off the end rather than the id split off the front.
    const noteId = name.replace(/-\d{4}-\d{2}-\d{2}T[\d-]+\.wav$/, '')
    if (noteId === name || liveNoteIds.has(noteId)) {
      continue
    }
    const path = join(recordingsDir, name)
    try {
      const stats = await fs.stat(path)
      await fs.rm(path, { force: true })
      removed += 1
      bytes += stats.size
    } catch {
      // A file that cannot be removed is not worth failing a launch over.
    }
  }
  return { removed, bytes }
}

/**
 * The timestamp a recording's filename ends with, which is what names it.
 *
 * The same shape the sweep peels off, and deliberately the same regex: a note id
 * has its own hyphens, so the id is what is LEFT after the stamp comes off the
 * end rather than something split off the front. Two different ideas of that
 * would be a file the sweep deletes because it no longer recognises the name.
 */
const STAMP = /-(\d{4}-\d{2}-\d{2}T[\d-]+\.wav)$/

/**
 * Give a recording to a different note.
 *
 * The file is renamed, and that is not bookkeeping. The filename is the ONLY
 * record of which note a recording belongs to - the sweep reads it to decide
 * what is an orphan, and deleting a note takes its recordings with it. Move a
 * block to another note without renaming and the audio still plays, right up
 * until the note it was recorded in is deleted and the sweep takes the file out
 * from under a note that is still using it.
 *
 * Returns the new path, or null when there was nothing to move - a recording
 * whose audio has already been discarded is a block with no file, and that is an
 * ordinary state rather than a failure.
 *
 * @param recordingsDir Where the files are, so nothing here can be talked into
 *   renaming something outside it.
 */
export async function moveRecording(
  recordingsDir: string,
  path: string,
  toNoteId: string
): Promise<string | null> {
  const name = basename(path)
  const stamp = STAMP.exec(name)
  // Resolved on both sides rather than compared as strings: the path arrives off
  // an attribute in a note's HTML, and the separators in one of those are
  // whatever the machine that wrote the note used.
  if (stamp === null || toNoteId.length === 0 || resolve(dirname(path)) !== resolve(recordingsDir)) {
    return null
  }
  const moved = join(recordingsDir, `${toNoteId}-${stamp[1]}`)
  if (moved === path) {
    return path
  }
  try {
    await fs.rename(path, moved)
    return moved
  } catch {
    // Gone already, or locked. The block keeps the path it has, which is the
    // honest answer: nothing moved.
    return null
  }
}

/**
 * Which notes are holding audio, and how much - read off the folder alone.
 *
 * No note is opened. A recording's filename carries the id of the note that owns
 * it, which is the same fact the sweep reads and the same fact `moveRecording`
 * keeps true, so the folder already knows the answer. A notebook of two hundred
 * notes answers this by listing one directory.
 *
 * It exists because the audio is kept on purpose now - a transcript comes back
 * about nine tenths right and the file is what lets you run it again - and the
 * cost of that decision is invisible. A meeting is 3.8 MB a minute; a
 * thirty-nine minute one is a hundred and fifty. Nothing in the app said so, so
 * "I will discard that later" quietly became gigabytes.
 *
 * Orphans are reported too, under the note id nothing recognises. They are what
 * the startup sweep removes, and between sweeps they are real bytes.
 */
export async function audioByNote(
  recordingsDir: string
): Promise<{ noteId: string; bytes: number; paths: string[] }[]> {
  let names: string[]
  try {
    names = await fs.readdir(recordingsDir)
  } catch {
    return []
  }
  const totals = new Map<string, { bytes: number; paths: string[] }>()
  for (const name of names) {
    if (!name.endsWith('.wav')) {
      continue
    }
    const noteId = name.replace(STAMP, '')
    if (noteId === name) {
      continue
    }
    try {
      const stats = await fs.stat(join(recordingsDir, name))
      const found = totals.get(noteId) ?? { bytes: 0, paths: [] }
      totals.set(noteId, {
        bytes: found.bytes + stats.size,
        // The paths, not just a count. Clearing a note out means clearing the
        // FOLDER, and a file nothing in the note points at is exactly the kind
        // that accumulates - the startup sweep will not take it either, because
        // the note it is named after still exists.
        paths: [...found.paths, join(recordingsDir, name)]
      })
    } catch {
      // Gone between the listing and the stat. Not worth failing the answer over.
    }
  }
  return [...totals].map(([noteId, found]) => ({ noteId, ...found }))
}

/** Delete a recording once its transcript exists - the whole point of keeping it. */
export async function deleteRecording(path: string): Promise<void> {
  await fs.rm(path, { force: true })
}

/*
 * ## Finding where the call actually ended
 *
 * Forgetting to press Stop is not an unusual mistake, it is the ordinary one:
 * the call ends, the window closes, and the recording keeps writing whatever the
 * room and the machine do next. Twice now out of two real meetings. What lands
 * in the note afterwards is not a longer meeting, it is a different conversation
 * filed under the wrong heading - and then read by the summary as if it belonged.
 *
 * The file knows when it happened. When a call drops, the microphone stream and
 * the machine's output stream stop delivering at the same instant, and what gets
 * written is not a quiet room - it is nothing at all. A live capture never does
 * that: a real microphone in a real room has a floor, and on the recording that
 * prompted this the meeting never fell below a peak of a few thousand while the
 * dead stretch never rose above 312.
 *
 * So the signal is a stretch where EVERY channel is under `DEAD_PEAK` for at
 * least `MIN_SILENCE`. That covers both shapes of the mistake with one idea: the
 * call that dropped and was followed by other talk, and the recording left
 * running into an empty room until somebody noticed.
 *
 * Near-silence rather than exact zeros, which was the first attempt and is
 * wrong. On the real file the dead stretch was not strictly zero throughout -
 * single blocks carried a handful of samples peaking at 224, enough to break a
 * run into pieces and move the answer 36 seconds past the truth. Blocks of
 * 100 ms with a peak threshold survive that and still cannot be tripped by
 * anybody being quiet.
 *
 * It is a suggestion, never an act. The one thing here that cannot be recorded
 * again does not get shortened because a heuristic was confident.
 */

/** Peak below this, on every channel, is nothing being there at all. About -36 dBFS. */
const DEAD_PEAK = 512
/** Short enough to find the seam, long enough that one stray sample cannot break a run. */
const DEAD_BLOCK_MS = 100
/** Anything shorter is a pause in a conversation, not the end of one. */
const MIN_SILENCE = 20
/** Below this there is nothing worth offering to cut. */
const MIN_SAVING = 20
/** Trimming to less than this is discarding the recording, which is a different control. */
const MIN_KEEP = 5

/** Where a recording stopped being the meeting it is filed as. */
export interface CallEnd {
  /** Where to cut: the second the audio went dead. */
  endsAt: number
  /** How long it stayed dead. */
  silence: number
  /** Audio after the dead stretch - zero when the file simply ran out. */
  tail: number
  /** The whole file, so a caller can say what the cut would save. */
  seconds: number
}

/** The 44-byte header Nib writes, read back. Null when it is not that shape. */
async function readHeader(
  handle: FileHandle
): Promise<{ channels: number; rate: number; frameBytes: number; frames: number } | null> {
  const head = Buffer.alloc(44)
  const { bytesRead } = await handle.read(head, 0, 44, 0)
  if (
    bytesRead < 44 ||
    head.toString('latin1', 0, 4) !== 'RIFF' ||
    head.toString('latin1', 8, 12) !== 'WAVE'
  ) {
    return null
  }
  const channels = head.readUInt16LE(22)
  const rate = head.readUInt32LE(24)
  const bits = head.readUInt16LE(34)
  if (channels < 1 || channels > 2 || rate < 1 || bits !== BITS) {
    return null
  }
  const frameBytes = (channels * BITS) / 8
  const { size } = await handle.stat()
  return { channels, rate, frameBytes, frames: Math.max(0, Math.floor((size - 44) / frameBytes)) }
}

/**
 * Look for the moment the call ended, somewhere before the file did.
 *
 * Answers with the LONGEST dead stretch rather than the first. Muting yourself
 * for half a minute mid-meeting produces the same shape as a call ending, and
 * between the two the longer one is the better guess - the mistake this exists
 * for leaves minutes behind, not seconds.
 *
 * Null when there is nothing to say, which is the common case: a recording
 * stopped when it should have been is not interesting.
 */
export async function findCallEnd(path: string): Promise<CallEnd | null> {
  let handle: FileHandle
  try {
    handle = await fs.open(path, 'r')
  } catch {
    return null
  }
  try {
    const wav = await readHeader(handle)
    if (wav === null || wav.frames === 0) {
      return null
    }
    const { channels, rate, frameBytes, frames } = wav
    const blockFrames = Math.max(1, Math.round((rate * DEAD_BLOCK_MS) / 1000))
    // Read in megabyte-ish chunks, whole blocks at a time, so a two-hundred
    // megabyte meeting is a sequential scan rather than ten thousand reads.
    const chunkBlocks = Math.max(1, Math.floor(1000000 / (blockFrames * frameBytes)))
    const buffer = Buffer.alloc(chunkBlocks * blockFrames * frameBytes)

    let deadFrom: number | null = null
    let bestFrom = 0
    let bestLength = 0
    let frame = 0

    const closeRun = (until: number): void => {
      if (deadFrom !== null && until - deadFrom > bestLength) {
        bestLength = until - deadFrom
        bestFrom = deadFrom
      }
      deadFrom = null
    }

    while (frame < frames) {
      const { bytesRead } = await handle.read(
        buffer,
        0,
        Math.min(buffer.length, (frames - frame) * frameBytes),
        44 + frame * frameBytes
      )
      if (bytesRead < frameBytes) {
        break
      }
      const readFrames = Math.floor(bytesRead / frameBytes)
      for (let start = 0; start < readFrames; start += blockFrames) {
        const end = Math.min(start + blockFrames, readFrames)
        let peak = 0
        for (let at = start * channels; at < end * channels; at += 1) {
          const value = Math.abs(buffer.readInt16LE(at * 2))
          if (value > peak) {
            peak = value
          }
        }
        if (peak < DEAD_PEAK) {
          if (deadFrom === null) {
            deadFrom = frame + start
          }
        } else {
          closeRun(frame + start)
        }
      }
      frame += readFrames
    }
    closeRun(frames)

    const seconds = frames / rate
    const endsAt = Math.floor(bestFrom / rate)
    const silence = bestLength / rate
    if (silence < MIN_SILENCE || endsAt < MIN_KEEP || seconds - endsAt < MIN_SAVING) {
      return null
    }
    return {
      endsAt,
      silence: Math.round(silence),
      tail: Math.max(0, Math.round(seconds - (bestFrom + bestLength) / rate)),
      seconds: Math.round(seconds)
    }
  } catch {
    // A file that cannot be read is not a recording with a problem worth
    // reporting - transcription will say so far more clearly.
    return null
  } finally {
    await handle.close()
  }
}

/**
 * Shorten a recording to its first `seconds`, in place.
 *
 * The header is patched BEFORE the file is truncated, and only its two length
 * fields are touched. Both details matter. Rewriting the whole header would put
 * this module's idea of the sample rate over the file's own, which is fine until
 * the day it is not; and truncating first would leave a crash in between holding
 * a file whose header promises audio that is no longer there. In this order the
 * worst a crash can leave behind is a correct header with unreferenced bytes
 * after it, which every reader of a WAV ignores.
 *
 * There is no undo. The caller asks first - see the trim control on the block.
 */
export async function trimRecording(
  path: string,
  seconds: number
): Promise<{ seconds: number; bytes: number }> {
  if (current !== null && current.path === path) {
    throw new Error('That recording is still running')
  }
  const handle = await fs.open(path, 'r+')
  try {
    const wav = await readHeader(handle)
    if (wav === null) {
      throw new Error('That file is not a recording this can shorten')
    }
    const keepFrames = Math.min(wav.frames, Math.max(0, Math.round(seconds * wav.rate)))
    const keepBytes = keepFrames * wav.frameBytes
    const patch = Buffer.alloc(4)
    patch.writeUInt32LE(36 + keepBytes, 0)
    await handle.write(patch, 0, 4, 4)
    patch.writeUInt32LE(keepBytes, 0)
    await handle.write(patch, 0, 4, 40)
    await handle.truncate(44 + keepBytes)
    return { seconds: Math.round(keepFrames / wav.rate), bytes: keepBytes }
  } finally {
    await handle.close()
  }
}
