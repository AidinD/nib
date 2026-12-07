/*
 * The listening buffer's memory: the last N minutes, compressed, and nothing else.
 *
 * What it holds is Opus packets - the encoded form of each channel - rather than
 * samples. Measured on 2026-12-07 against a 60-minute two-channel call: two mono
 * Opus streams at 24 kbit/s are 18.2 MB for the hour, where the same audio as the
 * 16-bit samples a recording writes is 230 MB. It is never written to disk; a save
 * decodes it into an ordinary recording file (see replay.ts).
 *
 * Two mono streams, not one stereo one. At speech bitrates a stereo Opus encoder
 * is free to code the channels jointly, and the whole point of the two channels is
 * that they are kept apart: the microphone's lead over the speakers is what says
 * which voice is the owner (shared/call-voices.ts).
 *
 * This file is the bookkeeping only - which packets are held, which moments are
 * bookmarked, what to forget - so it can be tested without a browser. Times are
 * in frames of the buffer's own timeline, 16 000 to the second, which advances
 * only while audio is being taken in. A stretch the buffer did not take (a
 * recording held it, see replay.ts) is therefore not a hole in it: the timeline
 * is gapless, and a position in it is a position in the file a save writes.
 */

/** The rate everything in Nib is captured at - see recorder.ts. */
export const RATE = 16000

/** Packets are sealed into blocks this long, so forgetting drops a few arrays rather than thousands. */
export const BLOCK_FRAMES = 10 * RATE

/** One encoded packet: where it starts on the timeline, and its bytes. */
export interface Packet {
  at: number
  data: Uint8Array
}

/** A sealed run of packets, packed into one array. */
interface Block {
  from: number
  /** Where the last packet starts - a block can be forgotten once this is behind the limit. */
  last: number
  data: Uint8Array
  /** Byte offset of each packet in `data`, with one extra at the end. */
  offsets: Uint32Array
  times: Float64Array
}

function seal(packets: Packet[]): Block {
  const bytes = packets.reduce((sum, packet) => sum + packet.data.byteLength, 0)
  const data = new Uint8Array(bytes)
  const offsets = new Uint32Array(packets.length + 1)
  const times = new Float64Array(packets.length)
  let at = 0
  packets.forEach((packet, index) => {
    offsets[index] = at
    times[index] = packet.at
    data.set(packet.data, at)
    at += packet.data.byteLength
  })
  offsets[packets.length] = at
  return { from: packets[0].at, last: packets[packets.length - 1].at, data, offsets, times }
}

/** One channel's packets, in timeline order. */
export class ChannelStore {
  private blocks: Block[] = []
  private open: Packet[] = []

  append(packet: Packet): void {
    if (this.open.length > 0 && packet.at - this.open[0].at >= BLOCK_FRAMES) {
      this.blocks.push(seal(this.open))
      this.open = []
    }
    this.open.push(packet)
  }

  /**
   * Forget every packet that starts before `limit`, a block at a time.
   *
   * A block is dropped only once its LAST packet is behind the limit, so the
   * buffer holds between N minutes and N minutes and one block - never less
   * than was asked for.
   */
  forgetBefore(limit: number): void {
    while (this.blocks.length > 0 && this.blocks[0].last < limit) {
      this.blocks.shift()
    }
    if (this.blocks.length === 0 && this.open.length > 0 && this.open[this.open.length - 1].at < limit) {
      this.open = []
    }
  }

  /** Where the oldest packet held starts, or null when nothing is. */
  first(): number | null {
    return this.blocks[0]?.from ?? this.open[0]?.at ?? null
  }

  bytes(): number {
    return (
      this.blocks.reduce((sum, block) => sum + block.data.byteLength, 0) +
      this.open.reduce((sum, packet) => sum + packet.data.byteLength, 0)
    )
  }

  *packets(): Generator<Packet> {
    for (const block of this.blocks) {
      for (let index = 0; index < block.times.length; index++) {
        yield {
          at: block.times[index],
          data: block.data.subarray(block.offsets[index], block.offsets[index + 1])
        }
      }
    }
    yield* this.open
  }

  /** Split at `at`: this keeps what starts before it, the answer holds the rest. */
  splitAt(at: number): ChannelStore {
    const keep = new ChannelStore()
    const tail = new ChannelStore()
    for (const packet of this.packets()) {
      // Copied: a packet out of a sealed block is a view into that block's array,
      // and holding the view would keep the whole block alive.
      ;(packet.at < at ? keep : tail).append({ at: packet.at, data: packet.data.slice() })
    }
    this.blocks = keep.blocks
    this.open = keep.open
    return tail
  }
}

/**
 * The buffer: two channels, the bookmarks dropped into them, and the timeline.
 *
 * `cursor` is where the next audio taken in will start. It is advanced by the
 * caller as samples go to the encoders, not as packets come back, because the
 * encoders answer late and in batches.
 */
export class ReplayStore {
  readonly channels: [ChannelStore, ChannelStore] = [new ChannelStore(), new ChannelStore()]
  cursor = 0
  bookmarks: number[] = []
  /**
   * Where on the timeline the wall clock is known: set whenever the buffer
   * starts or resumes taking audio. The timeline skips the time a recording
   * held the buffer, so one anchor is not enough to say when a moment was.
   */
  anchors: { at: number; wall: number }[] = []

  constructor(cursor = 0) {
    this.cursor = cursor
  }

  /** The wall clock at this point of the timeline is `wall` (ms). */
  anchor(wall: number): void {
    const last = this.anchors[this.anchors.length - 1]
    if (last !== undefined && last.at === this.cursor) {
      last.wall = wall
    } else {
      this.anchors.push({ at: this.cursor, wall })
    }
  }

  /** When a point of the timeline was heard, in ms - null before any anchor. */
  wallAt(at: number): number | null {
    let found: { at: number; wall: number } | null = null
    for (const anchor of this.anchors) {
      if (anchor.at <= at) {
        found = anchor
      }
    }
    if (found === null) {
      found = this.anchors[0] ?? null
    }
    return found === null ? null : found.wall + ((at - found.at) * 1000) / RATE
  }

  /** Anchors that no longer apply to anything held are dropped, keeping the one in force at `from`. */
  private dropAnchorsBefore(from: number): void {
    while (this.anchors.length > 1 && this.anchors[1].at <= from) {
      this.anchors.shift()
    }
  }

  /** Where the held audio starts on the timeline. */
  start(): number {
    const firsts = this.channels.map((channel) => channel.first()).filter((at): at is number => at !== null)
    return firsts.length === 0 ? this.cursor : Math.min(...firsts)
  }

  /** How much is held, in seconds. */
  seconds(): number {
    return Math.max(0, this.cursor - this.start()) / RATE
  }

  bytes(): number {
    return this.channels[0].bytes() + this.channels[1].bytes()
  }

  /** Keep the last `frames`, forget the rest - bookmarks included. */
  keepLast(frames: number): void {
    const limit = this.cursor - frames
    for (const channel of this.channels) {
      channel.forgetBefore(limit)
    }
    const start = this.start()
    this.bookmarks = this.bookmarks.filter((at) => at >= start)
    this.dropAnchorsBefore(start)
  }

  bookmark(): void {
    // Two presses in the same second are one bookmark, not a pair on one line.
    const last = this.bookmarks[this.bookmarks.length - 1]
    if (last === undefined || this.cursor - last >= RATE) {
      this.bookmarks.push(this.cursor)
    }
  }

  /**
   * Take the last `frames` off the end, as a store of their own.
   *
   * What is left keeps everything older, with its cursor moved back to where the
   * tail began, so the timeline stays gapless when the buffer takes audio in
   * again. The cut lands on a packet boundary - a packet is 60 ms - which is the
   * only place one can be made without decoding.
   */
  takeLast(frames: number): ReplayStore {
    const wanted = Math.max(this.start(), this.cursor - Math.max(0, frames))
    // The first packet at or after the wanted point, on channel 0; both channels
    // are encoded from the same samples with the same timestamps, so their
    // packets start at the same places.
    let cut = this.cursor
    for (const packet of this.channels[0].packets()) {
      if (packet.at >= wanted) {
        cut = packet.at
        break
      }
    }
    const tail = new ReplayStore(this.cursor)
    tail.channels[0] = this.channels[0].splitAt(cut)
    tail.channels[1] = this.channels[1].splitAt(cut)
    tail.bookmarks = this.bookmarks.filter((at) => at >= cut)
    this.bookmarks = this.bookmarks.filter((at) => at < cut)
    // The anchor in force at the cut goes with the tail too.
    const inForce = this.anchors.filter((anchor) => anchor.at <= cut).pop()
    tail.anchors = [
      ...(inForce === undefined ? [] : [{ at: cut, wall: inForce.wall + ((cut - inForce.at) * 1000) / RATE }]),
      ...this.anchors.filter((anchor) => anchor.at > cut)
    ]
    this.anchors = this.anchors.filter((anchor) => anchor.at < cut)
    this.cursor = cut
    return tail
  }

  /** The bookmarks as seconds into the file a save of this store writes. */
  bookmarkSeconds(): number[] {
    const start = this.start()
    return this.bookmarks.map((at) => Math.max(0, Math.round((at - start) / RATE)))
  }
}

/**
 * The listening choices offered when a recording starts while the buffer runs:
 * how far back the recording reaches. Minutes, and only those shorter than what
 * is held - plus "all of it", which is the held length itself.
 */
export function leadChoices(heldSeconds: number): { label: string; seconds: number }[] {
  const choices = [{ label: 'now', seconds: 0 }]
  for (const minutes of [2, 5, 15]) {
    if (heldSeconds > minutes * 60 + 30) {
      choices.push({ label: `${minutes} min back`, seconds: minutes * 60 })
    }
  }
  if (heldSeconds >= 5) {
    choices.push({ label: `all ${Math.max(1, Math.round(heldSeconds / 60))} min`, seconds: Math.ceil(heldSeconds) })
  }
  return choices
}

/**
 * From 48 kHz back to 16 kHz, by keeping every third sample.
 *
 * Chromium's Opus decoder always answers at 48 kHz, whatever rate the stream was
 * encoded from. The audio went in at 16 kHz, so it holds nothing above 8 kHz and
 * the samples in between carry no information: dropping them aliases nothing
 * that is there. The phase is carried from one decoded chunk to the next, so a
 * chunk of a length that is not a multiple of three does not shift the rest.
 */
export class Decimator {
  private phase = 0
  private readonly factor: number

  // A plain field rather than a parameter property: the tests run this file
  // through Node's type stripping, which does not rewrite those.
  constructor(factor = 3) {
    this.factor = factor
  }

  push(input: Float32Array): Float32Array {
    const count = Math.max(0, Math.ceil((input.length - this.phase) / this.factor))
    const output = new Float32Array(count)
    let at = this.phase
    for (let index = 0; index < count; index++, at += this.factor) {
      output[index] = input[at]
    }
    this.phase = at - input.length
    return output
  }
}

/** One float sample as 16-bit PCM, clamped - the same rule as the recorder's. */
export function pcm16(value: number): number {
  const bounded = Math.max(-1, Math.min(1, value))
  return bounded < 0 ? bounded * 0x8000 : bounded * 0x7fff
}

/** Two channels, interleaved the way a WAV holds them: left, right, left, right. */
export function interleave(left: Float32Array, right: Float32Array): Int16Array {
  const length = Math.min(left.length, right.length)
  const frames = new Int16Array(length * 2)
  for (let index = 0; index < length; index++) {
    frames[index * 2] = pcm16(left[index])
    frames[index * 2 + 1] = pcm16(right[index])
  }
  return frames
}
