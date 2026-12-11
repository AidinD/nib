import DOMPurify from 'dompurify'
import type { AlertMeta, Category, NibIndex, NoteMeta } from '@shared/types'
import { NEXT_TIME, NEXT_TIME_PROMPT, isNextTimeHeading } from '../../../shared/next-time.ts'

/**
 * Ids are used as filenames, so they stay inside the character class the storage
 * layer allows: letters, digits, dash, underscore.
 */
export function newId(prefix: string): string {
  const random = crypto.getRandomValues(new Uint8Array(8))
  const suffix = Array.from(random, (byte) => byte.toString(16).padStart(2, '0')).join('')
  return `${prefix}-${suffix}`
}

/**
 * What a note body may contain once it comes back from the clipboard or from
 * disk.
 *
 * Pasting from a browser drags in scripts, event handlers, styles and remote
 * images. Notes are local, but a note file is also something an external tool or
 * a synced folder can write, so the body is sanitised on the way in AND on the
 * way out rather than trusted because "we wrote it".
 */
const PURIFY_CONFIG = {
  ALLOWED_TAGS: [
    'p', 'br', 'div', 'span',
    'h1', 'h2', 'h3', 'h4',
    'strong', 'b', 'em', 'i', 'u', 's', 'strike', 'code', 'pre', 'mark',
    'ul', 'ol', 'li', 'blockquote', 'hr',
    // A transcript is folded away by default - a 9000-word wall above the
    // summary is a note you stop opening. `details` does it natively, with a
    // keyboard and a screen reader, which a div and a click handler do not.
    'details', 'summary',
    'a', 'img',
    'table', 'thead', 'tbody', 'tr', 'th', 'td'
  ],
  /*
   * No `class`.
   *
   * Nothing in a note needs one: the drawing block's class is put back on load by
   * `applyCanvasBlocks`, from the `data-canvas` that identifies it. Allowing them
   * meant every paste imported another app's CSS hooks - the 1-1 template came in
   * carrying `mat-mdc-menu-trigger` and `ng-star-inserted` - which style nothing
   * here and are pure weight in the file.
   */
  ALLOWED_ATTR: ['href', 'title', 'src', 'alt', 'open'],
  // The custom scheme is how a stored image is referenced; data: is what a paste
  // arrives as before it has been written to the assets folder.
  ALLOWED_URI_REGEXP: /^(?:https?:|mailto:|data:image\/|nib-asset:)/i
}

export function sanitizeHtml(html: string): string {
  return DOMPurify.sanitize(html, PURIFY_CONFIG)
}

// Data attributes are allowed through by DOMPurify's own default, which is what
// `data-w`, `data-canvas`, `data-alert` and `data-alert-id` all rely on.

/**
 * An image's size lives in `data-w` and is applied as an inline style when the
 * note is loaded.
 *
 * The obvious ways to store it both fail. `style` is not on the allowed list, on
 * purpose - allowing arbitrary CSS in from a paste is exactly what a sanitiser is
 * for. And a plain `width` attribute was tried and does not survive this config
 * either: the size was set, looked right, and was gone after a reload. Data
 * attributes do survive, so the size is stored as one and turned back into a
 * width here, in the one place that runs after every load.
 */
export function applyImageWidths(root: HTMLElement): void {
  for (const image of root.querySelectorAll('img')) {
    const stored = Number(image.dataset.w)
    if (Number.isFinite(stored) && stored > 0) {
      image.style.width = `${stored}px`
    }
  }
}

/**
 * Make the canvas blocks in a note body uneditable.
 *
 * `contenteditable` is not an allowed attribute - it is exactly the kind of thing
 * a paste should not be able to smuggle in - so, like an image's width, it is
 * re-applied after every load instead of being stored.
 */
/**
 * A recording's block in the document.
 *
 * The same shape as a drawing block: identified by a data attribute, not by a
 * class, so what it IS survives the sanitiser and how it LOOKS is put back on
 * load. `data-recording` holds the file path, `data-seconds` its length, and
 * `data-state` where it is in the journey from audio to transcript - where
 * `transcribed` no longer means the audio is gone. `lost` is what says that.
 *
 * Not editable, because it is a control rather than prose - and its text is
 * rebuilt here on every load, so a half-deleted label cannot survive in a note.
 */
export function applyRecordingBlocks(root: HTMLElement): void {
  for (const block of root.querySelectorAll<HTMLElement>('[data-recording]')) {
    block.contentEditable = 'false'
    block.classList.add('recording-block')
    const seconds = Number(block.dataset.seconds ?? 0)
    const minutes = Math.floor(seconds / 60)
    const state = block.dataset.state ?? 'recorded'
    if (state === 'failed') {
      // Its text is the reason it failed, written when it happened. Rebuilding it
      // here would replace the one useful thing on the block with a label.
      continue
    }
    const length = `${minutes}:${String(seconds % 60).padStart(2, '0')}`
    const language = block.dataset.language === 'en' ? 'English' : 'Svenska'
    /*
     * A recording brought in from a phone says so, and says what became of its
     * voices: told apart, and how many - or not, and why. The why is the part
     * a person can act on ("the voice models are not installed"), and the part
     * that stops an unlabelled transcript reading as one speaker.
     */
    const imported = block.dataset.source === 'import'
    // A saved listening buffer is an ordinary recording that says where it came
    // from, so a block of an hour nobody pressed Record for is not a mystery.
    const kind = imported ? 'Imported recording' : block.dataset.source === 'listening' ? 'Saved listening' : 'Recording'
    // Bookmarks, until the transcript exists to show them on its lines.
    const marks = (block.dataset.bookmarks ?? '').split(',').filter((at) => at.trim().length > 0).length
    const bookmarked = marks === 0 ? '' : ` · ${marks} ${marks === 1 ? 'bookmark' : 'bookmarks'}`
    const voiceCount = Number(block.dataset.voices ?? '')
    const voices =
      !imported || block.dataset.voices === undefined
        ? ''
        : voiceCount >= 2
          ? ` · ${voiceCount} voices, click a name to rename it`
          : ` · speakers not told apart: ${block.dataset.voicesWhy ?? 'no reason given'}`
    /*
     * A call whose voices could not be used says so, and why, on the block: its
     * lines are labelled by which channel was louder, the way they were before
     * calls were labelled by voice, and a reader comparing two transcripts should
     * not have to open a log to learn which kind this is.
     */
    const call =
      imported || (block.dataset.callWhy ?? '').length === 0
        ? ''
        : ` · labelled by channel only: ${block.dataset.callWhy}`

    /*
     * The offer to cut, when the file says the call ended before the recording did.
     *
     * Written here rather than at the moment it is found, so it survives a save
     * and a reload like every other thing about a block: `data-call-end` is the
     * fact, this is only how it looks. It is an offer on both a raw recording and
     * a transcribed one - discovering the mistake after reading the transcript is
     * if anything the likelier way round.
     */
    const offerTrim = (): void => {
      const endsAt = Number(block.dataset.callEnd ?? '')
      if (!Number.isFinite(endsAt) || endsAt <= 0 || endsAt >= seconds) {
        return
      }
      const trim = document.createElement('span')
      trim.dataset.trim = String(endsAt)
      trim.textContent = `the call ends at ${clock(endsAt)} · trim the rest`
      block.append(document.createTextNode(' · '), trim)
    }

    /*
     * The offer to give this recording to another note.
     *
     * On every state that is not mid-transcription, because the moment you
     * notice is not fixed: sometimes it is the block appearing in the wrong note
     * and sometimes it is reading the transcript a day later. A `working` block
     * is left alone - whisper is holding the file, and the answer lands by path.
     */
    const offerMove = (): void => {
      const move = document.createElement('span')
      move.dataset.moveNote = '1'
      move.textContent = 'move to another note'
      block.append(document.createTextNode(' · '), move)
    }

    /*
     * A transcribed recording keeps its audio, so the block is not a receipt for
     * something finished - it is the two things still worth doing.
     *
     * The audio used to be deleted the moment the words landed in the note. That
     * read as tidy and meant a wrong word was permanent: the first real meeting
     * came back about nine tenths right, with names mangled, and there was
     * nothing left to run again. So the file stays until it is thrown away on
     * purpose, and both offers sit on the block rather than behind a menu.
     */
    if (state === 'transcribed') {
      block.textContent = `${kind} · ${length} · ${language} · transcribed${voices}${call} · the audio is still here · `
      const again = document.createElement('span')
      again.dataset.retranscribe = '1'
      again.textContent = 'transcribe again'
      /*
       * The same again in the other language - for the guess that was wrong.
       * The language is chosen when transcribing, not when recording (see
       * lib/language.ts), so a recording labelled with the last language used
       * can come back as the wrong one, and this is the way out.
       */
      const other = block.dataset.language === 'en' ? 'sv' : 'en'
      const switched = document.createElement('span')
      switched.dataset.retranscribeAs = other
      switched.textContent = `in ${other === 'en' ? 'English' : 'Svenska'}`
      const discard = document.createElement('span')
      discard.dataset.discard = '1'
      discard.textContent = 'discard the audio'
      block.append(
        again,
        document.createTextNode(' '),
        switched,
        document.createTextNode(' · '),
        discard
      )
      offerMove()
      offerTrim()
      continue
    }

    block.textContent =
      state === 'working'
        ? `${kind} · ${length}${bookmarked} · transcribing…`
        : state === 'lost'
          ? // The audio is gone: discarded on purpose, thrown away with its note,
            // or transcribed back when transcribing deleted it. The block stays
            // because it marks where the meeting was, but it no longer offers
            // something it cannot do.
            `${kind} · ${length} · the audio is no longer on disk`
          : `${kind} · ${length}${bookmarked} · `
    /*
     * Before transcribing, the language is a switch on the block: the moment it
     * matters is the click that transcribes, so that is where it is chosen.
     * Recording asks nothing. A click on it flips it and transcribes nothing.
     */
    if (state === 'recorded') {
      const toggle = document.createElement('span')
      toggle.dataset.languageToggle = '1'
      toggle.title = `Transcribe in ${language === 'English' ? 'Svenska' : 'English'} instead`
      toggle.textContent = language
      block.append(toggle, document.createTextNode(' · click to transcribe'))
    }
    if (state === 'recorded' || state === 'lost') {
      offerMove()
    }
    if (state === 'recorded') {
      offerTrim()
    }
  }
}

/**
 * Everything in a note that belongs to one recording, in document order.
 *
 * The block, the transcript that came out of it, and every moment pinned to it -
 * a screenshot pasted at eleven minutes, a line marked while it was being said.
 * That set is not a guess: a mark carries the recording's own path in
 * `data-rec`, so it says which meeting it belongs to in its own markup.
 *
 * Leaving the marks behind would be the quiet kind of wrong. The timestamp on a
 * screenshot is only meaningful beside the recording it counts from, and once
 * the block has gone to another note the label is a number pointing at nothing -
 * `applyTimeMarks` would keep drawing it and a click on it would find no
 * transcript to jump into.
 *
 * A mark's own element can be nested - an image lives inside a paragraph - so
 * what moves is the top-level block holding it. Moving the image alone would
 * leave an empty paragraph behind and put a bare image at the top of the other
 * note.
 *
 * The transcript is the next `[data-transcript]` after the block and before any
 * later recording, rather than the block's next sibling: a real note had an
 * empty paragraph between the two, left over from an older place-to-type, and a
 * sibling check would have moved a meeting without its words.
 */
export function recordingParts(root: HTMLElement, block: HTMLElement): HTMLElement[] {
  const parts: HTMLElement[] = [block]
  const path = block.dataset.recording ?? ''

  const blocks = Array.from(root.children) as HTMLElement[]
  const from = blocks.indexOf(block)
  if (from >= 0) {
    for (let at = from + 1; at < blocks.length; at += 1) {
      const kind = blockKind(blocks[at])
      if (kind === 'recording') {
        break
      }
      if (kind === 'transcript') {
        parts.push(blocks[at])
        break
      }
    }
  }

  if (path.length > 0) {
    for (const mark of root.querySelectorAll<HTMLElement>('[data-rec]')) {
      if (mark.dataset.rec !== path) {
        continue
      }
      const top = blocks.find((child) => child === mark || child.contains(mark))
      if (top !== undefined && !parts.includes(top)) {
        parts.push(top)
      }
    }
  }

  // Document order, so what arrives in the other note reads the way it read here.
  return parts.sort((left, right) => blocks.indexOf(left) - blocks.indexOf(right))
}

/**
 * Put a moved recording into another note's stored HTML.
 *
 * The target is almost never the note on screen - that is the entire point of
 * moving it - so this works on the stored string the way `withTranscript` does,
 * against a detached copy, and nothing about the result depends on which note
 * the editor happens to be showing.
 *
 * The recording block goes where `placeRecording` puts one: the top, under a
 * summary, after any recording already there. Everything that came with it
 * follows immediately, which keeps a transcript with its own block - the pairing
 * that decides which meeting a screenshot was taken in.
 */
export function withMovedRecording(html: string, moved: string): { html: string } {
  const root = document.createElement('div')
  root.innerHTML = sanitizeHtml(html)

  const holder = document.createElement('div')
  holder.innerHTML = sanitizeHtml(moved)
  const parts = Array.from(holder.children)
  if (parts.length === 0) {
    return { html: sanitizeHtml(root.innerHTML) }
  }

  const first = parts[0] as HTMLElement
  const last = placeRecording(root, first)
  let after: Element = first
  for (const part of parts.slice(1)) {
    after.after(part)
    after = part
  }
  /*
   * Somewhere to type, when what arrived is now the end of the note.
   *
   * The same paragraph `insertRecordingBlock` appends for the same reason, and
   * it matters more here: the note you move a meeting into is often one you made
   * a moment ago and never typed in, so without this it opens as a block you
   * cannot put the caret after.
   */
  if (last) {
    const room = document.createElement('p')
    room.appendChild(document.createElement('br'))
    after.after(room)
  }
  return { html: sanitizeHtml(root.innerHTML) }
}

/**
 * What a move actually took, written out rather than counted.
 *
 * "and 2 more" is not a receipt - two more of what, and would you have noticed
 * if it had said one? The transcript and the marked moments are the two things
 * somebody would go and check for, so they are the two things it names.
 */
export function movedLine(moved: { transcript: boolean; marks: number }): string {
  const parts = ['Inspelningen']
  if (moved.transcript) {
    parts.push('transkriptet')
  }
  if (moved.marks === 1) {
    parts.push('ett markerat ögonblick')
  } else if (moved.marks > 1) {
    parts.push(`${moved.marks} markerade ögonblick`)
  }
  const last = parts.pop() as string
  return `${parts.length === 0 ? last : `${parts.join(', ')} och ${last}`} flyttades`
}

/**
 * Mark every recording in a note as having lost its audio, and say which files.
 *
 * The other half of discarding from a card rather than from inside the note:
 * the note is very often not the one on screen - that is the point of a
 * housekeeping list - so this works on the stored string, and the caller deletes
 * the files it names.
 *
 * The BLOCK stays, and that is deliberate. It marks where the meeting was and
 * what length it ran to, and a note whose recording simply vanished reads as a
 * note that lost something rather than one you tidied. `lost` is a state the
 * block already knows how to draw.
 */
export function withoutAudio(html: string): { html: string; paths: string[] } {
  const root = document.createElement('div')
  root.innerHTML = sanitizeHtml(html)
  const paths: string[] = []
  for (const block of root.querySelectorAll<HTMLElement>('[data-recording]')) {
    const path = block.dataset.recording ?? ''
    // `working` is a transcription in flight, holding the file open. Whisper
    // would fail on a file deleted under it and the block would say `failed`
    // about something nobody did wrong.
    if (path.length === 0 || block.dataset.state === 'working' || block.dataset.state === 'lost') {
      continue
    }
    paths.push(path)
    block.dataset.state = 'lost'
  }
  applyRecordingBlocks(root)
  return { html: sanitizeHtml(root.innerHTML), paths }
}

/**
 * Take a recording, and everything that belonged to it, out of a note's HTML.
 *
 * The other half of `withMovedRecording`, for the case where the note it is
 * leaving is no longer the one on screen - the write to the other note took a
 * moment, and reading a different note meanwhile is the ordinary thing to do
 * rather than an edge.
 *
 * Found by path rather than by identity, for the same reason `withTranscript`
 * does: the block in the stored string is not the node that was clicked.
 */
export function withoutRecording(html: string, path: string): { html: string } {
  const root = document.createElement('div')
  root.innerHTML = sanitizeHtml(html)
  const block = Array.from(root.querySelectorAll<HTMLElement>('[data-recording]')).find(
    (candidate) => candidate.dataset.recording === path
  )
  if (block === undefined) {
    return { html: sanitizeHtml(root.innerHTML) }
  }
  for (const part of recordingParts(root, block)) {
    part.remove()
  }
  applyTimeMarks(root)
  return { html: sanitizeHtml(root.innerHTML) }
}

/**
 * Put the delete control back on every transcript.
 *
 * Done on load rather than only at insertion, because transcripts written before
 * the control existed have none - and a feature that only reaches notes made
 * after it shipped is a feature half the notebook does not have. It is also how
 * the control survives someone editing the summary line by hand.
 */
export function applyTranscriptBlocks(root: HTMLElement): void {
  for (const block of root.querySelectorAll<HTMLElement>('[data-transcript]')) {
    /*
     * The transcript is not editable text, and saying so is what keeps it.
     *
     * It was left editable, so an ordinary Backspace with the caret at the edge
     * of it emptied the block instead of removing it - leaving the summary line
     * still claiming "8 avsnitt" over nothing, and the words gone from disk at
     * the next save. Chromium will not delete a `details` element (see the drop
     * handler), so it deletes the inside, which is the worst of the two.
     *
     * Non-editable matches the drawing and recording blocks, still selects and
     * copies, still folds, and leaves the cross as the one way to remove it.
     */
    block.contentEditable = 'false'
    const line = block.querySelector('summary')
    if (line === null) {
      continue
    }
    const already = line.querySelector<HTMLElement>('[data-drop]')
    if (already !== null) {
      // An earlier edit could empty the cross without removing the span - the
      // browser leaves a `<br>` behind. Put the character back rather than
      // leaving a control that is there but invisible.
      if ((already.textContent ?? '').trim().length === 0) {
        already.textContent = '×'
      }
      continue
    }
    const drop = document.createElement('span')
    drop.dataset.drop = 'transcript'
    drop.title = 'Ta bort transkriptet'
    drop.textContent = '×'
    line.appendChild(drop)
  }
}

/** What one of a note's top-level children is, as far as placement cares. */
export type BlockKind = 'summary' | 'recording' | 'transcript' | 'other'

/**
 * Where a finished recording's block belongs among a note's top-level children.
 *
 * It used to belong at the very end, and the reason was sound as far as it went:
 * the caret is wherever you were typing during the meeting, so inserting at the
 * caret would drop a block into the middle of a sentence. The end is not where it
 * belongs though - it is only where the last thing that happened lands. A meeting
 * marked with nine screenshots put the recording, its controls and a
 * half-hour transcript below all nine, so opening the note meant scrolling past
 * every image to reach the thing the note is about.
 *
 * So: the top, under a summary if there is one. The summary is an account of the
 * meeting and the transcript is the meeting, and that is the order to read them
 * in. It costs one line rather than a wall, because the transcript is folded.
 *
 * The exception, and the reason this is a function rather than "index 0": a
 * SECOND recording goes after the first, not above it. Document order is what
 * pairs a transcript with its own recording block, and what tells the summary
 * which half of the conversation came first - so recorded order and document
 * order have to stay the same thing. That also leaves an older note, whose
 * recording is still at the bottom, working exactly as it did.
 *
 * "After the first" means after the last recording OR transcript, whichever
 * comes later, and not "after the block, or two on if a transcript follows it".
 * The first version was the second thing, and a real note showed why it is
 * wrong: the block and its transcript are not always neighbours. A half-hour
 * meeting had `<div data-recording><p></p><details data-transcript>` - an empty
 * paragraph in between, left over from the place-to-type this used to append -
 * so the next recording would have gone into that gap, between a block and its
 * own transcript. On screen that is a blank line. To `transcriptsWithMarks` it
 * is the transcript now being preceded by the WRONG recording, which files every
 * screenshot under the wrong meeting.
 */
export function recordingInsertAt(kinds: BlockKind[]): number {
  const last = Math.max(kinds.lastIndexOf('recording'), kinds.lastIndexOf('transcript'))
  if (last >= 0) {
    return last + 1
  }
  const summary = kinds.indexOf('summary')
  return summary >= 0 ? summary + 1 : 0
}

/**
 * Which kind a top-level child is.
 *
 * `closest` is not enough and neither is a plain attribute check: a transcript
 * read back from disk arrives wrapped in a paragraph, so the child that
 * represents it is a `p` that CONTAINS the `details`. Asking about the subtree is
 * what makes a reloaded note sort the same as a freshly recorded one.
 */
export function blockKind(child: {
  dataset: DOMStringMap
  querySelector: (selector: string) => unknown
}): BlockKind {
  for (const kind of ['summary', 'recording', 'transcript'] as const) {
    if (kind in child.dataset || child.querySelector(`[data-${kind}]`) !== null) {
      return kind
    }
  }
  return 'other'
}

/**
 * Put a recording's block where it belongs, and answer whether it landed last.
 *
 * The caller needs to know: an empty paragraph after the block is a place to
 * type when there is nothing below it, and a blank line pushed into the middle of
 * a note when there is.
 */
export function placeRecording(root: HTMLElement, block: HTMLElement): boolean {
  // `children` is typed as plain `Element`, which has no `dataset`. Everything a
  // note body holds is HTML - the sanitiser's allow-list is all HTML tags.
  const children = Array.from(root.children) as HTMLElement[]
  const before = children[recordingInsertAt(children.map((child) => blockKind(child)))] ?? null
  root.insertBefore(block, before)
  return before === null
}

/**
 * Write the label on the summary's flag-all control, and keep it honest.
 *
 * It says what the next click will do, which depends on the lines above it: with
 * anything unflagged it offers to flag them, and once they all carry a flag it
 * offers to take them off again. Recomputed on load and after every click, so a
 * note reopened tomorrow does not offer to flag what is already flagged.
 *
 * A summary with no action lines left - they can be deleted like any other line -
 * loses the control rather than keeping a button that acts on nothing.
 */
export function applySummaryBlocks(root: HTMLElement): void {
  /*
   * A wrapper with no summary left in it is not a summary.
   *
   * The block is ordinary editable text - you must be able to fix a sentence the
   * model got wrong - so its contents can be deleted, and deleting them leaves
   * the `div` behind. It draws a rule under itself to mark where the machine
   * stopped writing, so an empty one is a line across the note that cannot be
   * removed: it is a border, not a character, and there is nothing to put the
   * caret on. Worse, Chromium answers a deletion that empties a block by pulling
   * the NEXT block into it, so the note's own first heading ended up inside a
   * wrapper it had nothing to do with.
   *
   * Recognised by the signature and the action lines, both of which every
   * generated summary has and neither of which anyone types by hand. Unwrapped
   * rather than removed: whatever is in there is the note's now.
   */
  for (const section of Array.from(root.querySelectorAll<HTMLElement>('[data-summary]'))) {
    if (
      section.querySelector('[data-provenance]') !== null ||
      section.querySelector('p[data-action]') !== null
    ) {
      continue
    }
    const parent = section.parentNode
    if (parent === null) {
      continue
    }
    while (section.firstChild !== null) {
      parent.insertBefore(section.firstChild, section)
    }
    section.remove()
  }

  /*
   * Give the control to summaries written before every summary got one.
   *
   * A meeting summary used to flag its own action points and had no control,
   * because there was nothing left to flag. Now that nothing flags itself, those
   * notes are the ones that most need it: their lines are all flagged, and the
   * control is what offers to take the flags off. Their flags are left exactly as
   * they are - promoting was the summary's mistake, and unflagging what somebody
   * has since acted on would be this one.
   *
   * Placed after the last action line rather than at the end of the section, so
   * it sits under the list it acts on and not below the signature.
   */
  for (const section of root.querySelectorAll<HTMLElement>('[data-summary]')) {
    if (section.querySelector('[data-flag-all]') !== null) {
      continue
    }
    const lines = section.querySelectorAll<HTMLElement>('p[data-action]')
    if (lines.length === 0) {
      continue
    }
    const control = document.createElement('p')
    control.dataset.flagAll = '1'
    lines[lines.length - 1].after(control)
  }

  for (const control of root.querySelectorAll<HTMLElement>('[data-flag-all]')) {
    const section = control.closest<HTMLElement>('[data-summary]')
    const lines =
      section === null ? [] : Array.from(section.querySelectorAll<HTMLElement>('p[data-action]'))
    if (lines.length === 0) {
      control.remove()
      continue
    }
    control.contentEditable = 'false'
    const unflagged = lines.filter((line) => line.dataset.alert === undefined)
    control.dataset.flagAll = unflagged.length > 0 ? '1' : 'undo'
    control.textContent =
      unflagged.length === 0
        ? 'Ta bort flaggorna'
        : unflagged.length === 1 && lines.length === 1
          ? 'Flagga som åtgärdspunkt'
          : `Flagga alla ${unflagged.length} som åtgärdspunkter`
  }
}

export function applyCanvasBlocks(root: HTMLElement): void {
  for (const block of root.querySelectorAll('[data-canvas]')) {
    ;(block as HTMLElement).contentEditable = 'false'
    // The class is not stored - see ALLOWED_ATTR. `data-canvas` is what makes
    // this a drawing block; the class is only how it is painted.
    block.classList.add('canvas-block')
  }
}

/*
 * ---------- columns ----------
 *
 * A row of two or three columns, holding ordinary blocks.
 *
 * A BLOCK in the document rather than a setting on the note. "This note is in
 * three columns" would put the whole body in them - every heading, every
 * paragraph typed six months later - and the thing actually wanted is one row of
 * side-by-side lists with prose above and below it. A block also composes: a note
 * that IS three columns is a note whose first block is a row.
 *
 * Independent cells, not CSS `column-count`. Flowing columns move their own
 * content: the line you put under "Finished" climbs into the next column as the
 * one above it grows, which is the opposite of what a column of a note is for.
 *
 * Marked with `data-cols` on the row and `data-col` on each cell, since data
 * attributes are what survive the sanitiser - see `applyImageWidths` - and
 * addressed in the stylesheet by those attributes rather than by a class, so a
 * row lays out the same in a sticky window with no JavaScript putting anything
 * back.
 */

/**
 * How many columns a row may have.
 *
 * Two or three. The editor's own measure tops out at 1000px, so a fourth cell is
 * about 30 characters wide - narrower than the text it would hold.
 */
export const COLS_MIN = 2
export const COLS_MAX = 3

/** The cells of a row, in document order. */
export function columnCells(row: HTMLElement): HTMLElement[] {
  return Array.from(row.children).filter(
    (child): child is HTMLElement => child instanceof HTMLElement && 'col' in child.dataset
  )
}

/** An empty paragraph: the smallest thing a caret can sit in. */
function emptyLine(): HTMLElement {
  const paragraph = document.createElement('p')
  paragraph.appendChild(document.createElement('br'))
  return paragraph
}

/**
 * A line with nothing in it.
 *
 * What "nothing" means here is nothing a reader would miss: an empty paragraph,
 * or one holding only the `br` that gives an empty paragraph its height. A
 * paragraph holding an image is not empty even though its text is.
 */
export function isBlankLine(node: Node): boolean {
  return (
    node instanceof HTMLElement &&
    node.tagName === 'P' &&
    (node.textContent ?? '').trim().length === 0 &&
    node.querySelector('img') === null
  )
}

/** One empty column. */
export function columnCell(): HTMLElement {
  const cell = document.createElement('div')
  // No value: the attribute IS the marker, and a number in it would be a second
  // copy of the cell's own position - one more thing that can disagree with the
  // document once a column is taken away.
  cell.dataset.col = ''
  cell.appendChild(emptyLine())
  return cell
}

/** A fresh row of `count` empty columns. */
export function columnsRow(count: number): HTMLElement {
  const columns = Math.min(Math.max(count, COLS_MIN), COLS_MAX)
  const row = document.createElement('div')
  row.dataset.cols = String(columns)
  for (let index = 0; index < columns; index += 1) {
    row.appendChild(columnCell())
  }
  return row
}

/**
 * What to do with a row that has `cells` cells.
 *
 * The count in `data-cols` is what the stylesheet lays out, and the cells are
 * what the text is actually in - so the cells are believed and the count is
 * corrected to them, never the other way round. A row left with fewer than two
 * cells is not a row any more and is taken apart; extra cells past the third are
 * kept and wrap onto a second line, because losing one would lose what is
 * written in it.
 *
 * Neither case can be produced by typing. Both can arrive from a note file
 * written by something else, which is the only reason this is a repair and not an
 * assertion.
 */
export function columnFix(cells: number): { unwrap: boolean; cols: number } {
  if (cells < COLS_MIN) {
    return { unwrap: true, cols: 0 }
  }
  return { unwrap: false, cols: Math.min(cells, COLS_MAX) }
}

/**
 * Take a row apart, leaving everything written in it behind as ordinary blocks.
 *
 * Column by column, in order, which is the order the text reads in everywhere
 * else already - the preview, the word count, the summariser and the action
 * points all walk the document. Empty lines are dropped, or removing a row of
 * three half-filled columns would leave a stack of blank paragraphs behind it.
 */
export function unwrapColumns(row: HTMLElement): HTMLElement | null {
  const blocks: ChildNode[] = []
  for (const child of Array.from(row.childNodes)) {
    const cell = child instanceof HTMLElement && 'col' in child.dataset ? child : null
    for (const node of cell === null ? [child] : Array.from(cell.childNodes)) {
      if (isBlankLine(node)) {
        continue
      }
      blocks.push(node)
    }
  }
  if (blocks.length === 0) {
    blocks.push(emptyLine())
  }
  const first = blocks[0]
  row.replaceWith(...blocks)
  return first instanceof HTMLElement ? first : null
}

/**
 * Put the column rows in a note body back in order after a load.
 *
 * Only repairs, because the layout itself needs no help: `data-cols` and
 * `data-col` come off disk intact and the stylesheet works from them. What can
 * arrive wrong is a row whose count no longer matches its cells, and a cell with
 * nothing in it at all - which in a contenteditable is a cell you cannot put the
 * caret into, so the column would be unreachable rather than empty.
 */
export function applyColumnBlocks(root: HTMLElement): void {
  for (const row of Array.from(root.querySelectorAll<HTMLElement>('[data-cols]'))) {
    const cells = columnCells(row)
    const fix = columnFix(cells.length)
    if (fix.unwrap) {
      unwrapColumns(row)
      continue
    }
    if (row.dataset.cols !== String(fix.cols)) {
      row.dataset.cols = String(fix.cols)
    }
    for (const cell of cells) {
      if (cell.childNodes.length === 0) {
        cell.appendChild(emptyLine())
      }
    }
  }
  tidyColumnCells(root)
}

/**
 * Run one of Chromium's list commands with every column fenced off.
 *
 * `insertUnorderedList` and `insertOrderedList` join the new list to a list that
 * sits right before or after it - and Chromium decides "right before" by where
 * the caret can go, not by the document's structure. A bullet made on the first
 * line of the right-hand column, with the left-hand column ending in a list, was
 * joined onto the end of THAT list, and the emptied right-hand cell was deleted
 * with it: the row lost a column and the line jumped to the other side. Reported
 * from use, and measured in the running app for the typed `- `, the Bullets
 * button, on an empty line and on one with text.
 *
 * So for the length of the command each cell starts and ends with an empty line
 * of its own, which is not a list and so has nothing to join; the fences are
 * taken away again afterwards. A column is a hard edge for every list command
 * that goes through here, which is every list command the editor issues.
 */
export function listCommand(root: HTMLElement, command: 'insertUnorderedList' | 'insertOrderedList'): void {
  const fences: HTMLElement[] = []
  for (const cell of Array.from(root.querySelectorAll<HTMLElement>('[data-col]'))) {
    for (const end of ['start', 'end'] as const) {
      const fence = emptyLine()
      fence.dataset.fence = ''
      if (end === 'start') {
        cell.prepend(fence)
      } else {
        cell.append(fence)
      }
      fences.push(fence)
    }
  }
  try {
    document.execCommand(command)
  } finally {
    for (const fence of root.querySelectorAll<HTMLElement>('[data-fence]')) {
      // A fence the command wrote into is somebody's line now: keep it, unmarked.
      if (isBlankLine(fence)) {
        fence.remove()
      } else {
        delete fence.dataset.fence
      }
    }
  }
}

/** What may sit loose in a line - everything else is a block of its own. */
const INLINE_TAGS = new Set([
  'A', 'ABBR', 'B', 'BR', 'CODE', 'EM', 'FONT', 'I', 'IMG', 'KBD', 'MARK', 'S', 'SMALL',
  'SPAN', 'STRIKE', 'STRONG', 'SUB', 'SUP', 'TIME', 'U'
])

function isLoose(node: Node): boolean {
  if (node.nodeType === Node.TEXT_NODE) {
    return (node.textContent ?? '').trim().length > 0
  }
  return node instanceof HTMLElement && INLINE_TAGS.has(node.tagName)
}

/**
 * Put every line in a column inside a block of its own.
 *
 * A cell is a `div`, and Chromium treats a `div` as a line it may write straight
 * into. Turning Bullets off inside a column leaves the text loose in the cell,
 * wrapped in a `span` carrying an inline colour; so does typing with the caret
 * on the cell rather than in one of its lines. Text loose in a cell is not a line
 * to any of the editor: `- ` stays a dash because the shortcut finds no block,
 * the Bullets button wraps the whole cell, and Enter clones the cell itself -
 * which is a new COLUMN, not a new line. Every one of those was measured in the
 * running app before this existed.
 *
 * So a column holds blocks and nothing else, put right after every edit and on
 * load: each run of loose text becomes a paragraph, a `br` between runs is the
 * line break it was, and a `span` that only carried Chromium's inline style is
 * dissolved - the sanitiser would drop the style on the next save anyway.
 *
 * The caret is carried across: moving a text node takes a live selection out
 * of it, and this runs while someone is typing.
 *
 * Returns whether anything moved.
 */
export function tidyColumnCells(root: HTMLElement): boolean {
  const selection = window.getSelection()
  const held =
    selection !== null && selection.rangeCount > 0
      ? {
          anchor: selection.anchorNode,
          anchorOffset: selection.anchorOffset,
          focus: selection.focusNode,
          focusOffset: selection.focusOffset
        }
      : null
  let changed = false

  for (const cell of Array.from(root.querySelectorAll<HTMLElement>('[data-col]'))) {
    let line: HTMLElement | null = null
    for (const node of Array.from(cell.childNodes)) {
      if (node instanceof HTMLElement && node.tagName === 'BR') {
        // A break ends the line it is in; on its own it is an empty line.
        if (line === null) {
          const empty = document.createElement('p')
          cell.insertBefore(empty, node)
          empty.appendChild(node)
        } else {
          node.remove()
        }
        line = null
        changed = true
        continue
      }
      if (!isLoose(node)) {
        // Blank text between blocks stays where it is; anything else is a block.
        if (node.nodeType !== Node.TEXT_NODE) {
          line = null
        }
        continue
      }
      if (line === null) {
        line = document.createElement('p')
        cell.insertBefore(line, node)
      }
      line.appendChild(node)
      changed = true
    }
  }

  if (!changed) {
    return false
  }
  for (const span of Array.from(root.querySelectorAll<HTMLElement>('[data-col] > p > span'))) {
    if (Array.from(span.attributes).every((attribute) => attribute.name === 'style')) {
      span.replaceWith(...Array.from(span.childNodes))
    }
  }
  if (
    held !== null &&
    selection !== null &&
    held.anchor?.isConnected === true &&
    held.focus?.isConnected === true &&
    root.contains(held.anchor)
  ) {
    selection.setBaseAndExtent(held.anchor, held.anchorOffset, held.focus, held.focusOffset)
  }
  return true
}

/**
 * The blocks that have no line of their own at their edge.
 *
 * A paragraph, a heading and a list all end in a place the caret can sit, so
 * there is always a way to get above or below one: press Enter. These do not. A
 * row of columns has lines only INSIDE its cells, a divider and a drawing have
 * none at all - so the boundary between two of them, or between one of them and
 * the top of the note, is a position the caret cannot reach and no keystroke can
 * create.
 *
 * That is not a theoretical gap. A row at the top of a note had nothing above it
 * and no way to make anything; an empty line between a row and a divider, once
 * deleted, could not be typed back, because Enter at the end of the last column
 * makes a line inside the column. Both were reported from real notes.
 *
 * `table` is not here. It has the same shape of problem and no way in yet
 * either - it can only arrive by paste - so listing it would promise a fix that
 * the rest of the editor does not have.
 */
const SOLID_BLOCKS = '[data-cols], [data-canvas], [data-recording], hr'

/** Whether a block is one the caret cannot sit against. */
export function isSolidBlock(node: Element | null): boolean {
  return node !== null && node.matches(SOLID_BLOCKS)
}

/**
 * Put an empty line at a boundary, and hand it back.
 *
 * `before` is the block it goes in front of, or null to put it at the end. This
 * is the way out of every dead end above: a click in the gap and the arrow keys
 * both come here rather than each building a paragraph of their own.
 */
export function insertLine(root: HTMLElement, before: Element | null): HTMLElement {
  const line = emptyLine()
  if (before === null) {
    root.appendChild(line)
  } else {
    root.insertBefore(line, before)
  }
  return line
}

/**
 * Whether there is nothing between the start of `cell` and the caret - or
 * nothing between the caret and the end of it.
 *
 * This is what Backspace and Delete are refused on. Chromium's answer to
 * Backspace at the start of a cell is to merge the cell into whatever comes
 * before it, which takes the column with it: one keystroke at the top of a
 * column and the row is a paragraph. The way out of a row is the Remove button,
 * which keeps every line.
 *
 * An image or a divider counts as something, so the key still deletes those.
 */
export function nothingBeyond(cell: HTMLElement, range: Range, edge: 'start' | 'end'): boolean {
  const probe = document.createRange()
  probe.selectNodeContents(cell)
  if (edge === 'start') {
    probe.setEnd(range.startContainer, range.startOffset)
  } else {
    probe.setStart(range.endContainer, range.endOffset)
  }
  const fragment = probe.cloneContents()
  return (
    (fragment.textContent ?? '').length === 0 &&
    fragment.querySelector('img, hr, [data-canvas], [data-recording]') === null
  )
}

/**
 * Put nested lists where they belong: inside the item they hang off.
 *
 * Chromium's `indent` produces `<ul><li>a</li><ul><li>b</li></ul></ul>` - a list
 * as a direct child of a list, which no HTML parser considers valid and which
 * loses the relationship between the sub-item and its parent. The valid shape is
 * `<ul><li>a<ul><li>b</li></ul></li></ul>`.
 *
 * It renders about the same either way, which is why it is easy to leave - but
 * the note file is the durable artefact here, and it should be something another
 * renderer can read correctly.
 */
/**
 * Make the body's own blocks paragraphs.
 *
 * Chromium's default block for a new line is `div`, and a div is invisible to
 * everything in this app that asks "which line am I on": the alert marker, the
 * markdown shortcuts and Tab all look for a paragraph, a heading, a list item or
 * a quote. Notes typed before the paragraph separator was set carry divs, so they
 * are converted on load rather than left as lines the editor cannot see.
 *
 * A canvas block is a div too, and stays one - it is not a line of text.
 */
/**
 * The data attributes that make a `div` one of this app's own blocks.
 *
 * Add a block type, add it here. Forgetting to is not a cosmetic bug: the wrapper
 * is unwrapped on the next load, the marker is gone, and whatever the block was
 * for silently stops working.
 */
const OWN_BLOCKS = ['canvas', 'summary', 'recording', 'transcript', 'cols', 'col']

export function normaliseBlocks(root: HTMLElement): void {
  /*
   * Wrappers from somewhere else are taken apart.
   *
   * A paste out of a web app arrives wrapped in that app's own layout - the 1-1
   * template pasted into this notebook came as a list buried three `div`s deep,
   * each carrying a stack of classes. Nib has no meaning for a `div` other than a
   * drawing block, and a list inside one is a list that markdown shortcuts, Tab
   * and the alert marker can all still reach - but only once the wrapper is gone.
   *
   * A `div` holding blocks is unwrapped in place; one holding only text becomes a
   * paragraph. Deepest first, so a wrapper full of wrappers comes apart in one
   * pass.
   */
  const wrappers = Array.from(root.querySelectorAll('div')).reverse()
  for (const wrapper of wrappers) {
    /*
     * A `div` this app put there is structure, not imported junk.
     *
     * The unwrapping exists for pasted layout - three levels of someone else's
     * flexbox around a list - and it happily took Nib's own wrappers with it.
     *
     * It cost the same bug twice. The summary block lost its marker, so the next
     * summary would have fed on the last one. Then a recording block lost its
     * marker on the first reload, which turned a meeting waiting to be
     * transcribed into a line of ordinary text and left the audio on disk with
     * nothing pointing at it. Both times the fix was one more name in a list,
     * which is why there is now a list rather than a condition: anything this app
     * marks with one of these attributes is a block, and blocks are not unwrapped.
     */
    if (OWN_BLOCKS.some((attribute) => attribute in (wrapper as HTMLElement).dataset)) {
      continue
    }
    const holdsBlocks = wrapper.querySelector(
      ':scope > p, :scope > ul, :scope > ol, :scope > h1, :scope > h2, :scope > h3, :scope > h4, :scope > blockquote, :scope > pre, :scope > hr, :scope > table, :scope > div'
    )
    if (holdsBlocks !== null) {
      wrapper.replaceWith(...Array.from(wrapper.childNodes))
      continue
    }
    const paragraph = document.createElement('p')
    while (wrapper.firstChild !== null) {
      paragraph.appendChild(wrapper.firstChild)
    }
    wrapper.replaceWith(paragraph)
  }

  /*
   * And a `span` that says nothing is unwrapped too. What made it a span was a
   * class or an inline style, and the sanitiser keeps neither - so it is left
   * doing nothing but breaking the text into pieces, which is enough to stop an
   * inline markdown shortcut from seeing its own pair.
   */
  for (const span of Array.from(root.querySelectorAll('span'))) {
    if (span.attributes.length === 0) {
      span.replaceWith(...Array.from(span.childNodes))
    }
  }

  /*
   * Text sitting directly under the body, in no block at all, is adopted by a
   * paragraph.
   *
   * It happens after a divider - and it is the worst kind of broken, because it
   * looks perfectly normal and nothing works on it: no alert marker, no markdown
   * shortcut, no Tab, since every one of them asks which block the caret is in.
   *
   * Inside a column too, and for the same reason. A cell is where blocks live
   * exactly as the body is, so a line loose in one is loose in the note.
   */
  adoptLooseText(root)
  for (const cell of root.querySelectorAll<HTMLElement>('[data-col]')) {
    adoptLooseText(cell)
  }
}

/** Wrap the bare text nodes directly inside `container` in paragraphs. */
/**
 * The tags that count as a block of their own, rather than as loose content.
 *
 * A name rather than a regex inside the loop, so it can be tested without a DOM
 * - and so the omission that put `details` outside it is visible as a list with
 * something missing rather than as a character class nobody reads.
 */
export function isBlockTag(tagName: string): boolean {
  return /^(P|H1|H2|H3|H4|UL|OL|BLOCKQUOTE|PRE|HR|DIV|TABLE|DETAILS)$/.test(tagName)
}

function adoptLooseText(container: HTMLElement): void {
  let loose: ChildNode[] = []
  const adopt = (): void => {
    if (loose.length === 0) {
      return
    }
    const paragraph = document.createElement('p')
    loose[0].before(paragraph)
    for (const node of loose) {
      paragraph.appendChild(node)
    }
    loose = []
  }
  for (const node of Array.from(container.childNodes)) {
    const isBlock =
      node.nodeType === Node.ELEMENT_NODE &&
      /*
       * DETAILS belongs in that list, and leaving it out had consequences.
       *
       * A transcript is a top-level `details`, and without it the whole thing
       * counted as loose content and was wrapped in a paragraph on every load.
       * `<p><details>` is not valid HTML, so the DOM held a shape the parser
       * will not build - which is why it never reached disk: saving serialises
       * and re-parses, and the parser closes the paragraph in front of the
       * details. The empty paragraph before every transcript in this notebook is
       * the fossil of that.
       *
       * Harmless right up until something read the live DOM and expected the
       * transcript to BE the top-level block it is on disk, which is what moving
       * a recording to another note does.
       */
      isBlockTag((node as Element).tagName)
    if (isBlock) {
      adopt()
      continue
    }
    if (node.nodeType === Node.TEXT_NODE && (node.textContent ?? '').trim().length === 0) {
      continue
    }
    loose.push(node)
  }
  adopt()
}

/** A line's own text nodes, in order - not the ones in a sub-list it holds. */
function ownTextNodes(line: Element): Text[] {
  const nodes: Text[] = []
  const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    const list = node.parentElement?.closest('ul, ol') ?? null
    if (list === null || !line.contains(list)) {
      nodes.push(node as Text)
    }
  }
  return nodes
}

/**
 * Run a list edit with the caret held where it was.
 *
 * Every list command here loses the caret's place, each in its own way.
 * `indent` and `outdent` rebuild the item, text node and all. `insertUnorderedList`
 * merging a line into the list beside it leaves the caret at the START of the
 * line. And `normaliseLists`, run after each of them, moves nodes - a sub-list
 * into its parent item - which takes the caret out of them altogether. The
 * result: after Tab the next Shift+Tab did nothing and typing landed outside the
 * item, and making a checklist of a line just typed sent the next Enter to the
 * wrong end of it.
 *
 * So the place is held as "this many characters into the line", which survives
 * any rebuild. After the edit, the line is the one Chromium left the caret in -
 * it always gets the LINE right, only not the place in it - read before the
 * lists are repaired, while the caret is still somewhere.
 */
export function keepingCaret(root: HTMLElement, edit: () => void): void {
  const offset = caretOffsetInLine(root)
  edit()
  const line = blockAtSelection(root)
  normaliseLists(root)
  if (line !== null && line.isConnected && offset !== null) {
    placeCaretInLine(line, offset)
  }
}

/**
 * Whether the caret is collapsed at the very start of a line: no text before it
 * and nothing else either - a picture or a timestamp in front counts as content,
 * so Backspace there is about that, not about the line.
 */
export function caretAtStartOf(line: HTMLElement): boolean {
  const selection = window.getSelection()
  if (selection === null || selection.rangeCount === 0 || !selection.isCollapsed) {
    return false
  }
  const caret = selection.getRangeAt(0)
  if (!line.contains(caret.startContainer)) {
    return false
  }
  const before = document.createRange()
  before.setStart(line, 0)
  before.setEnd(caret.startContainer, caret.startOffset)
  return (
    before.toString().replace(/\u200b/g, '').length === 0 &&
    before.cloneContents().querySelector('img, hr, [data-at-label], [data-canvas]') === null
  )
}

/** How many characters into its line the caret is, or null outside any line. */
export function caretOffsetInLine(root: HTMLElement): number | null {
  const selection = window.getSelection()
  const line = blockAtSelection(root)
  if (line === null || selection === null || selection.rangeCount === 0) {
    return null
  }
  const range = selection.getRangeAt(0)
  let offset = 0
  for (const node of ownTextNodes(line)) {
    if (node === range.startContainer) {
      return offset + range.startOffset
    }
    if (range.comparePoint(node, 0) >= 0) {
      break
    }
    offset += node.length
  }
  return offset
}

/** Put the caret this many characters into a line - its own text, not a sub-list's. */
export function placeCaretInLine(line: HTMLElement, offset: number): void {
  const selection = window.getSelection()
  if (selection === null) {
    return
  }
  const caret = document.createRange()
  caret.setStart(line, 0)
  let left = offset
  for (const node of ownTextNodes(line)) {
    if (left <= node.length) {
      caret.setStart(node, left)
      break
    }
    left -= node.length
    caret.setStart(node, node.length)
  }
  caret.collapse(true)
  selection.removeAllRanges()
  selection.addRange(caret)
}

export function normaliseLists(root: HTMLElement): void {
  for (const nested of root.querySelectorAll('ul > ul, ul > ol, ol > ul, ol > ol')) {
    const previous = nested.previousElementSibling
    if (previous?.tagName === 'LI') {
      previous.appendChild(nested)
    }
  }

  /*
   * An item inside an item is lifted out to sit after it.
   *
   * Chromium's `outdent` leaves this shape - `<li>Two<ul>...</ul><li></li></li>` -
   * when it takes an item one level out, and it renders as a bullet swallowed by
   * the one above. Notes written before Enter stopped going through `outdent`
   * still contain it, so this heals them on the way in.
   *
   * Whatever follows the stray item inside that parent goes WITH it, as its
   * own sub-list. That is where Chromium puts the items that came after the
   * one taken out - `<li>one<ul>a</ul><li>b</li><ul>c</ul></li>` for Shift+Tab
   * on b - and lifting b alone left c behind under "one", so the line taken
   * out jumped below the one after it: one, a, c, b. Carried along it reads
   * one, a, b, with c under b, which is the order it was written in.
   */
  for (const stray of root.querySelectorAll('li > li')) {
    const following: ChildNode[] = []
    for (let node = stray.nextSibling; node !== null; node = node.nextSibling) {
      following.push(node)
    }
    stray.parentElement?.after(stray)
    stray.append(...following)
  }

  /*
   * A list inside a paragraph is lifted out of it.
   *
   * `insertUnorderedList` on an empty paragraph wraps rather than replaces:
   * `<p><ul><li>...</li></ul></p>`. It looks right on screen and is invalid, so
   * the parser rearranges it the next time the note is read from disk - which is
   * how a note full of bullets came back as one run-together paragraph.
   */
  for (const list of root.querySelectorAll('p > ul, p > ol')) {
    const paragraph = list.parentElement
    if (paragraph === null) {
      continue
    }
    const hasOtherContent = Array.from(paragraph.childNodes).some(
      (node) => node !== list && (node.textContent ?? '').trim().length > 0
    )
    if (hasOtherContent) {
      paragraph.after(list)
    } else {
      paragraph.replaceWith(list)
    }
  }

  tidyTasks(root)
}

/** The stored width of an image, or its natural width when it has none yet. */
export function imageWidth(image: HTMLImageElement): number {
  const stored = Number(image.dataset.w)
  return Number.isFinite(stored) && stored > 0 ? stored : image.naturalWidth
}

/*
 * ---------- checklist items, read as text ----------
 *
 * Here rather than in tasks.ts because this file is the one that reads a note
 * as text, and it stays free of runtime imports so the tests can load it
 * without a bundler. The rest of the checklist lives in tasks.ts.
 */

/**
 * The marker an item gets when the note is read as text.
 *
 * Markdown's own spelling, so anything reading the text - the summary, the
 * external reader - sees a ticked step as ticked without knowing about Nib.
 */
export function taskMarker(state: string | undefined): string {
  return state === 'done' ? '[x] ' : '[ ] '
}

/**
 * Take `data-task` off anything that is not a list item.
 *
 * Shift+Tab on a top-level item, or the Bullets button on one, turns it into a
 * paragraph - and depending on the path, Chromium may carry the item's
 * attributes across. A paragraph with a task state draws nothing, but the text
 * export would still print a box in front of it.
 */
export function tidyTasks(root: HTMLElement): void {
  for (const stray of root.querySelectorAll<HTMLElement>('[data-task]')) {
    if (stray.tagName !== 'LI') {
      delete stray.dataset.task
    }
  }
}

/**
 * Write each task item's marker into its text, for reading the note as text.
 *
 * On a detached copy only - the live document never holds the characters. Each
 * marker goes in as the item's first child, so the flattened line reads
 * `[x] Call the contractor` and a sub-list's items get their own.
 */
export function writeTaskMarkers(root: ParentNode): void {
  for (const item of root.querySelectorAll<HTMLElement>('li[data-task]')) {
    item.prepend(document.createTextNode(taskMarker(item.dataset.task)))
  }
}

/** An element's text with each task's marker in it, read off a copy. */
export function textWithTasks(root: HTMLElement): string {
  const copy = root.cloneNode(true) as HTMLElement
  writeTaskMarkers(copy)
  return copy.textContent ?? ''
}

/**
 * The note body as a detached element, with the drawing blocks taken out.
 *
 * A canvas block carries no text of the author's - its label is drawn by CSS
 * precisely so it cannot leak into a preview, a word count or a search - but an
 * image's alt text inside one would, so the blocks are removed here rather than
 * trusted to be empty.
 */
function bodyElement(html: string, tasks = false): HTMLElement {
  const holder = document.createElement('div')
  holder.innerHTML = sanitizeHtml(html)
  for (const block of holder.querySelectorAll('[data-canvas]')) {
    block.remove()
  }
  if (tasks) {
    writeTaskMarkers(holder)
  }
  /*
   * A break between the blocks, so reading the whole body as text does not run
   * the end of one line into the start of the next.
   *
   * `textContent` puts nothing between `</p>` and `<p>`, which gave
   * "the order can wait.closing the meeting" - one word where there were two.
   * That was invisible while this only fed previews and word counts, and became
   * visible the moment a search started quoting the line it matched.
   *
   * Inserted BESIDE each block rather than inside it: `buildPreview` reads each
   * block's own text and joins them itself, and a separator within a block would
   * turn up in the middle of a preview.
   */
  for (const block of holder.querySelectorAll('p, h1, h2, h3, h4, li, blockquote, pre, tr, div')) {
    block.before(document.createTextNode(' '))
  }
  return holder
}

/**
 * A note's plain text, used for previews, word counts and search.
 *
 * `tasks` writes each checklist item's `[ ]` or `[x]` into the text, for a
 * reader that should know which steps are done - the summary. Off by default:
 * a word count that counts the boxes, or a search that matches `x`, is wrong.
 */
export function htmlToText(html: string, tasks = false): string {
  return (bodyElement(html, tasks).textContent ?? '').replace(/\s+/g, ' ').trim()
}

/**
 * The card preview: the note's block elements joined with a middle dot, as the
 * design spec specifies, rather than the first N characters of a run-on string.
 * Blocks read as separate thoughts that way even at two lines.
 */
export function buildPreview(html: string): string {
  const holder = bodyElement(html)
  const blocks = holder.querySelectorAll('p, h1, h2, h3, h4, li, blockquote, pre')
  const parts: string[] = []
  for (const block of blocks) {
    const text = (block.textContent ?? '').replace(/\s+/g, ' ').trim()
    if (text.length > 0) {
      parts.push(text)
    }
    if (parts.join(' · ').length > 180) {
      break
    }
  }
  const joined = parts.length > 0 ? parts.join(' · ') : htmlToText(html)
  return joined.slice(0, 200)
}

/** Blocks that can carry an alert flag - the ones a thought fits in. */
const ALERT_BLOCKS = 'p, h1, h2, h3, h4, li, blockquote'

/**
 * The action points flagged inside a note body.
 *
 * The flag is `data-alert` on a block, with `data-alert-id` identifying it so a
 * click in the alert strip can jump back to the exact block. Both are data
 * attributes because those are what survive the sanitiser - see
 * `applyImageWidths` for the same lesson learned the hard way.
 */
export function extractAlerts(html: string): AlertMeta[] {
  const holder = bodyElement(html)
  const alerts: AlertMeta[] = []
  for (const block of holder.querySelectorAll(`${ALERT_BLOCKS}`)) {
    const element = block as HTMLElement
    const state = element.dataset.alert
    // '1' is an open action point, 'done' one that has been ticked off but is
    // still marked in the note. Anything else is not an action point at all.
    if (state !== '1' && state !== 'done') {
      continue
    }
    const id = element.dataset.alertId
    if (id === undefined || id.length === 0) {
      continue
    }
    alerts.push({
      id,
      text: (element.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 160),
      done: state === 'done'
    })
  }
  return alerts
}

/**
 * Whether a block is one of a generated summary's own headings.
 *
 * `Sammanfattning`, `Beslut`, `Åtgärdspunkter`, `Frågor modellen hade ställt` - the
 * structure the summary writes, not anything anybody promised. Flagging one puts
 * 160 characters of the summary in the index as an action point, and from there
 * into Tend as a promise nobody made. It happened: the gutter runs the whole
 * height of the document's left margin, so a stray click level with the first
 * heading flagged it, and the three-state cycle turned the attempt to undo it
 * into a green tick.
 *
 * The same reasoning the gutter already applies to a transcript's lines: what was
 * said in a meeting is a record, and what you flag is the action points the
 * summary lifts out of it. The action lines themselves stay flaggable, and so
 * does the summary's prose - only the headings stop being targets.
 */
export function isSummaryHeading(block: {
  tagName: string
  closest: (selector: string) => unknown
}): boolean {
  return /^H[1-4]$/.test(block.tagName) && block.closest('[data-summary]') !== null
}

/** The block a selection sits in, or null when the selection is outside `root`. */
export function blockAtSelection(root: HTMLElement): HTMLElement | null {
  const selection = window.getSelection()
  const anchor = selection?.anchorNode ?? null
  if (anchor === null || !root.contains(anchor)) {
    return null
  }
  const start = anchor instanceof HTMLElement ? anchor : anchor.parentElement
  const block = start?.closest(ALERT_BLOCKS) ?? null
  // `closest` can walk out of the editor entirely; only a block inside it counts.
  return block !== null && root.contains(block) ? (block as HTMLElement) : null
}

/*
 * ---------- colour and highlight ----------
 *
 * A coloured run is `<span data-color="amber">`, a highlighted one
 * `<mark data-tint="amber">`, and the stylesheet turns those attributes into
 * colours. Nothing re-applies anything on load, so a sticky window shows the same
 * colours with no code running over the note - the same reason the column rows are
 * addressed by their attributes.
 *
 * `style` and `class` are not on the sanitiser's allowed list and this feature is
 * not a reason to add them: allowing arbitrary CSS in from a paste is what a
 * sanitiser is for. Which rules out `execCommand('foreColor')` and `hiliteColor`
 * before they are tried - both write an inline style or a `font` element, and
 * every colour set that way is gone after a reload.
 *
 * It also rules out `insertHTML`, which is the interesting one, because that is
 * how every other formatting command in this editor is written and it looks like
 * it should work. It does not: Chromium sanitises the fragment through the paste
 * path, which DISSOLVES a `span` wrapper it reads as stylistic and pushes its
 * computed style down onto the children as inline CSS. Painting a phrase this way
 * produced `<span style="color: var(--amber)">` around one half and a styled
 * `<strong>` around the other, with the data attribute gone - so the words looked
 * right until the next save, where the sanitiser stripped the styles and the
 * colour vanished. Measured in the running app.
 *
 * So the wrappers are built and placed by hand. The cost of that is Chromium's
 * undo stack, which only holds its own commands - hence the one-step undo the
 * editor keeps for a paint, the same way it keeps one for a removed transcript.
 */

/**
 * The colours a word in a note can be given, and the highlighter's tints.
 *
 * Names, not hex. Three reasons, in order of how much they cost to get wrong.
 * A note is the durable artefact here, and `#c8a2ff` in one is a decision frozen
 * into data - the palette can never be adjusted afterwards without editing every
 * note that used it. The app is one dark surface, and a colour chosen from a
 * system picker is as likely to be unreadable on it as not. And a name survives
 * the sanitiser as a data attribute, which is what makes the whole feature
 * possible: `style` is not on the allowed list, on purpose.
 *
 * The names are also in the stylesheet, as `[data-color='amber']` and
 * `[data-tint='amber']`, which is where each one is turned into a colour. Adding
 * one here without adding it there gives a swatch that paints nothing, so a test
 * guards the lists.
 */
export const TEXT_COLORS = ['blue', 'green', 'amber', 'violet', 'red', 'grey'] as const

/**
 * No grey among the tints.
 *
 * A grey wash on a dark surface is not a highlight, it is a slightly different
 * dark surface. Grey text says "less important", which is the reason it earns a
 * place in the other row.
 */
export const HIGHLIGHTS = ['amber', 'green', 'blue', 'violet', 'red'] as const

export type TextColor = (typeof TEXT_COLORS)[number]
export type Highlight = (typeof HIGHLIGHTS)[number]

/** Whether a name is one this app knows how to paint. */
export function isPaintName(kind: 'color' | 'tint', name: string): boolean {
  const known: readonly string[] = kind === 'tint' ? HIGHLIGHTS : TEXT_COLORS
  return known.includes(name)
}

/**
 * An empty wrapper for a painted run, or null for a name this app does not know.
 *
 * The name is checked rather than trusted: a caller that gets it wrong paints
 * nothing, instead of putting an attribute in a note file that no rule will ever
 * match and that nothing will ever report.
 */
export function paintWrapper(kind: 'color' | 'tint', name: string): HTMLElement | null {
  if (!isPaintName(kind, name)) {
    return null
  }
  const wrapper = document.createElement(kind === 'tint' ? 'mark' : 'span')
  if (kind === 'tint') {
    wrapper.dataset.tint = name
  } else {
    wrapper.dataset.color = name
  }
  return wrapper
}

/** Lift an element's children into its place and drop the element. */
export function unwrap(element: Element): void {
  element.replaceWith(...Array.from(element.childNodes))
}

/**
 * Paint a range, and hand back the wrappers put in.
 *
 * One wrapper per line, never one across several. A `span` holding paragraphs is
 * not a thing the parser will keep: the note is stored as HTML and read back by
 * re-parsing it, and `<span><p>a</p></span>` comes back as an empty span followed
 * by the paragraph - so a highlight over two lines would look right until the note
 * was next opened, and then be gone. Clipping the range to each line it touches
 * costs a few lines here and cannot fail that way.
 *
 * Wrappers of the same kind inside the new one are taken off, and one that
 * ENCLOSES it and holds nothing else goes too - so painting a word a second
 * colour replaces it rather than burying it under a colour that never shows.
 */
export function paintRange(
  root: HTMLElement,
  range: Range,
  kind: 'color' | 'tint',
  name: string
): HTMLElement[] {
  if (!isPaintName(kind, name)) {
    return []
  }
  const selector = paintSelector(kind)
  const lines = Array.from(root.querySelectorAll<HTMLElement>(ALERT_BLOCKS)).filter(
    (line) => line.querySelector(ALERT_BLOCKS) === null && range.intersectsNode(line)
  )

  const clips: Range[] = []
  if (lines.length < 2) {
    clips.push(range.cloneRange())
  } else {
    for (const line of lines) {
      const clip = range.cloneRange()
      if (!line.contains(range.startContainer)) {
        clip.setStart(line, 0)
      }
      if (!line.contains(range.endContainer)) {
        clip.setEnd(line, line.childNodes.length)
      }
      if (!clip.collapsed) {
        clips.push(clip)
      }
    }
  }

  const painted: HTMLElement[] = []
  for (const clip of clips) {
    const wrapper = paintWrapper(kind, name)
    if (wrapper === null) {
      continue
    }
    wrapper.appendChild(clip.extractContents())
    if (wrapper.childNodes.length === 0) {
      continue
    }
    for (const inner of Array.from(wrapper.querySelectorAll<HTMLElement>(selector))) {
      unwrap(inner)
    }
    clip.insertNode(wrapper)
    const outer = wrapper.parentElement?.closest<HTMLElement>(selector) ?? null
    if (outer !== null && (outer.textContent ?? '') === (wrapper.textContent ?? '')) {
      unwrap(outer)
    }
    painted.push(wrapper)
  }
  return painted
}

/** What a painted run is wrapped in, so the same paint can be replaced rather than nested. */
export function paintSelector(kind: 'color' | 'tint'): string {
  return kind === 'tint' ? 'mark[data-tint]' : 'span[data-color]'
}

/**
 * The word around a position in a line.
 *
 * What a swatch acts on when nothing is selected. A colour button that does
 * nothing without a selection reads as broken - and the thing wanted is almost
 * always the word the caret is in, which is what clicking into a word and
 * pressing bold does in every other editor.
 *
 * Letters and digits in any language, since the notes are written in two of them,
 * plus the apostrophes and hyphens that sit inside a word rather than between
 * words. `from === to` means the caret was not in a word at all, and the caller
 * does nothing.
 */
export function wordBounds(text: string, at: number): { from: number; to: number } {
  const isWord = (character: string): boolean => /[\p{L}\p{N}_'\u2019-]/u.test(character)
  let from = Math.max(0, Math.min(at, text.length))
  let to = from
  while (from > 0 && isWord(text[from - 1])) {
    from -= 1
  }
  while (to < text.length && isWord(text[to])) {
    to += 1
  }
  return { from, to }
}

/**
 * What the caret is standing in, as far as the toolbar is concerned.
 *
 * Read off the document rather than remembered: the toolbar reflects the note,
 * and a copy of "what is switched on" kept in the editor would be one more thing
 * that can disagree with the text - which is exactly the bug the marks are meant
 * to prevent, where the button says one thing and the line is another.
 */
export interface CaretMarks {
  /** The block's tag name: P, H1, H2, H3, H4, LI, BLOCKQUOTE. Empty outside one. */
  block: string
  /** The nearest list around the caret: UL, OL, or empty. */
  list: string
  /** Whether the caret's list item is a checklist item. */
  task?: boolean
  quoted: boolean
  code: boolean
  /** The name of the colour and of the highlight around the caret, or empty. */
  color: string
  tint: string
  bold: boolean
  italic: boolean
  underline: boolean
  strike: boolean
}

/**
 * Which toolbar buttons the caret's surroundings light up.
 *
 * The ids are the buttons' own - the same strings the slash menu uses - so a
 * button asks one question about a list of names rather than each one knowing how
 * to interrogate the document.
 *
 * `body` is the case worth stating: it means a plain paragraph, so it is NOT lit
 * inside a quote or a list even though the block there is often a paragraph too.
 * The button turns whatever the caret is in into a plain paragraph, and lighting
 * it beside a lit Quote would say the line is both.
 */
export function activeFormats(marks: CaretMarks): string[] {
  const active: string[] = []
  if (marks.block === 'H1' || marks.block === 'H2' || marks.block === 'H3') {
    active.push(marks.block.toLowerCase())
  }
  if (marks.block === 'P' && !marks.quoted && marks.list.length === 0) {
    active.push('body')
  }
  // A checklist item lights Checklist alone: it is in a `ul`, but pressing
  // Bullets there would not leave it as it is.
  if (marks.task === true) {
    active.push('checklist')
  } else if (marks.list === 'UL') {
    active.push('bullets')
  } else if (marks.list === 'OL') {
    active.push('numbers')
  }
  if (marks.quoted) {
    active.push('quote')
  }
  if (marks.code) {
    active.push('code')
  }
  if (marks.color.length > 0) {
    active.push('color')
  }
  if (marks.tint.length > 0) {
    active.push('highlight')
  }
  if (marks.bold) {
    active.push('bold')
  }
  if (marks.italic) {
    active.push('italic')
  }
  if (marks.underline) {
    active.push('underline')
  }
  if (marks.strike) {
    active.push('strike')
  }
  return active
}

/**
 * Read the caret's surroundings out of the document.
 *
 * The inline marks come from the ancestors - a `strong`, an `em` - and not from
 * `queryCommandState`, which answers from the computed style: inside a heading it
 * reports bold, because a heading IS bold, and the B button would then be lit on
 * every heading in the note while pressing it would do something visible. The
 * tags are what the note actually holds.
 *
 * `queryCommandState` is still asked, for one case the tags cannot answer: the
 * moment after B is pressed with nothing selected. Chromium holds that as a
 * pending state with nothing in the document yet, so the button would sit unlit
 * until the first character arrived. It is ignored for bold inside a heading,
 * which is the reading it gets wrong.
 */
export function readCaretMarks(root: HTMLElement): CaretMarks | null {
  const selection = window.getSelection()
  const anchor = selection?.anchorNode ?? null
  if (selection === null || anchor === null || !root.contains(anchor)) {
    return null
  }
  const from = anchor instanceof HTMLElement ? anchor : anchor.parentElement
  const block = blockAtSelection(root)
  const heading = /^H[1-4]$/.test(block?.tagName ?? '')

  /** The nearest ancestor matching `selector`, but never one outside the body. */
  const around = (selector: string): Element | null => {
    const found = from?.closest(selector) ?? null
    return found !== null && root.contains(found) ? found : null
  }
  const pending = (command: string): boolean => {
    if (!selection.isCollapsed) {
      return false
    }
    try {
      return document.queryCommandState(command)
    } catch {
      return false
    }
  }

  return {
    block: block?.tagName ?? '',
    list: around('ul, ol')?.tagName ?? '',
    task: (around('li') as HTMLElement | null)?.dataset.task !== undefined,
    quoted: around('blockquote') !== null,
    code: around('code, pre') !== null,
    color: around('span[data-color]')?.getAttribute('data-color') ?? '',
    tint: around('mark[data-tint]')?.getAttribute('data-tint') ?? '',
    bold: around('strong, b') !== null || (!heading && pending('bold')),
    italic: around('em, i') !== null || pending('italic'),
    underline: around('u') !== null || pending('underline'),
    strike: around('s, strike, del') !== null || pending('strikeThrough')
  }
}

export function wordCount(html: string): number {
  const text = htmlToText(html)
  return text.length === 0 ? 0 : text.split(/\s+/).length
}

export function bodyHasImage(html: string): boolean {
  return /<img\b/i.test(html)
}

export function bodyHasDrawing(html: string): boolean {
  return /data-canvas/i.test(html)
}

/** The first line of a note, used to title an untitled one. */
export function deriveTitle(html: string): string {
  const text = htmlToText(html)
  if (text.length === 0) {
    return ''
  }
  return text.slice(0, 60)
}

const DAY = 86_400_000

/** `today`, `yesterday`, `3 days ago`, `2w ago` - the spec's own vocabulary. */
/**
 * A fixed date, for the thing about a note that never changes.
 *
 * The year is left off when it is this one: "24 Aug" reads faster than
 * "24 Aug 2026" on every card in a list where almost everything is from this
 * year, and the moment it is not this year the year is exactly what you needed.
 */
export function dateStamp(timestamp: number, now = Date.now()): string {
  const date = new Date(timestamp)
  const sameYear = date.getFullYear() === new Date(now).getFullYear()
  return date.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    ...(sameYear ? {} : { year: 'numeric' })
  })
}

/** Whether two timestamps fall on the same calendar day. */
export function sameDay(a: number, b: number): boolean {
  const one = new Date(a)
  const two = new Date(b)
  return (
    one.getFullYear() === two.getFullYear() &&
    one.getMonth() === two.getMonth() &&
    one.getDate() === two.getDate()
  )
}

/**
 * The reference for a note, to paste into a conversation.
 *
 * The note's own id, with the title beside it. The id is what makes it findable
 * - it is the name of the file the body lives in, and what Tend keys its own rows
 * on - and the title is there so the person pasting it can see they copied the
 * right card.
 *
 * Deliberately NOT a new short number. A second identifier for the same note is
 * a second thing that can be out of step with the first, and this notebook has
 * already been bitten by that twice today: a tag mapped by name, and a folder
 * addressed by its path.
 */
export function noteReference(id: string, title: string): string {
  const name = title.trim().length > 0 ? title.trim() : 'Untitled'
  return `nib:${id} "${name}"`
}

export function relativeTime(timestamp: number, now = Date.now()): string {
  const startOfToday = new Date(now)
  startOfToday.setHours(0, 0, 0, 0)
  const days = Math.floor((startOfToday.getTime() - timestamp) / DAY)

  if (timestamp >= startOfToday.getTime()) {
    return 'today'
  }
  if (days < 1) {
    return 'yesterday'
  }
  if (days < 7) {
    return `${days + 1} days ago`
  }
  const weeks = Math.floor((days + 1) / 7)
  if (weeks < 5) {
    return `${weeks}w ago`
  }
  const months = Math.floor((days + 1) / 30)
  if (months < 12) {
    return `${months}mo ago`
  }
  return `${Math.floor((days + 1) / 365)}y ago`
}

/** Everything under a category: its loose notes and its sub-categories' both. */
export function categoryCount(category: Category): number {
  return category.notes.length
}

export function subCount(category: Category, subId: string): number {
  // Archived notes are excluded, because this number is a promise about what
  // clicking the row will show, and the row's list leaves them out.
  return category.notes.filter((note) => note.subId === subId && !note.archived).length
}

/** The `Category › Sub-category` trail shown on cards, in the editor and on stickies. */
export function noteTrail(categories: Category[], note: NoteMeta): string {
  const category = categories.find((c) => c.id === note.categoryId)
  if (category === undefined) {
    return ''
  }
  if (note.subId === null) {
    return category.name
  }
  const sub = category.subs.find((s) => s.id === note.subId)
  return sub === undefined ? category.name : `${category.name} › ${sub.name}`
}

/**
 * Take an empty list item out of its list - one level, or out altogether.
 *
 * Done by moving nodes rather than with `document.execCommand('outdent')`, which
 * is the one place in this editor where the browser's own command could not be
 * trusted: it moved the item INSIDE its parent item, and on a sub-list it moved
 * the whole sub-list out to sit beside the item it belonged to. Both are invalid
 * HTML, and both put the caret a line or two from where the author was typing.
 *
 * The cost of doing it by hand is that this one step is not on the browser's undo
 * stack, so Ctrl+Z will not put the bullet back. That is the better trade: the
 * command that was on the undo stack produced a document that had to be repaired
 * on its next read.
 *
 * Items below the empty one travel with it, so the order on screen never changes:
 * out of a sub-list they become its children, and out of a top-level list they
 * carry on as a second list below the new paragraph.
 */
export function leaveEmptyItem(item: HTMLElement): boolean {
  const list = item.parentElement
  if (list === null || (list.tagName !== 'UL' && list.tagName !== 'OL')) {
    return false
  }

  const trailing: Element[] = []
  for (let sibling = item.nextElementSibling; sibling !== null; ) {
    const next = sibling.nextElementSibling
    trailing.push(sibling)
    sibling = next
  }
  const collectTrailing = (): HTMLElement | null => {
    if (trailing.length === 0) {
      return null
    }
    const rest = document.createElement(list.tagName.toLowerCase())
    for (const node of trailing) {
      rest.appendChild(node)
    }
    return rest
  }

  const parentItem = list.parentElement?.tagName === 'LI' ? list.parentElement : null
  const caretInto = (target: HTMLElement): void => {
    const range = document.createRange()
    range.setStart(target, 0)
    range.collapse(true)
    const selection = window.getSelection()
    selection?.removeAllRanges()
    selection?.addRange(range)
  }

  if (parentItem !== null) {
    item.remove()
    const rest = collectTrailing()
    if (rest !== null) {
      item.appendChild(rest)
    }
    parentItem.after(item)
    if (list.childElementCount === 0) {
      list.remove()
    }
    caretInto(item)
    return true
  }

  const paragraph = document.createElement('p')
  paragraph.appendChild(document.createElement('br'))
  item.remove()
  list.after(paragraph)
  const rest = collectTrailing()
  if (rest !== null) {
    paragraph.after(rest)
  }
  if (list.childElementCount === 0) {
    list.remove()
  }
  caretInto(paragraph)
  return true
}

/**
 * A link to another note, as the document stores it.
 *
 * `data-note` rather than an `href`: there is no URL for a note, and giving it a
 * fake one would mean the click had to be intercepted before the browser tried
 * to navigate. The visible text is the title as it read when the link was made,
 * and it is refreshed on every load - so renaming a note does not leave stale
 * names scattered through the notebook.
 */
export function noteLinkHtml(id: string, title: string): string {
  const label = (title.length > 0 ? title : 'Untitled').replace(
    /[&<>]/g,
    (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[character] ?? character
  )
  return `<a data-note="${id}">${label}</a>`
}

/**
 * Bring every note link's label up to date, and mark the ones that lead nowhere.
 *
 * A link to a deleted note is not removed. It is marked, and keeps the title it
 * had: "this pointed at the 1-1 from March, which is gone" is worth more than a
 * blank, and deciding on the author's behalf that the sentence should lose a word
 * is not this function's business.
 */
export function applyNoteLinks(root: HTMLElement, titles: Map<string, string>): void {
  for (const link of Array.from(root.querySelectorAll<HTMLElement>('a[data-note]'))) {
    const id = link.dataset.note
    const title = id === undefined ? undefined : titles.get(id)
    if (title === undefined) {
      link.dataset.gone = '1'
      link.title = 'The note this pointed to is gone'
      continue
    }
    delete link.dataset.gone
    link.title = title
    if (link.textContent !== title) {
      link.textContent = title
    }
  }
}

/**
 * The notes a body links to, in the order they appear.
 *
 * Written to the note's meta on every save, which is what makes the reverse
 * question - "what points at this note" - a walk over the index rather than a
 * read of every file in the notebook.
 */
export function extractLinks(html: string): string[] {
  const holder = document.createElement('div')
  holder.innerHTML = html
  const found = new Set<string>()
  for (const link of holder.querySelectorAll<HTMLElement>('a[data-note]')) {
    const id = link.dataset.note
    if (id !== undefined && id.length > 0) {
      found.add(id)
    }
  }
  return [...found]
}

/** Every note's title, by id - what `applyNoteLinks` needs. */
export function noteTitles(index: NibIndex): Map<string, string> {
  const titles = new Map<string, string>()
  for (const category of index.categories) {
    for (const note of category.notes) {
      titles.set(note.id, note.title.length > 0 ? note.title : 'Untitled')
    }
  }
  return titles
}

/**
 * A transcript, folded, as the document stores it.
 *
 * Timestamps are kept because they are what makes a transcript navigable - "he
 * said that around eleven minutes" is how anybody actually refers to a recording -
 * and because the summary pass uses them to point at moments.
 *
 * One paragraph per segment rather than one wall of text: the editor works on
 * blocks, so a flat blob could not be flagged, quoted or split, and a transcript
 * you cannot mark up is a transcript you can only read.
 *
 * ## The names on the turns
 *
 * A recording that kept the microphone and the machine's own output on separate
 * channels comes back labelled, and `speakers` is what those labels are called
 * in this note. It is not voice recognition: whisper reports which channel was
 * louder, so what the label really says is which side of the call spoke - which
 * happens to be the only distinction the summary needs to tell your promises
 * from theirs.
 *
 * The name is printed when the speaker CHANGES rather than on every line. A name
 * in front of all four hundred lines is a column of noise; printed on the turn it
 * reads the way a transcript is supposed to.
 *
 * `?` is whisper's own doubt, and it is kept. It means the two channels were
 * level - people talking over each other, or the far side coming back through
 * the room into the microphone - and a guess with somebody's name on it would be
 * worse than the question mark.
 */
export function transcriptHtml(
  segments: { start: string; end: string; text: string; speaker?: string; voice?: number }[],
  minutes: number,
  speakers?: { mine: string; theirs: string },
  voices?: { count: number; names?: Record<string, string> },
  bookmarks: number[] = []
): string {
  const escape = (text: string): string =>
    text.replace(/[&<>]/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[character] ?? character)

  /** Which side a segment came from, as the attribute the styling hangs on. */
  const side = (speaker: string): 'mine' | 'theirs' | 'unknown' =>
    speaker === '0' ? 'mine' : speaker === '1' ? 'theirs' : 'unknown'

  const named = (speaker: string): string => {
    if (speakers === undefined) {
      return ''
    }
    const which = side(speaker)
    const name = which === 'mine' ? speakers.mine : which === 'theirs' ? speakers.theirs : '?'
    return `<span data-speaker="${which}">${escape(name)}</span> `
  }

  /*
   * Voices, for a recording with one microphone: `v1`, `v2`, ... in the order
   * they first spoke, printed as "Speaker 1" until somebody gives them a name.
   * A name given before - this transcript is being run again - is carried over
   * by the same number, because the same audio clusters the same way.
   */
  const labelled = voices !== undefined && voices.count >= 2
  const voiceName = (voice: number): string => voices?.names?.[`v${voice}`] ?? `Speaker ${voice}`
  const voiced = (voice: number | undefined): string =>
    voice === undefined
      ? `<span data-speaker="unknown">?</span> `
      : `<span data-speaker="v${voice}">${escape(voiceName(voice))}</span> `

  /*
   * The lines a bookmark points at - Ctrl+Alt+B, pressed while it was being said.
   * The line being spoken at that second, which is the last one to have started
   * by then: a bookmark is pressed during or just after the thing worth keeping,
   * never before it. A bookmark before the first line marks the first line.
   */
  const spoken = segments.filter((segment) => segment.text.length > 0)
  const startOf = (stamp: string): number =>
    stamp.split(':').map(Number).reduce((total, part) => total * 60 + (Number.isFinite(part) ? part : 0), 0)
  const marked = new Set<number>()
  for (const at of bookmarks) {
    let line = 0
    spoken.forEach((segment, index) => {
      if (startOf(segment.start) <= at) {
        line = index
      }
    })
    if (spoken.length > 0) {
      marked.add(line)
    }
  }
  const open = (index: number): string => (marked.has(index) ? '<p data-bookmark="1">' : '<p>')

  let previous: string | null = null
  const lines = spoken
    .map((segment, index) => {
      if (labelled) {
        /*
         * A call labelled by voice has both kinds on its lines: the owner's as
         * the microphone side, the far side's as voices. A line with no voice
         * but a channel label prints as that side; with neither, as `?`.
         */
        const bySide = segment.voice === undefined && segment.speaker !== undefined && speakers !== undefined
        const key = segment.voice !== undefined ? `v${segment.voice}` : bySide ? `s${segment.speaker}` : '?'
        const turn = key !== previous ? (bySide ? named(segment.speaker as string) : voiced(segment.voice)) : ''
        previous = key
        return `${open(index)}<em>${segment.start.replace(/^00:/, '')}</em> ${turn}${escape(segment.text)}</p>`
      }
      const speaker = segment.speaker
      const turn = speaker !== undefined && speaker !== previous ? named(speaker) : ''
      previous = speaker ?? previous
      return `${open(index)}<em>${segment.start.replace(/^00:/, '')}</em> ${turn}${escape(segment.text)}</p>`
    })
    .join('')

  /*
   * Who is in it, on the line that is always on screen.
   *
   * Every voice once, so the one who said a single sentence can be named
   * without finding that sentence - and the click that renames is on the folded
   * block, where it is seen. When the voices were asked for and could not be
   * told apart the line says so, so an unlabelled transcript is never mistaken
   * for one where everything was said by the same person.
   */
  const legend = labelled
    ? Array.from({ length: voices.count }, (_unused, at) => ` · ${voiced(at + 1).trim()}`).join('')
    : voices !== undefined
      ? ' · talarna är inte särskilda'
      : ''

  return (
    `<details data-transcript="1">` +
    // The delete control lives in the summary line, which is the one part of a
    // folded block that is always on screen. `data-drop` rather than a class,
    // because a class does not survive the sanitiser and this has to still be
    // there after a reload.
    `<summary>Transkript · ${minutes} min · ${segments.length} avsnitt${legend}` +
    (marked.size > 0 ? ` · ${marked.size} ${marked.size === 1 ? 'bokmärke' : 'bokmärken'}` : '') +
    `<span data-drop="transcript" title="Ta bort transkriptet">×</span></summary>` +
    (lines.length > 0 ? lines : '<p><em>Ingenting hördes.</em></p>') +
    `</details>`
  )
}

/**
 * A length in seconds as a clock, the way the transcript writes one.
 *
 * Minutes without a leading zero, because a timestamp beside a screenshot is
 * read as "eleven minutes in" rather than as a duration.
 */
export function clock(seconds: number): string {
  const whole = Math.max(0, Math.round(seconds))
  const hours = Math.floor(whole / 3600)
  const minutes = Math.floor((whole % 3600) / 60)
  const rest = String(whole % 60).padStart(2, '0')
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, '0')}:${rest}`
    : `${minutes}:${rest}`
}

/**
 * How far into the recording one transcript line is.
 *
 * Read back off the `em` the line was written with rather than stored a second
 * time, so this answers for every transcript in the notebook and not only for
 * the ones written after moments existed.
 */
export function lineSeconds(line: HTMLElement): number | null {
  const stamp = line.querySelector('em')?.textContent?.trim() ?? ''
  if (stamp.length === 0) {
    return null
  }
  const parts = stamp.split(':').map(Number)
  if (parts.length === 0 || parts.some((part) => !Number.isFinite(part))) {
    return null
  }
  return parts.reduce((total, part) => total * 60 + part, 0)
}

/**
 * The transcript that belongs to a recording.
 *
 * Document order rather than sibling walking, for the reason `transcribeBlock`
 * already found: a transcript read back from disk comes wrapped in a paragraph,
 * so the block's next sibling is a `p` and not the `details` inside it.
 *
 * A note with exactly one transcript answers with it whatever was asked, which
 * is what keeps a moment working after its recording block has been deleted -
 * the block is a control, the transcript is the content, and people throw the
 * control away.
 */
export function transcriptForRecording(
  root: HTMLElement,
  recording?: string
): HTMLElement | null {
  const blocks = Array.from(
    root.querySelectorAll<HTMLElement>('[data-recording], [data-transcript]')
  )
  const transcripts = blocks.filter((block) => block.hasAttribute('data-transcript'))
  if (recording !== undefined && recording.length > 0) {
    const at = blocks.findIndex((block) => block.dataset.recording === recording)
    const next = at < 0 ? undefined : blocks[at + 1]
    if (next !== undefined && next.hasAttribute('data-transcript')) {
      return next
    }
  }
  return transcripts.length === 1 ? transcripts[0] : null
}

/** The last line at or before a moment - where a click on it should land. */
export function transcriptLineAt(transcript: HTMLElement, at: number): HTMLElement | null {
  let best: HTMLElement | null = null
  for (const line of transcript.querySelectorAll<HTMLElement>('p')) {
    const seconds = lineSeconds(line)
    if (seconds === null || seconds > at) {
      continue
    }
    best = line
  }
  return best
}

/** What a mark says, with its own timestamp label left out of the answer. */
function markText(owner: HTMLElement): string {
  if (owner.tagName === 'IMG') {
    return '(skärmbild)'
  }
  const copy = owner.cloneNode(true) as HTMLElement
  for (const label of copy.querySelectorAll('[data-at-label]')) {
    label.remove()
  }
  const text = (copy.textContent ?? '').trim()
  return text.length > 0 ? text : '(markerat)'
}

/**
 * Everything in the note that is pinned to a moment in a recording.
 *
 * A screenshot pasted during a meeting, or a line marked while it was being
 * said. `data-at` is the offset in seconds and `data-rec` says which recording
 * it belongs to - both survive the sanitiser, which is why they are attributes
 * rather than a class or a wrapper.
 *
 * Nothing is written into the audio file. The offset comes from the recorder's
 * own sample count, which is the only clock that cannot drift from the file, and
 * the WAV is left exactly as it was recorded - it is the one artefact here that
 * cannot be made a second time.
 */
export function timeMarks(
  root: HTMLElement
): { owner: HTMLElement; at: number; recording: string; text: string }[] {
  const marks: { owner: HTMLElement; at: number; recording: string; text: string }[] = []
  for (const owner of root.querySelectorAll<HTMLElement>('[data-at]')) {
    if (owner.closest('[data-transcript]') !== null) {
      continue
    }
    const at = Number(owner.dataset.at)
    if (!Number.isFinite(at)) {
      continue
    }
    marks.push({ owner, at, recording: owner.dataset.rec ?? '', text: markText(owner) })
  }
  return marks.sort((a, b) => a.at - b.at)
}

/**
 * The `14:32` beside a moment, as an element - new, or an existing one brought
 * up to date.
 *
 * One builder for both places a label is made: `applyTimeMarks` on load, and the
 * paste during a recording, which has to put the label in together with its
 * picture - see `insertImageFromDataUrl`.
 */
export function timeLabel(at: number, label: HTMLElement = document.createElement('span')): HTMLElement {
  label.dataset.atLabel = '1'
  label.contentEditable = 'false'
  label.title = 'Hoppa dit i transkriptet'
  label.textContent = clock(at)
  return label
}

/**
 * Put the timestamp back on every moment.
 *
 * Rebuilt on load the way the transcript's cross is, rather than stored: the
 * label is a control, and a half-deleted one must not be able to survive in a
 * note. An image wears it after itself; anything else wears it in front.
 *
 * The first pass removes labels whose owner has gone. Deleting the screenshot
 * has to take its timestamp with it, and the browser will happily leave the span
 * behind on its own.
 */
export function applyTimeMarks(root: HTMLElement): void {
  dropCopiedMarks(root)
  for (const label of root.querySelectorAll<HTMLElement>('[data-at-label]')) {
    const before = label.previousElementSibling
    const parent = label.parentElement
    const onImage = before !== null && before.tagName === 'IMG' && before.hasAttribute('data-at')
    const onBlock =
      parent !== null && parent.hasAttribute('data-at') && parent.firstElementChild === label
    if (!onImage && !onBlock) {
      label.remove()
    }
  }

  for (const mark of timeMarks(root)) {
    const owner = mark.owner
    const beside = owner.tagName === 'IMG' ? owner.nextElementSibling : owner.firstElementChild
    const found =
      beside instanceof HTMLElement && beside.hasAttribute('data-at-label') ? beside : null
    const label = timeLabel(mark.at, found ?? undefined)
    if (found === null) {
      if (owner.tagName === 'IMG') {
        owner.after(label)
      } else {
        owner.insertBefore(label, owner.firstChild)
      }
    }
  }
}

/** Take a line's mark off: the moment, the recording and the label in front of it. */
function unmark(block: HTMLElement): void {
  delete block.dataset.at
  delete block.dataset.rec
  const label = block.firstElementChild
  if (label instanceof HTMLElement && label.hasAttribute('data-at-label')) {
    label.remove()
  }
}

/**
 * A marked line copied onto other lines, taken back off them.
 *
 * The browser makes the line after an Enter by cloning the one the caret was
 * in, attributes and all, so one press of Mark used to become a time on every
 * line written after it - and the next screenshot, which rebuilds the labels,
 * made all of them appear at once. Copying a marked line does the same.
 *
 * A line keeps its mark only if no earlier line has the same moment in the same
 * recording. Two real marks cannot share a second: marking another line means
 * moving the caret to it and pressing Mark again. Screenshots are left alone;
 * each paste gets its own moment and a picture is never cloned by a split.
 */
export function dropCopiedMarks(root: HTMLElement): void {
  const seen = new Set<string>()
  for (const owner of root.querySelectorAll<HTMLElement>('[data-at]')) {
    if (owner.tagName === 'IMG' || owner.closest('[data-transcript]') !== null) {
      continue
    }
    const key = `${owner.dataset.rec ?? ''}|${owner.dataset.at}`
    if (seen.has(key)) {
      unmark(owner)
    } else {
      seen.add(key)
    }
  }
}

/**
 * After Enter split a marked line: the mark stays on one of the two.
 *
 * On the one that kept the label, which is the line that was marked - unless
 * the split left it with nothing but its label, when the words the mark was
 * about have all moved down and the mark goes with them.
 */
export function settleSplitMark(original: HTMLElement, added: readonly HTMLElement[]): void {
  const at = original.dataset.at
  if (at === undefined) {
    return
  }
  const copies = added.filter((block) => block.dataset.at === at)
  if (copies.length === 0) {
    return
  }
  const words = (block: HTMLElement): string => {
    const copy = block.cloneNode(true) as HTMLElement
    for (const label of copy.querySelectorAll('[data-at-label]')) {
      label.remove()
    }
    return (copy.textContent ?? '').replace(/[\s​]/g, '')
  }
  const next = copies.find((block) => block.previousElementSibling === original)
  if (next !== undefined && words(original) === '' && words(next) !== '' && original.querySelector('img') === null) {
    const rec = original.dataset.rec
    unmark(original)
    for (const copy of copies) {
      unmark(copy)
    }
    next.dataset.at = at
    if (rec !== undefined) {
      next.dataset.rec = rec
    }
    return
  }
  for (const copy of copies) {
    unmark(copy)
  }
}

/**
 * A line whose time was deleted is no longer marked.
 *
 * Every marked line wears its label in front, so a marked line without one
 * after a delete is a line whose label somebody just took out - and the only
 * other way to take a mark off is Mark again, which needs a recording running.
 */
export function dropUnlabelledMarks(root: HTMLElement): void {
  for (const owner of root.querySelectorAll<HTMLElement>('[data-at]')) {
    if (owner.tagName === 'IMG' || owner.closest('[data-transcript]') !== null) {
      continue
    }
    const first = owner.firstElementChild
    if (!(first instanceof HTMLElement && first.hasAttribute('data-at-label'))) {
      unmark(owner)
    }
  }
}

/**
 * The transcripts as the summary pass should read them, moments and all.
 *
 * A screenshot pasted at eleven minutes is a fact about the meeting that the
 * words do not carry - somebody put something on screen, and whatever was being
 * said around it mattered enough to keep. Threaded in at the right line it costs
 * one line of text and tells the model where to look.
 *
 * A screenshot is numbered - `(skärmbild 2)` - and its `src` is handed back in
 * the same order, so the summary call can attach the picture itself under the
 * same label. The number is what ties the moment in the words to the image; a
 * bare `(skärmbild)` could only say that something was on screen, not what.
 */
export function transcriptsWithMarks(root: HTMLElement): string {
  return transcriptsWithScreenshots(root).text
}

/** The same text, and the `src` of each screenshot it numbers, in order. */
export function transcriptsWithScreenshots(root: HTMLElement): {
  text: string
  screenshots: string[]
} {
  const screenshots: string[] = []
  const say = (mark: { owner: HTMLElement; at: number; text: string }): string => {
    if (mark.owner.tagName !== 'IMG') {
      return `[${clock(mark.at)}] ${mark.text}`
    }
    screenshots.push(mark.owner.getAttribute('src') ?? '')
    return `[${clock(mark.at)}] (skärmbild ${screenshots.length})`
  }

  const blocks = Array.from(
    root.querySelectorAll<HTMLElement>('[data-recording], [data-transcript]')
  )
  const transcripts = blocks.filter((block) => block.hasAttribute('data-transcript'))
  const all = timeMarks(root)

  const text = transcripts
    .map((transcript) => {
      const at = blocks.indexOf(transcript)
      const before = at > 0 ? blocks[at - 1] : undefined
      const recording =
        before !== undefined && before.hasAttribute('data-recording')
          ? before.dataset.recording ?? ''
          : ''
      /*
       * With one transcript there is nothing to get wrong, so a mark whose
       * recording block has been deleted still lands. With several, a mark that
       * cannot name its own recording is left out rather than guessed at - a
       * screenshot filed under the wrong meeting is worse than one left out.
       */
      const mine =
        transcripts.length === 1
          ? [...all]
          : all.filter((mark) => mark.recording === recording && recording.length > 0)

      /*
       * A labelled transcript names the speaker on EVERY line, as `Name: words`,
       * in what the summary reads - the page itself still names only the turn.
       * Found on the first summary of an imported meeting: a turn's second line
       * read "Jag kan bygga två stycken", and with the user's voice named "Jag"
       * the model gave that promise to the user. On the page the reader sees
       * whose turn it is; in flat text a line without its speaker is a guess,
       * and the colon is what keeps a name apart from the first word of the
       * sentence.
       *
       * Every labelled transcript, two-channel ones included, since 2026-11-17:
       * the other person's part is checked against THEIR lines only (see
       * `keepQuoted`), and that needs every line to say whose it is.
       */
      const voiced = transcript.querySelector('p [data-speaker]') !== null
      let speaking = ''

      const lines: string[] = []
      const pending = [...mine]
      for (const line of transcript.querySelectorAll<HTMLElement>('p')) {
        const seconds = lineSeconds(line)
        while (pending.length > 0 && seconds !== null && pending[0].at <= seconds) {
          const mark = pending.shift()
          if (mark !== undefined) {
            lines.push(say(mark))
          }
        }
        if (!voiced) {
          lines.push(line.textContent ?? '')
          continue
        }
        const label = line.querySelector<HTMLElement>('[data-speaker]')
        if (label !== null) {
          speaking = (label.textContent ?? '').trim()
        }
        const stamp = line.querySelector('em')?.textContent?.trim() ?? ''
        const words = Array.from(line.childNodes)
          .filter((node) => node !== label && !(node instanceof HTMLElement && node.tagName === 'EM'))
          .map((node) => node.textContent ?? '')
          .join('')
          .trim()
        lines.push(`${stamp} ${speaking.length > 0 ? `${speaking}: ` : ''}${words}`.trim())
      }
      // Anything marked after the last spoken line still happened.
      for (const mark of pending) {
        lines.push(say(mark))
      }
      return lines.join('\n')
    })
    .join('\n\n')

  return { text, screenshots }
}

/**
 * The two names a transcript labels its turns with, when it has any.
 *
 * Read back off the document rather than worked out a second time, so the
 * summary is told the same two names the person reading the note can see.
 */
export function transcriptSpeakers(
  root: HTMLElement
): { mine: string; theirs: string } | undefined {
  const named = (which: string): string =>
    root.querySelector<HTMLElement>(`[data-speaker="${which}"]`)?.textContent?.trim() ?? ''
  const mine = named('mine')
  const theirs = named('theirs')
  // A call whose far side was split by voice: the owner is still the microphone
  // side, and the far side is its voices - `theirs` is empty and the summary is
  // told the voices' names separately. Asked first, so a stray far-side label in
  // an older transcript of the same note cannot make it read as a plain call.
  // See shared/call-voices.ts.
  if (mine.length > 0 && root.querySelector('[data-speaker^="v"]') !== null) {
    return { mine, theirs: '' }
  }
  if (mine.length > 0 && theirs.length > 0) {
    return { mine, theirs }
  }
  return undefined
}

/**
 * The names a transcript's voices go by, keyed by voice: `{ v1: 'Anna' }`.
 *
 * Read off the labels rather than kept anywhere else, so what the summary and a
 * second run are told is what the reader can see.
 */
export function voiceNames(transcript: ParentNode): Record<string, string> {
  const names: Record<string, string> = {}
  for (const label of transcript.querySelectorAll<HTMLElement>('[data-speaker^="v"]')) {
    const id = label.dataset.speaker ?? ''
    const name = (label.textContent ?? '').trim()
    if (/^v\d+$/.test(id) && name.length > 0 && names[id] === undefined) {
      names[id] = name
    }
  }
  return names
}

/**
 * Every voice name in the note, once each, in the order they first appear.
 *
 * For the summary, which is told who was in the room. Absent when no transcript
 * in the note was separated by voice.
 */
export function transcriptVoices(root: HTMLElement): string[] | undefined {
  const names: string[] = []
  for (const transcript of root.querySelectorAll<HTMLElement>('[data-transcript]')) {
    for (const name of Object.values(voiceNames(transcript))) {
      if (!names.includes(name)) {
        names.push(name)
      }
    }
  }
  return names.length > 0 ? names : undefined
}

/**
 * Give a voice a name, everywhere in its own transcript.
 *
 * Within the one transcript and not the note: two recordings are clustered
 * separately, so "Speaker 1" in one is not the same person as "Speaker 1" in the
 * other. An empty name puts the number back.
 */
export function renameVoice(transcript: HTMLElement, voice: string, name: string): number {
  const fallback = `Speaker ${voice.replace(/^v/, '')}`
  const text = name.trim().length > 0 ? name.trim() : fallback
  let renamed = 0
  for (const label of transcript.querySelectorAll<HTMLElement>('[data-speaker]')) {
    if (label.dataset.speaker === voice) {
      label.textContent = text
      renamed += 1
    }
  }
  return renamed
}

/**
 * A meeting's summary, as blocks the editor already understands.
 *
 * Action points are LISTED, never flagged. `data-action` marks them as the lines
 * the summary wrote; `data-alert`, which is what makes a line an action point on
 * the card and a promise with a clock on it in Tend, is put on by hand - one
 * gutter click each, or the control below for all of them at once.
 *
 * The other way round was the original design and it was wrong in the direction
 * that costs something. A meeting's summary flagged itself, on the reasoning that
 * a promise made out loud and left in a summary nobody reopens is not a promise.
 * What that actually produces is a list the model chose being promoted to a list
 * you are answerable for, before you have read it. A note's summary was already
 * exempt for a narrower version of the same reason - it turned "presented three
 * arguments" into an open promise - and the narrow version was the whole rule.
 * Deciding which lines are yours takes ten seconds and is not the summary's to
 * make.
 *
 * An implied commitment is marked as such rather than silently promoted. "I can
 * take a look at that" is a promise in effect, and the person reading it back
 * deserves to know the model inferred it rather than heard it.
 */
export function summaryHtml(
  provenance: { model: string; costUsd: number | null; filled?: number; conversation?: string },
  value: {
    summary: string
    decisions: string[]
    actions: { text: string; implied: boolean }[]
    questions: string[]
    people: string[]
    lastTime?: string
    nextTime?: string[]
    corrections?: { heard: string; meant: string }[]
    theirs?: { verdict: 'good' | 'less good'; point: string; quote: string }[]
  }
): string {
  const escape = (text: string): string =>
    text.replace(/[&<>]/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[character] ?? character)
  const parts: string[] = []

  parts.push('<h2>Sammanfattning</h2>')
  parts.push(`<p>${escape(value.summary)}</p>`)

  if (value.lastTime !== undefined && value.lastTime.trim().length > 0) {
    // First after the summary, deliberately: what was promised last time and is
    // still open is the thing a 1-1 most often fails to notice.
    parts.push('<h2>Sedan förra gången</h2>')
    parts.push(`<p>${escape(value.lastTime)}</p>`)
  }

  if (value.decisions.length > 0) {
    parts.push('<h2>Beslut</h2>')
    parts.push(`<ul>${value.decisions.map((line) => `<li>${escape(line)}</li>`).join('')}</ul>`)
  }

  if (value.actions.length > 0) {
    parts.push('<h2>Åtgärdspunkter</h2>')
    for (const action of value.actions) {
      // `data-action` marks the line as one of these, whatever its flag state -
      // which is what lets the control below find exactly the lines it wrote,
      // rather than guessing from position under a heading.
      parts.push(
        `<p data-action="1">${escape(action.text)}` +
          (action.implied ? ' <em>(underförstått)</em>' : '') +
          '</p>'
      )
    }
    /*
     * One click for all of them, where you are already reading them.
     *
     * Nothing flags itself - see DECISIONS - and promoting them one gutter click
     * at a time is the right price for one and the wrong price for four. A modal
     * after the summary was the alternative and would arrive before the summary
     * had been read, showing the lines out of the context that decides whether
     * they are promises at all.
     *
     * Its label is written by `applySummaryBlocks`, so it says the right thing
     * after a reload too.
     */
    parts.push('<p data-flag-all="1"></p>')
  }

  if (value.theirs !== undefined && value.theirs.length > 0) {
    /*
     * The other person's part, for the conversations where only the user's own
     * was ever weighed - a 1-1, and one with their own manager.
     *
     * Each line carries the words it rests on, so it can be checked against the
     * transcript rather than taken on trust. Absent rather than empty when there
     * is nothing: a heading over "nothing stood out" is a heading inviting the
     * next summary to find something.
     */
    const good = value.theirs.filter((point) => point.verdict === 'good')
    const less = value.theirs.filter((point) => point.verdict !== 'good')
    const line = (label: string, point: { point: string; quote: string }): string =>
      `<li><strong>${label}:</strong> ${escape(point.point)} <em>"${escape(point.quote)}"</em></li>`
    parts.push('<h2>Den andra partens bidrag</h2>')
    parts.push(
      `<ul>${[...good.map((point) => line('Bra', point)), ...less.map((point) => line('Mindre bra', point))].join('')}</ul>`
    )
  }

  if (value.nextTime !== undefined && value.nextTime.length > 0) {
    /*
     * What to pick up next time, under the heading the 1-1 template gives the
     * user's own list - so the folder and the next note find both the same way.
     * See `nextTimeOf`.
     */
    parts.push(`<h2>${NEXT_TIME}</h2>`)
    parts.push(`<ul>${value.nextTime.map((line) => `<li>${escape(line)}</li>`).join('')}</ul>`)
  }

  if (value.questions.length > 0) {
    /*
     * Whose questions these are, said in the heading.
     *
     * "Frågor jag inte ställde" is written in the first person, so it reads as
     * a list HE compiled of his own omissions - and it is the model's guess at
     * what a good manager would have asked. Noticed on 2026-09-03 and still
     * unmarked a week later, by which time it had been read as fact twice.
     *
     * The heading rather than a note under it, because the heading is where the
     * misreading happens: a disclaimer below a first-person title arrives after
     * the reader has already decided whose list they are looking at. Everything
     * else in a summary either speaks in the machine's voice already or is
     * lifted from the transcript rather than invented; this was the only
     * section that borrowed his.
     */
    parts.push('<h2>Frågor modellen hade ställt</h2>')
    parts.push(`<ul>${value.questions.map((line) => `<li>${escape(line)}</li>`).join('')}</ul>`)
  }

  if (value.people.length > 0) {
    parts.push(`<p><em>Nämnda: ${value.people.map(escape).join(', ')}</em></p>`)
  }

  /*
   * Where this summary knowingly disagrees with its own transcript.
   *
   * Speech recognition mishears technical terms and proper nouns, which is
   * exactly the vocabulary that carries the meaning, and the summary is the
   * layer people read - so a mishearing that reaches it gets laundered from
   * obviously broken text into something that reads as fact. Correcting it here
   * is the fix; saying so is what keeps the fix honest.
   *
   * The transcript is not touched, and the line says that out loud. Without it a
   * reader who goes to the transcript for the exact words finds a different name
   * and cannot tell which layer is wrong - and the whole point of this note
   * format is keeping what was SAID apart from what was inferred.
   *
   * Above the provenance rather than below, because it is a fact about the words
   * in front of you rather than a footnote about the machinery. And it doubles as
   * the only feedback a glossary can give: a term that never appears here is a
   * term the file is missing.
   */
  const corrections = (value.corrections ?? []).filter(
    (fix) => fix.heard.trim().length > 0 && fix.meant.trim().length > 0
  )
  if (corrections.length > 0) {
    const pairs = corrections
      .map((fix) => `”${escape(fix.heard.trim())}” → ${escape(fix.meant.trim())}`)
      .join(' · ')
    parts.push(
      `<p data-heard="1"><em>Rättat mot ordlistan: ${pairs}. Transkriptet är oförändrat.</em></p>`
    )
  }

  /*
   * Who wrote this, and what it cost.
   *
   * A summary that does not say which model produced it reads as if the note
   * wrote itself. It matters most when the answer is disappointing: the first
   * question is which tier ran, and without this the only way to find out is to
   * remember what the setting was at the time. The cost is there for the same
   * reason - it is the one part of this feature that spends anything.
   */
  const cost =
    provenance.costUsd === null || provenance.costUsd === undefined
      ? ''
      : ` · $${provenance.costUsd.toFixed(3)}`
  /*
   * And whether it wrote anywhere else.
   *
   * The summary sits at the top and is obviously the machine's. An answer filled
   * in under the note's own fifth heading is not obviously anything, and finding
   * one later without having been told is the moment you stop trusting which
   * words in the note are yours. One clause here is the whole remedy.
   */
  /*
   * And which kind of conversation it was told this was.
   *
   * The choice decides which sections exist at all, so a summary that does not
   * record it cannot be read back: a note with no "Sedan förra gången" looks
   * identical whether the model found nothing or was never asked. It is also
   * how a wrong guess is caught, an hour after the guess.
   */
  const about =
    provenance.conversation === undefined || provenance.conversation.length === 0
      ? ''
      : ` · som ${provenance.conversation.toLowerCase()}`
  const filled =
    provenance.filled === undefined || provenance.filled === 0
      ? ''
      : ` · besvarade ${provenance.filled} ${provenance.filled === 1 ? 'fråga' : 'frågor'} i noteringen`
  parts.push(
    `<p data-provenance="1"><em>Sammanfattad med ${escape(provenance.model)}${about}${cost}${filled}</em></p>`
  )

  return parts.join('')
}

/**
 * Everything in the note that the person wrote themselves.
 *
 * The transcript and any previous summary are left out: feeding a summary back
 * into the next one is how a note slowly becomes a summary of its own summaries.
 */
export function ownNotes(root: HTMLElement): string {
  const copy = root.cloneNode(true) as HTMLElement
  for (const generated of copy.querySelectorAll('[data-transcript], [data-recording], [data-summary]')) {
    generated.remove()
  }
  // A step ticked off in the note is a fact the summary should not report as open.
  writeTaskMarkers(copy)
  return (copy.textContent ?? '').replace(/\s{3,}/g, '\n\n').trim()
}

/*
 * ---------- the note's own questions ----------
 *
 * A templated note arrives with its questions already in it - the 1-1 template is
 * six headings with a prompt under each - and the summary used to ignore them
 * completely. It wrote its own four sections at the top and left the questions
 * sitting there unanswered, which is the one shape where a transcript and a note
 * are looking straight at each other and neither says so.
 *
 * So the questions are read out of the note, sent along with the transcript, and
 * the answers written back where they belong. The summary block is unchanged:
 * this is in ADDITION to it. What was decided and what you promised are still the
 * answer to "what happened"; this is the answer to "what did I mean to ask".
 *
 * ## The unit is the LINE, not the heading and not the question
 *
 * This is the part that decides whether the feature works, and it took being
 * told. A prompt line in the 1-1 template is not one question:
 *
 *   "Hur går det med det vi kom överens om förra gången? Något som behöver
 *    ändras, eller kan vi checka av det?"
 *
 * Two questions, one line, one place an answer can go. Splitting on the question
 * mark produces two half-answers to what a person asks as one thing. Keying on
 * the heading produces one answer where "Energi och friktion" holds two separate
 * lines - the fortnightly rotation, Vecka 1 and Vecka 2 - which are different
 * questions asked in different weeks.
 *
 * So: one answer per prompt line, covering every question on that line, written
 * under that line. The heading travels along as context and nothing more.
 *
 * ## Why the layout is worked out on a list of kinds
 *
 * Same split as `recordingInsertAt`: the decision is about order and adjacency,
 * not about elements, and `npm test` runs against `src/` with no DOM at all. So
 * the DOM is reduced to one kind per top-level child, the plan is computed from
 * that list, and only then is it read back into elements.
 */

/** What one top-level child of the note is, as far as its questions are concerned. */
export type PromptLineKind =
  /** A heading, which opens a section. */
  | 'heading'
  /** A heading that is itself a question - it ends in a question mark. */
  | 'asking-heading'
  /** A wholly-italic paragraph: how a template writes a prompt. */
  | 'prompt'
  /** An answer a previous pass wrote here. */
  | 'filled'
  /** Something the user wrote. */
  | 'text'
  /** A blank line. Carries nothing and never becomes an anchor. */
  | 'empty'

/** Where one question is, and where its answer goes. All indices into the list of kinds. */
export interface PromptPlan {
  /** The nth question in the note. The key an answer comes back under. */
  id: string
  /** The heading it sits under, or -1 for a question before any heading. */
  heading: number
  /** The prompt line, or the heading itself when the heading is the question. */
  question: number
  /** Insert the answer after this one. */
  anchor: number
  /** A previous pass's answers here, to be replaced rather than added to. */
  filled: number[]
  /** What the user wrote here. */
  existing: number[]
}

const OPENS_SECTION = (kind: PromptLineKind): boolean =>
  kind === 'heading' || kind === 'asking-heading'

/**
 * Where every question in the note is, and where each answer belongs.
 *
 * ## What counts as a question
 *
 * A wholly-italic paragraph. That is not a guess about intent - it is how both
 * shipped templates are written, and `story.ts` already reads the same shape back
 * to tell a half-captured story from a finished one.
 *
 * A heading ending in a question mark counts too, but only in a section holding
 * no italic line at all - somebody writing their own template as bare headings.
 * A fallback rather than a rule, because a question mark is a weak signal: inside
 * a section that has real prompt lines it would add a phantom question competing
 * with the ones actually written.
 *
 * The alternative to any signature was treating every heading as a question,
 * which fills in under "Anteckningar" and under a heading typed mid-meeting to
 * separate two topics - the model writing into structure that never asked
 * anything. Requiring the signature means a template written without italics is
 * not recognised, and that is the failure worth having: nothing happens, rather
 * than something unasked-for happening.
 *
 * ## Where the answer goes
 *
 * After the last thing the user wrote under that line, so it lands BELOW their
 * own words and never in place of them. That is the rule they chose, and it is
 * the same one the whole instruction runs on: what they typed while it was
 * happening is a judgement the transcript does not contain.
 *
 * A trailing blank line is not an anchor - an answer wedged under a blank reads
 * as belonging to the next question rather than to this one.
 */
export function promptLayout(kinds: PromptLineKind[]): PromptPlan[] {
  /** The note split at its headings. A note may open with prose and no heading. */
  const sections: { heading: number; from: number; to: number }[] = []
  let at = 0
  if (kinds.length > 0 && !OPENS_SECTION(kinds[0])) {
    while (at < kinds.length && !OPENS_SECTION(kinds[at])) {
      at += 1
    }
    sections.push({ heading: -1, from: 0, to: at })
  }
  while (at < kinds.length) {
    let to = at + 1
    while (to < kinds.length && !OPENS_SECTION(kinds[to])) {
      to += 1
    }
    sections.push({ heading: at, from: at + 1, to })
    at = to
  }

  const plans: PromptPlan[] = []
  const add = (heading: number, question: number, from: number, to: number): void => {
    const existing: number[] = []
    const filled: number[] = []
    let anchor = question
    for (let index = from; index < to; index += 1) {
      if (kinds[index] === 'text') {
        existing.push(index)
        anchor = index
      } else if (kinds[index] === 'filled') {
        filled.push(index)
      }
    }
    plans.push({ id: `q${plans.length + 1}`, heading, question, anchor, filled, existing })
  }

  for (const section of sections) {
    const lines: number[] = []
    for (let index = section.from; index < section.to; index += 1) {
      if (kinds[index] === 'prompt') {
        lines.push(index)
      }
    }

    if (lines.length > 0) {
      for (let which = 0; which < lines.length; which += 1) {
        const to = which + 1 < lines.length ? lines[which + 1] : section.to
        add(section.heading, lines[which], lines[which] + 1, to)
      }
      continue
    }

    if (section.heading !== -1 && kinds[section.heading] === 'asking-heading') {
      add(section.heading, section.heading, section.from, section.to)
    }
  }
  return plans
}

/** One top-level child, as a kind. */
export function promptLineKind(node: Element): PromptLineKind {
  const text = (node.textContent ?? '').trim()
  if (/^H[1-4]$/.test(node.tagName)) {
    return text.endsWith('?') ? 'asking-heading' : 'heading'
  }
  if (text.length === 0) {
    return 'empty'
  }
  if ('filled' in (node as HTMLElement).dataset) {
    return 'filled'
  }
  if (node.tagName === 'P') {
    const emphasised = Array.from(node.querySelectorAll('em, i'))
      .map((em) => (em.textContent ?? '').trim())
      .join(' ')
    // Not an exact match: a template that puts the trailing punctuation outside
    // the emphasis is the same shape and should not fall out over one character.
    if (emphasised.length >= text.length - 2) {
      return 'prompt'
    }
  }
  return 'text'
}

/** One prompt line found in the note. */
export interface NotePrompt {
  /** Position in the note, in document order. The key the answer comes back under. */
  id: string
  /** The heading it sits under, sent as context so the model knows what is asked about. */
  heading: string
  /** The line, verbatim. Usually more than one question, and answered as one thing. */
  question: string
  /** What the user already wrote under this line. Sent so the model adds rather than repeats. */
  existing: string
}

/**
 * The note's top-level children and their kinds, with the app's own blocks out.
 *
 * `blockKind` rather than a check on the node's own attributes, and that is the
 * whole reason this is a separate function. A transcript read back from disk
 * arrives wrapped in a paragraph - measured, not assumed - so the child standing
 * for it is a `p` whose text is nine thousand words of meeting. Left in, it
 * classifies as prose and gets counted as something the user wrote under the last
 * question above it: the answer would land beneath the entire transcript, and the
 * model would be told the user had already written the meeting out by hand.
 *
 * The summary block goes for the same reason from the other direction - its own
 * headings and lines are not questions, and it is not the note's structure.
 */
function scan(root: HTMLElement): { nodes: Element[]; kinds: PromptLineKind[] } {
  const nodes = Array.from(root.children).filter(
    (node) => blockKind(node as HTMLElement) === 'other'
  )
  return { nodes, kinds: nodes.map(promptLineKind) }
}

/**
 * The questions to ask about, as data to send.
 *
 * The note's own text goes with them, because the user's answer outranks the
 * transcript and a model that cannot see what they wrote restates it. Sending it
 * is what lets the instruction say "add what the conversation adds". A previous
 * pass's own answer is not in that set: it is not their judgement, and feeding it
 * back would have the model defer to itself.
 */
export function notePrompts(root: HTMLElement): NotePrompt[] {
  const { nodes, kinds } = scan(root)
  const text = (index: number): string => (nodes[index]?.textContent ?? '').trim()
  return promptLayout(kinds).map((plan) => ({
    id: plan.id,
    heading: plan.heading === -1 ? '' : text(plan.heading),
    question: text(plan.question),
    existing: plan.existing.map(text).join('\n')
  }))
}

/**
 * Write the answers back under the lines they answer.
 *
 * ## Matched by position, and dropped when it does not match
 *
 * The plan is re-read here rather than trusted from the request, and an id is the
 * nth question in the note. Re-reading is what makes the summary block landing at
 * the top between the two calls harmless, and it means an answer to a question
 * that has since been deleted finds nothing and is dropped rather than placed
 * somewhere plausible. A wrong section is worse than a missing one: it reads as
 * something the conversation established about the wrong subject.
 *
 * A re-run replaces its own last answer rather than stacking a second one.
 * Summarising twice is a real thing to do - the same transcript through a larger
 * model, or a second recording added to the note - and two answers under one
 * question is the note arguing with itself. Only paragraphs marked `data-filled`
 * are replaced, and nothing the user typed is in that set.
 *
 * Returns how many landed, which is what the summary's provenance line reports.
 */
export function fillAnswers(root: HTMLElement, answers: { id: string; answer: string }[]): number {
  const { nodes, kinds } = scan(root)
  const plans = new Map(promptLayout(kinds).map((plan) => [plan.id, plan]))
  let filled = 0

  for (const { id, answer } of answers) {
    const text = answer.trim()
    const plan = plans.get(id)
    if (text.length === 0 || plan === undefined) {
      continue
    }
    // Consumed, so a model answering the same id twice cannot write twice.
    plans.delete(id)

    for (const stale of plan.filled) {
      nodes[stale]?.remove()
    }

    const anchor = nodes[plan.anchor]
    if (anchor === undefined || anchor.parentElement === null) {
      continue
    }
    const paragraph = document.createElement('p')
    // `data-filled` is what says a human did not write this line - it is what the
    // styling hangs off, and what a re-run recognises as its own to replace.
    paragraph.dataset.filled = '1'
    paragraph.textContent = text
    anchor.parentElement.insertBefore(paragraph, anchor.nextSibling)
    filled += 1
  }
  return filled
}

/*
 * ---------- a transcription that outlives the note being open ----------
 *
 * Transcribing a 35-minute meeting takes minutes, and the whole point of the app
 * is that you carry on working meanwhile. Switching notes used to lose the
 * result, and losing it was the mild half of the consequence.
 *
 * What happened, measured rather than reasoned: the editor keeps ONE
 * contenteditable and swaps its `innerHTML` per note, so the recording block the
 * transcription is holding is detached the moment you change card - with no
 * parent at all. `block.after(transcript)` on a parentless node is a no-op by
 * specification, so the transcript was placed nowhere, silently, with nothing
 * thrown and nothing logged. The progress percentages went to the same invisible
 * node, and `state = 'transcribed'` with them, so the note on disk still said
 * `recorded` and offered to transcribe again.
 *
 * Then the real damage. Accepting that offer starts a SECOND whisper on the same
 * audio, because the `working` guard lives on the block that was thrown away. Two
 * processes, each holding a 1.08 GB model plus buffers on an 8 GB card, and the
 * third attempt died with `CUDA error: out of memory` - which whisper.cpp turns
 * into a hard abort rather than a message, so the app reported a crash whose last
 * stderr lines happened to mention reading the audio. Two real conversations
 * looked unreadable and the files were perfectly fine.
 *
 * So: the block is found again by its audio path when the words come back, the
 * note is patched on disk when it is not the one on screen, and a path already
 * being transcribed cannot be started twice.
 */

/**
 * Put a transcript after its recording block, replacing that block's old one.
 *
 * Found in document order rather than by walking siblings, which is what the
 * first version did and what the test caught: a transcript comes back from disk
 * wrapped in a paragraph, so the block's next sibling is a `p` and not the
 * `details` inside it. Stopping at the next recording is what keeps a second
 * meeting's transcript out of it.
 *
 * Shared by both paths deliberately. The note on screen and the note on disk have
 * to end up with the same shape, and two copies of this logic is how they would
 * quietly stop agreeing.
 */
export function placeTranscript(root: HTMLElement, block: HTMLElement, transcript: Element): void {
  const inOrder = Array.from(
    root.querySelectorAll<HTMLElement>('[data-recording], [data-transcript]')
  )
  const following = inOrder[inOrder.indexOf(block) + 1]
  const previous =
    following !== undefined && following.hasAttribute('data-transcript') ? following : null
  if (previous !== null) {
    // The paragraph it was wrapped in is left behind empty otherwise, and an
    // empty paragraph is a blank line in the note.
    const holder = previous.parentElement
    previous.remove()
    if (holder !== null && holder !== root && holder.childNodes.length === 0) {
      holder.remove()
    }
  }
  block.after(transcript)
}

/**
 * A transcript put after its recording's block - the words ahead of their
 * labels (`early`), or a finished one.
 *
 * Words that go ahead are marked on the block (`data-labels="pending"`), and
 * the finished transcript takes their place when it comes, folded or open as
 * they were left - the person may be reading them. If they are gone by then,
 * removed with their ×, that was an answer: the labels do not bring the words
 * back, and the block offers to transcribe again. Returns whether a transcript
 * is in place.
 *
 * See src/main/transcription.ts for why the words go ahead at all.
 */
export function putTranscript(
  root: HTMLElement,
  block: HTMLElement,
  transcript: Element,
  blockData: Record<string, string>,
  early: boolean
): boolean {
  const ahead = block.dataset.labels === 'pending'
  const inOrder = Array.from(root.querySelectorAll<HTMLElement>('[data-recording], [data-transcript]'))
  const following = inOrder[inOrder.indexOf(block) + 1]
  const previous = following !== undefined && following.hasAttribute('data-transcript') ? following : null
  if (!early && ahead && previous === null) {
    delete block.dataset.labels
    block.dataset.state = 'recorded'
    return false
  }
  if (previous !== null && previous.hasAttribute('open')) {
    transcript.setAttribute('open', '')
  }
  placeTranscript(root, block, transcript)
  block.dataset.state = 'transcribed'
  if (early) {
    block.dataset.labels = 'pending'
    return true
  }
  delete block.dataset.labels
  delete block.dataset.voicesWhy
  for (const [key, value] of Object.entries(blockData)) {
    block.dataset[key] = value
  }
  return true
}

/**
 * Write a finished transcript into a note's stored HTML.
 *
 * For the note that is NOT on screen. The renderer does this rather than the main
 * process because it is the side with a DOM: the same `placeTranscript` runs
 * against a detached copy, so an off-screen note gets exactly the shape an open
 * one would.
 *
 * Returns null when the block is no longer there - the recording was deleted
 * while whisper was running, and inventing somewhere to put the words would be
 * worse than dropping them.
 */
export function withTranscript(
  html: string,
  path: string,
  transcript: string,
  blockData: Record<string, string> = {},
  early = false
): { html: string } | null {
  const root = document.createElement('div')
  root.innerHTML = sanitizeHtml(html)

  // The attribute value is a Windows path with backslashes, so it is matched by
  // reading the attribute rather than by putting it in a selector.
  const block = Array.from(root.querySelectorAll<HTMLElement>('[data-recording]')).find(
    (candidate) => candidate.dataset.recording === path
  )
  if (block === undefined) {
    return null
  }

  const holder = document.createElement('div')
  holder.innerHTML = transcript
  const node = holder.firstElementChild
  if (node === null) {
    return null
  }

  // What the voice separation found travels with the words, so a note patched
  // on disk says the same thing about its speakers as one patched on screen.
  putTranscript(root, block, node, blockData, early)
  return { html: sanitizeHtml(root.innerHTML) }
}

/**
 * Take `working` off any block that is not actually being transcribed.
 *
 * `working` is a fact about this second, not about the note, and it has no
 * business surviving a reload - but it reaches disk anyway, because setting it
 * mutates the body and the next save picks it up. Typing one line during a
 * transcription is enough.
 *
 * Left alone it is permanent: `transcribeBlock` returns immediately when it sees
 * `working`, and the load-time rescue only looks at recorded, failed and
 * transcribed. So the block said "transcribing…" for ever and no click could
 * retry it. Measured in the running app - clicked it, nothing happened.
 *
 * The live set is what makes this safe to run on every load: a block whose audio
 * really is going through whisper right now keeps its state.
 */
export function forgetStaleTranscribing(root: HTMLElement, running: Set<string>): boolean {
  let changed = false
  const inOrder = Array.from(root.querySelectorAll<HTMLElement>('[data-recording], [data-transcript]'))
  for (const block of root.querySelectorAll<HTMLElement>('[data-recording]')) {
    const path = block.dataset.recording
    const stale = block.dataset.state === 'working' || block.dataset.labels === 'pending'
    if (!stale || (path !== undefined && running.has(path))) {
      continue
    }
    /*
     * Words that went ahead of their labels, and Nib closed before the labels
     * came: the words are real and stay, labelled as they went ahead, and the
     * block says why there is nothing better.
     */
    const following = inOrder[inOrder.indexOf(block) + 1]
    if (following !== undefined && following.hasAttribute('data-transcript') && block.dataset.labels === 'pending') {
      block.dataset.state = 'transcribed'
      if (block.dataset.source === 'import') {
        block.dataset.voices = '0'
        block.dataset.voicesWhy = 'Nib was closed before the voices were separated'
      } else {
        block.dataset.callWhy = 'Nib was closed before the speakers were separated'
      }
    } else {
      block.dataset.state = 'recorded'
    }
    delete block.dataset.labels
    changed = true
  }
  return changed
}

/*
 * ---------- a summary that outlives the note being open ----------
 *
 * The same bug as the transcription one and a worse version of it, reported the
 * same day: a summary started on one note was pasted into whichever note was open
 * when it came back. Not lost - PASTED, at the top of somebody else's meeting,
 * and saved there.
 *
 * Why worse. `transcribeBlock` held a CHILD of the body, which a note switch
 * detaches, and writing to a parentless node is a no-op - so the result vanished
 * quietly. `summarise` held the body ITSELF, and the editor reuses that one
 * element for every note. So the reference stayed perfectly valid and started
 * pointing at a different meeting. A dropped result is a wasted call; this
 * writes one conversation's account of itself into another's.
 *
 * It was sitting in plain sight while the transcription fix was written. The
 * lesson is not "check the other one too" - it is that `bodyRef.current` captured
 * before an await is never the note you meant, and the only durable way to say
 * which note you meant is its id.
 */

/**
 * Put a summary at the top of a note, filling in its own questions on the way.
 *
 * Shared by the open-note path and the on-disk one, so a note that was not on
 * screen ends up with exactly the shape it would have had. The answers are filled
 * FIRST because the provenance line reports how many landed.
 *
 * Returns how many of the note's own questions were answered.
 */
export function insertSummary(
  root: HTMLElement,
  provenance: { model: string; costUsd: number | null; conversation?: string },
  value: {
    summary: string
    decisions: string[]
    actions: { text: string; implied: boolean }[]
    questions: string[]
    people: string[]
    lastTime?: string
    nextTime?: string[]
    answers?: { id: string; answer: string }[]
    corrections?: { heard: string; meant: string }[]
    theirs?: { verdict: 'good' | 'less good'; point: string; quote: string }[]
  }
): number {
  const filled = fillAnswers(root, value.answers ?? [])

  const holder = document.createElement('div')
  holder.innerHTML = summaryHtml({ ...provenance, filled }, value)
  const section = document.createElement('div')
  section.dataset.summary = '1'
  while (holder.firstChild !== null) {
    section.appendChild(holder.firstChild)
  }
  root.insertBefore(section, root.firstChild)

  normaliseBlocks(root)
  applySummaryBlocks(root)
  return filled
}

/**
 * Write a finished summary into a note's stored HTML.
 *
 * For the note that is NOT on screen, which is the case that used to put one
 * meeting's summary on top of another's. Done in the renderer because it is the
 * side with a DOM: `insertSummary` runs against a detached copy of the stored
 * body, so nothing about the result depends on which note the editor happens to
 * be showing.
 */
export function withSummary(
  html: string,
  provenance: { model: string; costUsd: number | null; conversation?: string },
  value: Parameters<typeof insertSummary>[2]
): { html: string; filled: number } {
  const root = document.createElement('div')
  root.innerHTML = sanitizeHtml(html)
  const filled = insertSummary(root, provenance, value)
  return { html: sanitizeHtml(root.innerHTML), filled }
}

/**
 * Every "Till nästa gång" section under a root: the heading, and the blocks that
 * belong to it - its siblings up to the next heading of the same or a higher
 * level. A recording, a transcript and the summary's own furniture sit among a
 * note's lines without being part of what was written there, so they are passed
 * over rather than ending the section. Nothing inside a transcript counts.
 *
 * One definition, used both to read the section out and to mark it on screen,
 * so what the folder shows and what the note paints cannot drift apart.
 */
export function nextTimeSections(root: ParentNode): { heading: Element; lines: Element[] }[] {
  const sections: { heading: Element; lines: Element[] }[] = []
  for (const heading of root.querySelectorAll('h1, h2, h3, h4, h5, h6')) {
    if (!isNextTimeHeading(heading.textContent ?? '') || heading.closest('[data-transcript]') !== null) {
      continue
    }
    const level = Number(heading.tagName[1])
    const lines: Element[] = []
    for (let node = heading.nextElementSibling; node !== null; node = node.nextElementSibling) {
      if (/^H[1-6]$/.test(node.tagName) && Number(node.tagName[1]) <= level) {
        break
      }
      if (!node.matches('[data-transcript], [data-recording], [data-flag-all], [data-provenance], details')) {
        lines.push(node)
      }
    }
    sections.push({ heading, lines })
  }
  return sections
}

/**
 * Paint every "Till nästa gång" section, so it stands out in the note the way a
 * filled-in answer does - see `[data-next-time]` in the stylesheet.
 *
 * Derived from the heading's text every time rather than stored as a choice:
 * a note written before this existed is marked the moment it is opened, a
 * heading renamed away from it loses the mark on the next keystroke, and a line
 * Enter cloned the attribute onto is put right by the same pass. The attribute
 * does reach disk with the next save, which is harmless - it is recomputed from
 * the text on every load.
 */
export function applyNextTimeSections(root: HTMLElement): void {
  const marked = new Map<Element, string>()
  for (const { heading, lines } of nextTimeSections(root)) {
    marked.set(heading, 'head')
    for (const line of lines) {
      marked.set(line, 'line')
    }
  }
  for (const element of root.querySelectorAll<HTMLElement>('[data-next-time]')) {
    if (!marked.has(element)) {
      delete element.dataset.nextTime
    }
  }
  for (const [element, kind] of marked) {
    const html = element as HTMLElement
    if (html.dataset.nextTime !== kind) {
      html.dataset.nextTime = kind
    }
  }
}

/**
 * What a note says to pick up next time: the lines under every "Till nästa
 * gång" heading in it - the user's own and the summary's - in order, each once.
 *
 * Parsed with DOMParser, which builds an inert document: the note's pictures
 * are not fetched just to read a list out of it. A ticked checklist item is
 * left out, because it is done; so is the template's own prompt, which is a
 * question rather than something written.
 */
export function nextTimeOf(html: string): string[] {
  const doc = new DOMParser().parseFromString(html, 'text/html')
  const lines: string[] = []
  for (const section of nextTimeSections(doc.body)) {
    for (const node of section.lines) {
      const items = node.matches('ul, ol') ? Array.from(node.querySelectorAll('li')) : [node]
      for (const item of items) {
        if (item.getAttribute('data-task') === 'done') {
          continue
        }
        const copy = item.cloneNode(true) as Element
        for (const inner of copy.querySelectorAll('ul, ol, [data-at-label]')) {
          inner.remove()
        }
        const text = (copy.textContent ?? '').replace(/\u200b/g, '').replace(/\s+/g, ' ').trim()
        if (text.length > 0 && text !== NEXT_TIME_PROMPT && !lines.includes(text)) {
          lines.push(text)
        }
      }
    }
  }
  return lines
}
