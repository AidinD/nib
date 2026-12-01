/**
 * Make a two-channel call recording to test the call labelling against, with
 * Windows' own speech voices - see test/e2e/call-voices.steps.mjs.
 *
 *   node scripts/make-call-fixture.mjs <out-dir>
 *
 * Writes `<out-dir>/call.wav` (16 kHz stereo, left the microphone, right the
 * speakers - the recorder's layout) and `<out-dir>/schedule.json`, which says who
 * speaks when. Never committed: the point is a file anyone can make in a minute,
 * not audio in a public repo.
 *
 * Three voices: the owner on the microphone, two people on the far side on the
 * speaker channel, each bleeding into the microphone 20 dB down, as desk speakers
 * do. From the middle of the call on, the owner's own channel goes wrong the way
 * it did on the meeting that started this: the microphone 24 dB down, and the
 * owner's voice on the speaker channel at full level. whisper's channel test
 * hands every one of those lines to the far side; the voice labelling must not.
 *
 * CALL_FIXTURE_BAD_FROM=<turn> moves where the bad stretch starts; 4 puts two
 * thirds of the owner's lines in it, which still has to come out right.
 *
 * Needs Windows with the English desktop voices (David, Zira, Hazel).
 */

import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const out = resolve(process.argv[2] ?? 'call-fixture')
mkdirSync(out, { recursive: true })

const VOICES = { owner: 'Microsoft David Desktop', a: 'Microsoft Zira Desktop', b: 'Microsoft Hazel Desktop' }

// Invented lines, neutral on purpose. Twelve turns; by default the last six are the bad stretch.
const TURNS = [
  ['a', 'Good morning, everyone. Shall we start with the release plan for next week?'],
  ['owner', 'Yes, let us do that. I think the main question is whether the import work is finished in time.'],
  ['b', 'From my side the import is nearly done. I still need to test the larger files before Thursday.'],
  ['owner', 'That sounds fine. Can you tell me when the test results are ready, so I can update the plan?'],
  ['a', 'I can also help with the testing if that makes it faster. I have some time on Wednesday afternoon.'],
  ['owner', 'Great, then the two of you can split the large files between you and report back tomorrow.'],
  ['b', 'Sounds good. One more thing, the documentation is still missing a section about the settings page.'],
  ['owner', 'I will write that section myself today. It should not take more than an hour or so to finish.'],
  ['a', 'Perfect. And what about the meeting with the customer, is that still planned for Friday morning?'],
  ['owner', 'Yes, Friday at ten. I will send the agenda this evening, together with the notes from today.'],
  ['b', 'Then I think we are done for now. Thank you both, and talk to you again tomorrow at the same time.'],
  ['owner', 'Thank you, and have a good day. Remember to send me the test results as soon as they are in.']
]
const BAD_FROM = Number(process.env.CALL_FIXTURE_BAD_FROM ?? 6)

// One WAV per turn, 16 kHz mono 16-bit, from System.Speech.
const script = TURNS.map(([who, text], index) => {
  const file = join(out, `turn-${index}.wav`).replace(/'/g, "''")
  return `$s.SelectVoice('${VOICES[who]}'); $s.SetOutputToWaveFile('${file}', $f); $s.Speak('${text.replace(/'/g, "''")}');`
}).join(' ')
execFileSync(
  'powershell',
  [
    '-NoProfile',
    '-Command',
    `Add-Type -AssemblyName System.Speech; $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; ` +
      `$f = New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono); ` +
      `${script} $s.SetOutputToNull()`
  ],
  { stdio: 'inherit' }
)

/** The samples of a mono 16-bit WAV, found by its data chunk. */
function samplesOf(path) {
  const buffer = readFileSync(path)
  let at = 12
  while (at + 8 <= buffer.length) {
    const id = buffer.toString('ascii', at, at + 4)
    const size = buffer.readUInt32LE(at + 4)
    if (id === 'data') {
      const values = new Float32Array(size / 2)
      for (let i = 0; i < values.length; i += 1) {
        values[i] = buffer.readInt16LE(at + 8 + i * 2) / 32768
      }
      return values
    }
    at += 8 + size + (size % 2)
  }
  throw new Error(`no data in ${path}`)
}

const RATE = 16000
const GAP = Math.round(0.8 * RATE)
const db = (value) => 10 ** (value / 20)
const pieces = TURNS.map((_, index) => samplesOf(join(out, `turn-${index}.wav`)))
const total = pieces.reduce((sum, piece) => sum + piece.length + GAP, GAP)
const mic = new Float32Array(total)
const sys = new Float32Array(total)
const schedule = []
let cursor = GAP
TURNS.forEach(([who], index) => {
  const piece = pieces[index]
  const bad = who === 'owner' && index >= BAD_FROM
  const [micGain, sysGain] = who === 'owner' ? (bad ? [db(-24), 1] : [1, 0]) : [db(-20), 1]
  for (let i = 0; i < piece.length; i += 1) {
    mic[cursor + i] += piece[i] * micGain
    sys[cursor + i] += piece[i] * sysGain
  }
  schedule.push({ who, from: cursor / RATE, to: (cursor + piece.length) / RATE, bad })
  cursor += piece.length + GAP
})

// A quiet floor on both channels, so silence is not digital zero.
const buffer = Buffer.alloc(44 + total * 4)
for (let i = 0; i < total; i += 1) {
  const noise = () => (Math.random() - 0.5) * 0.0006
  buffer.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round((mic[i] + noise()) * 32767))), 44 + i * 4)
  buffer.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round((sys[i] + noise()) * 32767))), 46 + i * 4)
}
buffer.write('RIFF', 0, 'ascii')
buffer.writeUInt32LE(36 + total * 4, 4)
buffer.write('WAVEfmt ', 8, 'ascii')
buffer.writeUInt32LE(16, 16)
buffer.writeUInt16LE(1, 20)
buffer.writeUInt16LE(2, 22)
buffer.writeUInt32LE(RATE, 24)
buffer.writeUInt32LE(RATE * 4, 28)
buffer.writeUInt16LE(4, 32)
buffer.writeUInt16LE(16, 34)
buffer.write('data', 36, 'ascii')
buffer.writeUInt32LE(total * 4, 40)
writeFileSync(join(out, 'call.wav'), buffer)
writeFileSync(join(out, 'schedule.json'), JSON.stringify({ seconds: Math.round(total / RATE), turns: schedule }, null, 1))
console.log(`wrote ${join(out, 'call.wav')}: ${Math.round(total / RATE)}s, ${TURNS.length} turns, bad stretch from turn ${BAD_FROM}`)
