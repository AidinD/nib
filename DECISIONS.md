# Nib - decisions

Newest first.
Each entry records the decision, what else was considered, and why the choice was made.

## 2026-12-22 - The corner box really is left out of screen captures (0.25.7)

**What was wrong.** The box was said to be out of screen shares since 0.25.1 and
was not. `setContentProtection(true)` was called once, when the window was made
and before it was shown. Asked directly, Windows had the box as an ordinary
window (display affinity 0) the first time it came up, while it stayed up, when
brought back after ×, and for the next capture. Electron reports nothing either
way, and "not verified" in the entry of 2026-12-07 was the only sign of it.

**The rule.** On this Electron the protection holds only when asked for after the
window is shown, and hiding the window drops it.

**Decided.** `showCornerBox` in main/windows.ts is the only thing that puts the box
on screen: it shows it and then protects it. The call at creation is gone.
`test/corner-protected.test.mjs` fails if anything else in the main process shows
a window without focus or sets the protection.

**Rejected.** A second `setContentProtection` beside the existing show: right today,
and forgotten by the next place that shows the box. Protecting it on the window's
own `show` event: the same effect with the order hidden in an event.

**Verified.** `test/e2e/corner-share.steps.mjs` reads the affinity from Windows at
those four moments: 0, 0, 0, 0 before the change and 17 (left out) at all four
after it.

**Not verified.** A real share in Teams or Zoom. Between the show and the protection
there is a moment, too short to measure this way, when a capture could take a
frame with the box in it.

## 2026-12-21 - A Sign in button where a summary finds Claude Code signed out (0.25.6)

**The ask.** "jag får detta i nib, vore trevligt om jag kunde få någon slags
logga in knapp" - the summary's notice said Claude Code was signed out and to
run `claude auth login` in a terminal, with only Dismiss beside it.

**How `claude auth login` behaves (2.1.291, measured).** It prints "Opening
browser to sign in…", opens the OAuth page in the default browser, and at the
same time prints "Paste code here if prompted >" and reads stdin: when the
browser shows a code instead of calling back, typing it into the terminal is
the only way to finish. After "Login successful" it waits for Enter.
`claude auth status` exits 0 when signed in and 1 when not (also in the CLI
reference). A signed-out `-p` call says "Not logged in · Please run /login", or
"Failed to authenticate: OAuth session expired…" when the session expired.

**Decided.**

- **The login runs in a visible terminal window**, Claude Code's own, never
  hidden: hidden, the paste-a-code branch has nowhere to type and hangs. Nib
  never sees a credential - it learns only what `claude auth status` says.
- **Success is read from the status, polled every 2 s**, not from the window
  closing: the window waits for Enter after signing in, and the summary should
  not. The window closing answers the other question - given up on - and then
  the notice says "The sign-in window was closed before signing in had
  finished." with the button still there as "Try again". Ten minutes without
  either is given up on too.
- **One owner**: `src/main/sign-in.ts` holds the one sign-in under way, so two
  notices, or two clicks, share one window and one answer. The launcher and the
  status check live in keel (`signIn`, `signedIn`, keel 0.1.30) next to the
  binary resolution, because every app in the suite that asks Claude gets the
  same message; `ask` now marks that failure `signedOut: true`, so nothing
  matches on wording outside keel.
- **Once signed in, the summary runs again by itself**, with the same source,
  model and kind of conversation - for the note that asked only; moving to
  another note drops the notice and the retry with it.
- **`start` then `cmd /c`, not `start` on the binary.** `start` runs a `.cmd`
  under `cmd /K`, which leaves the window open after the script ends, so with
  an npm-shim Claude Code (or the test's stand-in) the close was never seen and
  the notice waited forever. Found by the e2e.
- The summary is the only place Nib shows the signed-out message: it is the
  only caller of `ask`.

**Tests.** keel: `sign-in.test.mjs` (faked processes - the window's command
line, status decides, closed window, timeout, never rejects). Nib:
`test/e2e/sign-in.steps.mjs` with a stand-in `claude` (`fake-claude.cmd`,
through `KEEL_CLAUDE_BIN`) that is signed out until its `auth login` runs, in
the same `start /wait` window: notice and button, a window closed early, two
asks sharing one window, and the summary in the note after signing in - on the
dev build and the packaged one. Once by hand against the real claude.exe on the
packaged build, signed out through a scratch `CLAUDE_CONFIG_DIR`: the button
opened `claude.exe auth login` in a Windows Terminal window and the OAuth page
in the browser; the login was closed by PID, never completed, and the notice
said so.

## 2026-12-16 - Undo after every delete, and no question before deleting a note (0.25.5)

**The ask.** "behöver en bekräftelseprompt på delete så man inte råkar ta bort
något, alternativt en undo".

**What was there.** Every delete already asked first, in the app's own dialog
with Cancel focused: a note, a category (saying how many notes and
sub-categories go with it), a sub-category, a tag. Templates asked inline; the
transcript's ×, throwing the audio away and trimming a recording asked in the
editor's. And every one said "deleted for good", which for a note was true: the
file was unlinked on the click, and five seconds later the asset sweep took any
image only that note used. So the protection asked for was in place, and the
accident happened through it - which is what a confirmation on every delete
turns into: a second click made by habit.

**Decided.**

- **Undo after every delete** that the sidebar or the list makes: a note, a
  category with everything in it, a sub-category, a tag. "Deleted <title>",
  an Undo button and Ctrl+Z, for eight seconds, with a bar running out. Undo
  puts it back exactly: in the same place in its list, in its sub-category,
  with its file back byte for byte, its images, its pin, and open again if it
  was open. `lib/undo.ts` takes what goes out of the index with its position
  and puts it back into the index as it is now, so whatever changed in the
  seconds between is kept.
- **The file is held in memory, not in a trash folder.** `deleteNote`
  (storage.ts) still takes the file off disk at once - a deleted note should be
  gone from the synced folder on every machine - and keeps its text in the
  main process until the renderer says the undo has expired (a 60 s timer is
  the backstop). Nothing deleted lingers on disk or in the sync, and a Nib that
  quits inside the eight seconds has deleted the note, which is what was asked.
  The asset sweep counts a held note as referring to its images; without that,
  the sweep five seconds after a delete took them before Undo could bring the
  note back. Recordings needed nothing: they are swept at startup only.
- **No question before deleting a note** any more. It is the delete made most
  often, the one a confirmation trains people to click through, and the one
  the undo covers completely.
- **A category still asks first**, and so do a sub-category and a tag. The
  category's question is the one place the app says something worth reading
  before deciding - how many notes and sub-categories go with it - and it now
  ends by saying Undo brings them back. The other two are rare and say what
  happens to the notes; they keep their question and get the undo as well.
- **Ctrl+Z only outside the editor.** Inside it, Ctrl+Z is the editor's own undo,
  and a note coming back while a sentence is being corrected would be the wrong
  surprise; the button works from anywhere.
- **Unchanged**: templates (their inline question, nothing to undo with), and
  the editor's own deletes - the transcript's ×, throwing the audio away,
  trimming - which keep their questions. Throwing audio away is the one
  delete in the app that cannot be undone, and its question says so.

**Tests.** `test/undo.test.mjs` - positions, sub-categories, what changed in
between, nowhere left to put it. `test/e2e/undo.steps.mjs` - a note deleted
and brought back by the button after the sweep has run, file byte for byte and
its image still there; a category asked about and brought back by Ctrl+Z with
its sub-category and notes in order; the open note opened again; and a delete
left alone - the offer gone after eight seconds, Ctrl+Z then doing nothing, the
image swept.

## 2026-12-11 - The words go ahead of who said them (0.25.4)

**The ask.** "voice separeringen tar väldigt lång tid. Tidigare fick man vänta på
transkript som tog lång tid men nu behöver man även vänta på talseparationen
som tar ännu längre tid". The block read "Recording · the words are done ·
separating voices… about 5 min", and the transcript was not in the note.

**Measured first**, on this machine (i5-9600K, six cores; RTX 3070), on
synthetic two-channel calls made from Windows' TTS voices (scratch, never
committed), Swedish model, each step alone and then both at once:

| call   | words alone | separation alone | one after the other | side by side |
|--------|-------------|------------------|---------------------|--------------|
| 30 min | 304 s       | 342 s            | 646 s               | words 443 s, all 443 s |
| 60 min | 418 s       | 575 s            | 993 s               | words 1252 s, all 1252 s |

"Separation" is the levelled mix and sherpa-onnx with five threads, as a call
runs it. In the app, the same 30-minute call in English, 0.25.3 and this change
run back to back:

| build  | words in the note | labels in the note | separation |
|--------|-------------------|--------------------|------------|
| 0.25.3 | 408 s             | 408 s              | 299 s      |
| 0.25.4 | 109 s             | 411 s              | 302 s      |

and in Swedish, this change: words at 197 s, labels at 672 s. The labels come
when they always did; the words come five minutes sooner on a 30-minute call,
and for the hour, by the measurement above, about nine and a half (418 s
instead of 993).

- **Did the separation get slower?** Not that anything shows. keel 0.1.29
  (2026-11-16) is where keel's diarize module began, not a change to an older
  one; what changed for calls is 0.24.22 (2026-12-01), which started separating
  a call's voices at all, after its words. Before that a call's transcript was
  labelled by channel and in the note when whisper finished. The wait is that
  step, added - not the step getting slower.
- **The estimate was wrong.** The page said a tenth of real time. In the app it
  is 0.17 to 0.26 across five runs of the 30-minute call (299 to 475 s - the
  spread is whatever else the machine was doing); outside it, 0.16 to 0.19. A
  50-minute call said "about 5 min" and takes eight to thirteen.

**Decided.**

- **The words go to the note the moment whisper has them**, labelled by what is
  known at once - the microphone side and the far side for a call, as before
  0.24.22; nothing for a recording with one microphone - and the labelled
  transcript replaces them when the separation is done. The owner is
  `src/main/transcription.ts`, which sends `transcribe:words` between the two
  halves; the renderer puts them in with `putTranscript` (lib/notes.ts), on
  screen or on disk, marking the block `data-labels="pending"`.
- **It replaces the wait-for-everything flow, which is removed** rather than
  kept beside it: nothing about the result was worth waiting for that the
  words-first flow does not also deliver, a few minutes later, in the same
  place. A separation that finishes before the words - a short file, a
  missing model - sends nothing early, so there is still only one answer when
  there is nothing to wait for.
- **The block says what is still coming**: "words ready, speakers still being
  separated (~N min)", counting down from `SEPARATION_RATE` (0.3: the top of
  the in-app range, rounded up), then "about a minute", then "taking longer
  than estimated" - never sitting on "1 min".
- **The separation's deadline is longer**: 120 s plus the length of the
  recording, from half of it. Half was five times the old estimate and only
  twice the real rate; it cost little while the words waited too, and now a
  deadline that runs out costs only the labels.
- **Never flashes broken.** The labelled transcript is put in place of the
  early one in one step, keeping it open if it was opened; there is always
  exactly one. Removed with its × in between, it stays removed - the labels do
  not bring it back, and the block offers to transcribe again. Nothing else can
  change it in between: a transcript is not editable text.
- **A separation that fails keeps the early labels and says why**, the same
  `callWhy` / `voicesWhy` as before. Nib closed in between keeps the words, and
  the block says "Nib was closed before the speakers were separated"
  (`forgetStaleTranscribing`).
- **Not side by side.** The words are on the GPU and the separation on the
  CPU, so running them together looked free; measured, it made the words late -
  44% later for 30 minutes, three times later for an hour, and the hour's
  everything later than one after the other. The separation's five threads take
  the cores whisper feeds the GPU with. `SEPARATE_BESIDE_WORDS` keeps the
  switch, off, because the answer belongs to the machine: one with more cores
  should be measured, not assumed.

**Not fixed here, found on the way.** On the 30-minute fixture a few of the
owner's lines come out as a far-side voice (`v1`) - a few, the same
lines on 0.25.3 and on this change, so it is the labelling, not the delivery.
The 60-minute fixture on 2026-12-07 had none. A follow-up, with the fixture as
the reproduction (scripts/make-call-fixture.mjs makes the short one; the timing
ones were made the same way, scratch only).

**Tests.** `call-voices.steps.mjs` checks the words going ahead - labelled by
side, the block saying what is coming, exactly one transcript in the note the
whole time, still open after the relabelling - and prints `words at` and
`labels at`. `NIB_E2E_CALL_LANGUAGE=sv` times it in Swedish, and
`NIB_E2E_LOG=1` keeps the app's `[nib]` lines in a run.mjs run.

## 2026-12-09 - Nothing is sent to a page that is gone: sendToPage (0.25.3)

**What happened.** From 0.25.0 every close of Nib ended in a native dialog, "A
JavaScript error occurred in the main process": `TypeError: Object has been
destroyed`, from `send` in `updateReplayKeys`, called by `forgetListening`, called
by a webContents 'destroyed' handler.

**The cause.** The main window's 'destroyed' handler forgets the listening
buffer (it lives in that page), which updates the keys, which tells every main
window the new keys - the closing one included. As a window closes, its page is
destroyed first, and 'destroyed' fires while `window.isDestroyed()` is still
false. Every send in the main process guarded on the window, never on its page,
so this one passed the guard and threw.

Reproduced before fixing, by a close that waits for the app to quit (below):
the packaged 0.25.2 failed closing idle and closing while listening; the dev
build failed closing while listening, while recording, and while a buffer save
was being written. The dev build closed idle cleanly before the fix, and why it
differs from the packaged one there was not run down - both close cleanly after.

**Decided.**

- **What must always be true: a message from the main process goes to a page
  only while that page is alive.** The owner is `sendToPage` in
  `src/main/windows.ts`, which checks the window and its webContents and is
  now the only `webContents.send` in the main process. `test/main-sends.test.mjs`
  fails on any other.
- **Not a try/catch around the send.** The throw was correct - something was
  sending to a page that no longer existed - and swallowing it would also have
  swallowed the next real mistake of that kind. A send to a page that is gone
  has nobody to tell, so skipping it loses nothing; anything else that goes
  wrong in a send still throws.
- **The 'destroyed' handler stays** where it is. Forgetting the buffer when its
  page goes is right; it was the send further down that was wrong, and fixing it
  there covers every other path that ends in a send during a close (the corner
  box's state, the hidden flag, index changes, the update notice).

**How it is checked.** `export const closes = true` in a steps file makes the
harness wait for the app to quit on its own after the steps close it, and fail
if it does not - an uncaught main-process exception holds the process up behind
its dialog, which nothing else would notice since the page is gone either way.
`afterQuit(notebook)` then reads the scratch notebook from disk. Four scripts:

- `close-idle` - nothing running.
- `close-listening` - listening, the corner box up; the box goes with the app.
- `close-recording` - a recording started while listening: its note has the
  recording block, and the file holds the five seconds recorded.
- `close-saving` - closed while a 20 s buffer save is being written: the close
  waits for it, and the Inbox note and its 20 s file are there.

Closing while listening without saving discards the buffer, as it always has:
it is held in memory, and nothing was asked to be kept.

**Two harness fixes came with it.** A CDP call left unanswered by a page that
closed now fails instead of hanging; hanging let Node exit mid-script and look
like a failure, one run in four. And `scripts/e2e.mjs` now refuses to start
unless NIB_DATA_DIR is under the temp folder: a shell carrying the user's own
NIB_DATA_DIR ran it against the real notebook four times on 2026-12-09, opening
and closing the window only - nothing was written, checked by modification
times. `test/e2e/run.mjs` is the way in.

## 2026-12-07 - The corner box takes real clicks: it may take focus (0.25.2)

**What happened.** 0.25.1 installed, the box showed, and a click on it did not
open Nib: "klick på den öppnar dock inte nib". No real click did anything on it
- not the card, not Bookmark, Save or ×.

**The cause.** The box was made unfocusable, so a click on it would not take the
keyboard from the call. On Windows a click on a window that is not active is
first put to the window as WM_MOUSEACTIVATE - should this activate you? - and
Chromium answers that for a window that cannot be activated with
MA_NOACTIVATEANDEAT: do not activate, and throw the click away. Measured by
sending the box that message: 4 (eat), against 1 (activate) for the main window.
Every e2e click passed because CDP puts the event into the page after that
decision is made, so none of them went where a mouse goes.

**Decided.**

- **The box is focusable** and still shown without taking focus. A click on it
  activates it, as a click on any window does, and that takes the keyboard
  from the call's window until the call is clicked again. The keys,
  Ctrl+Alt+B and Ctrl+Alt+S, remain the way to act without leaving it.
- **Open lifts Nib to the top of the ordinary windows** as well as focusing it:
  on top for an instant and back, unless pinned on top already. A real click
  activates the box, which gives Nib the right to take the foreground and makes
  focus() enough; the lift is for a click Windows did not count as input, where
  focus() is refused and only flashes the taskbar.
- **`test/e2e/corner-click.steps.mjs` clicks the box the way Windows does**,
  through `scripts/win-click.ps1`: the hit test, WM_MOUSEACTIVATE, and only if
  that does not say "eat", the button messages - to the window, not by moving
  the pointer (CLAUDE.md). It failed on 0.25.1 at the first click (mouse-activate
  4) and passes now: Bookmark bookmarks and is confirmed, Save files the buffer,
  the card brings a minimised Nib back and in front of other windows, × hides
  the box.

**Rejected.** Keeping the box unfocusable and catching clicks some other way:
Electron's window-message hook can watch WM_MOUSEACTIVATE but not change the
answer, and anything that can needs native code in the app. Handing the focus
back to the call after a click: Electron can only give it to the next window
down, which under a window on top of everything is not reliably the call.

**Not explained.** On 0.25.1 the owner found × worked and nothing else did. The
same probe on 0.25.1's settings answers alike for all four: an ordinary hit on
the page (HTCLIENT) and "eat" from WM_MOUSEACTIVATE, at the card, Bookmark,
Save and ×. So by the messages × should have been thrown away too, and what let
it through on his machine is not known. The fix does not rest on it: a
focusable window is the ordinary case, the main window's own, which answers
"activate".

**Not verified.** A physical mouse press on the box. The messages are the ones
Windows sends for a click, in its order, but the activation Windows performs
after "activate" - which is what gives Nib the foreground - is not something a
message can do. In the test the card brought Nib in front without it; with it,
focus() alone should be enough. Nib behind another window but not minimised is
not set up by the test: it would need the tester's own windows.

## 2026-12-07 - The corner box: listening and recording said on screen, and a bookmark seen to land

**The ask**, after the first real use of Listen (0.25.0; a 74 s save with two
bookmarks, transcribed about a minute later): "Kan vi få upp någon typ av
feedback på att ett bokmärke faktiskt sparas? kan vi också lägga till en ruta
som syns när inspelningen är igång, i nedre högra hörnet, ungefär som pompom har
(men att den går att trycka bort och hämta upp - så att jag kan gömma den om jag
t.ex presenterar skärmen)". And from the same test: the saved note said "click
to transcribe" for about a minute while it was being transcribed.

**Decided.**

- **A box at the bottom right of the screen** (`main/corner.ts`,
  `renderer/src/corner/CornerBox.tsx`) whenever Nib listens or records: what is
  running (Recording wins over Listening, and Listening says "paused" while a
  recording holds it), the time recorded or held, the bookmarks, and buttons for
  Bookmark and - while listening - Save. A click on the card brings Nib forward.
  Modelled on PomPom's pinned mini widget: frameless, transparent, always on top
  of the work area's corner, 280×92.
- **It never takes focus.** It is clicked from inside a call, and a bookmark
  button that took the keyboard from the call's window would be worse than none.
  (Undone in 0.25.2: an unfocusable window on Windows gets no clicks at all -
  see the entry above.)
- **A bookmark is confirmed on the box**, from any source - the key, the box,
  the strip - in amber for 2.5 s with a pulse ("Bookmarked", "Bookmarked · 3").
  The confirmation comes from the page after the bookmark is actually in the
  buffer or the recording, so it cannot say yes to one that was not taken.
- **× dismisses it**, and the capture carries on. It comes back from a "Show box"
  button on the Listen strip and on the recording bar. The dismissal lasts until
  the capture stops; the next Listen or recording shows the box again, so it is
  never off for good by accident.
- **A bookmark while it is dismissed shows it for those 2.5 s** and puts it away
  again. A bookmark that cannot be seen to land is the problem this exists for,
  and the box is not in a screen share either way (next point).
- **It is kept out of screen captures** (`setContentProtection`): Windows leaves
  it out of what Teams, Zoom, a browser or a screenshot sees. It is for the
  person at this screen, and presenting is when it must not be in the picture.
  Dismissing it is still there for the screen it covers. (It was not kept out
  until 0.25.7 - see the entry of 2026-12-22.)
- **What happens to audio already taken is said on it**: "Saving… 40%", then
  "Transcribing… 63%", "Transcribed · separating voices…", and "Transcript ready"
  - from the main process, which runs the transcription, so a save from
  Ctrl+Alt+S with Nib behind the call shows its progress too.
- **A note opened while its audio is in whisper says "transcribing…"** with the
  last progress, rather than "click to transcribe". The editor already knew
  which files were being transcribed; it now marks their blocks as working on
  load and puts back the last progress it showed.
- **Chromium's native occlusion tracking is off**
  (`--disable-features=CalculateNativeWinOcclusion`, in main/index.ts). With
  the box on screen, the main window restored by the quick prompt's Open note
  came back visible and focused to Windows but "hidden" to its own page: no
  animation frames, a window that would look frozen. `quick-record.steps.mjs`
  caught it three runs in three. Not the box's transparency, its content
  protection, its being unfocusable, nor `show` against `showInactive` - each
  tried alone, none changed it; this switch did. The cost is that a Nib window
  behind another keeps painting.

**Rejected.** A Windows notification for the bookmark: it would be in a screen
share, it lands in the notification centre to be cleared later, and Focus Assist
swallows it during exactly the calls this is for. A tray icon to bring the box
back: Nib has no tray, and one for this alone is a second place to look. A key
to show it: three global keys held while capturing is already the ceiling.
Remembering the dismissal across captures: a box hidden last Tuesday and
forgotten is a recording nobody knows is running.

**Verified.** `test/e2e/corner.steps.mjs`, in the built app with generated tones:
no box before a capture; Listen brings it up, saying Listening and counting;
a bookmark from the key and one from the box's button, each confirmed at once,
then counted; × hides it while listening carries on, the strip offers it back; a
bookmark while hidden shows it, confirmed, and puts it away; Show box brings it
back; Save from the box files the buffer, and the box said "Saving… 34%",
"Transcribing…", "Transcribing… 100%", "Transcribed · separating voices…",
"Transcript ready"; the saved note opened mid-transcription said "transcribing…"
and got its transcript when done; during a recording it says Recording, has no
Save, and confirms that recording's bookmark; it goes when the capture stops, and
the next Listen shows it again after a dismissal.

**Not verified.** A real mouse click on it: the box is a non-focusable window,
which Windows gives clicks to, but the e2e clicks inside its page. That it is
really missing from a real screen share: content protection is Windows'
`WDA_EXCLUDEFROMCAPTURE`, not tested against Teams or Zoom here. Where it lands
with two screens: always the primary one's corner. The physical keys, as before.

## 2026-12-07 - Listen: the last hour kept in memory, saved after the fact

**The ask.** The owner, in a call with Nib open and no recording started: "Efter
mötet inser jag att något viktigt sades och jag vill ha det i deras ord. Hur får
jag tag i det?" And, on the design: "vad händer om jag faktiskt vill spela in
något aktivt i nib? är den upptagen? blir det 2 inspelningar?"

**Measured first**, on this machine (i5-9600K, 6 cores; RTX 3070), before
anything was built:

1. **Did the capture open the devices per recording?** Yes. `startRecording`
   called `getUserMedia` and `getDisplayMedia` itself, and the record panel's
   level check opened its own pair, closed it, and the recording opened them
   again. Nothing could be shared.
2. **How long does an hour take to transcribe?** A 60-minute two-channel call
   made with Windows' TTS voices (scratch, never committed): whisper alone,
   182 s with the English model and 485 s with the Swedish one (KBLab large,
   q5_0, on the GPU). The voice labelling for a two-channel call comes after it,
   on the CPU, and is the larger part: the whole pipeline in the app, as a save
   runs it, took 1085 s for the English hour (one run), so about 15 minutes of
   labelling after 3 of whisper, with every line of the hour on the right side.
   A Swedish hour should be about 23 minutes; that sum was not run. Either way
   Nib stays usable while it runs - it is the same background transcription a
   recording gets.
3. **What does an hour cost in memory?** Encoded as two mono Opus streams at
   24 kbit/s through WebCodecs in Electron's own renderer: 18.2 MB for the hour
   (9.3 and 8.9 MB a channel), against 230 MB as the 16-bit samples a recording
   writes. Encoding the hour took 95 s of one core, so live it is about 2.6%.
   Decoding it back took 21 s.

None of the three made the design unworkable, so it was built as agreed.

**Decided.**

- **One capture** (`lib/capture.ts`). The microphone and the computer's sound
  are opened by whichever user comes first - the level check, a recording, or
  Listen - and closed when the last one lets go. Every user gets the same
  chunks in the same call. Starting a recording from the record panel no longer
  closes and reopens the devices either: the recording takes its share before
  the level check lets go of its own.
- **Listen is a button in the header**, off until pressed. On, it is a strip -
  a ring, how much is held, the bookmarks, Save, Stop - and a ring over the
  taskbar button (a recording keeps its filled dot, and wins when both are on).
- **The buffer** (`lib/replay.ts`, `lib/replay-store.ts`) keeps the last N
  minutes, 60 by default and 5 to 180 in Settings, as Opus packets sealed into
  ten-second blocks. Never written to disk until saved. Two mono streams rather
  than one stereo: at speech bitrates a stereo encoder may code the channels
  jointly, and the two channels being apart is what labels a call by voice.
  Checked after the round trip: two tones 9.5 dB apart came back 9.5 dB apart.
- **No transcription while listening.** Only on save.
- **Save** (the strip's button, Ctrl+Alt+S, or the Ctrl+Alt+, prompt) takes
  everything held out of the buffer in one tick - the buffer goes on listening
  from empty - decodes it into an ordinary two-channel recording file, files it
  in a new Inbox note titled with the span it covers (`2026-12-07 13:18–14:05`),
  and transcribes it at once, with the call labelling of any two-channel
  recording. The audio stays on the block. From the button the note is opened,
  as quick record opens its note; from the hotkey it is not, because that key is
  pressed from inside a call, maybe while typing elsewhere, and a note changing
  under the caret loses the sentence. A save of a note that is not open is
  transcribed anyway, and the words are written into its file
  (`transcribeBlock` takes an owner now, for exactly this).
- **A recording while listening** is the same capture that stops forgetting. In
  the one tick it starts, the buffer stops taking audio and the recording starts
  to: no chunk is in both and none is in neither. The record panel and the quick
  prompt offer where to start from while listening - now, 2, 5 or 15 minutes
  back, or all of it - and the recording then begins with that much of the
  buffer, decoded into the file before the live audio, which waits for it. What
  is older stays in the buffer; the buffer takes audio again when the recording
  stops. "Now" is the default: the buffer may also hold the conversation before
  this one.
- **Bookmarks** (Ctrl+Alt+B) - while listening, or during any recording. Two
  presses in the same second are one. Carried into the saved or the reaching-
  back recording at their second in the file, shown on the block as a count
  until it is transcribed, and in the transcript as an amber bar on the line
  that was being said when it was pressed (the last line to have started by
  then), with a count in the transcript's summary line. Forgotten with the
  audio they were in.
- **The keys are registered only while they mean something**: Ctrl+Alt+S while
  listening, Ctrl+Alt+B while listening or recording. Both are free on a Swedish
  keyboard's AltGr (E and M are not). A key another program holds is said on the
  strip's tooltip with a "!".
- **Stop asks first** when more than a minute is held, and so does the window's
  close button: both forget it. Save does not ask; nothing is lost by it. A
  shorter length in Settings applies from the next Listen, so a slider dragged
  past 5 on its way to 30 does not forget 55 minutes on the way.
- **A recording's lead goes to a side file**, `<recording>.lead`, and is joined
  in front of the live audio when the recording stops. The first version held
  the live chunks in memory until the lead was decoded - an hour of lead is
  about 20 s of decoding, and a crash in that window would have lost the live
  audio too. Now the live audio goes to disk from its first chunk, as any
  recording's does. Stray `.lead` and `.joining` files are swept at start.
- **Decoding a saved hour yields through a MessageChannel, not a timer.** A
  minimised or hidden window throttles timers to one a second, and a save
  from the hotkey is pressed exactly when Nib is not in front; the decode of an
  hour would have taken hours. Checked: a save with the window minimised.
- **Closing Nib waits for a save in progress** (up to two minutes) as it waits
  for a recording to stop, so a save from the hotkey followed by a quit does not
  leave half a file.
- **The capture follows the default devices.** It can live all day now, so a
  headset plugged in at lunch must be picked up and one unplugged must not leave
  a silent channel. A change of the Windows default input or output, or a source
  that ends on its own, opens that side again on the current default into the
  same audio graph: the buffer and any recording carry on, and the samples
  switch between two chunks. Only a reopening that fails is said on the strip.
- **A saved buffer is titled by the wall clock** of the audio it holds, not by
  "now minus its length": a recording that held the buffer in the middle would
  otherwise make the span start too late. The buffer keeps a wall-clock anchor
  each time it takes audio again.
- **A save that fails part-way keeps what was decoded**, says so, and is still
  transcribed; a save that produced less than a second is removed with its note.
- A saved buffer is not offered the call-end summary prompt a recording gets:
  it is not the end of anything.
- Known: a saved buffer that spans a recording joins the audio before it and
  after it with no mark at the seam - the recording itself has that stretch.

**Rejected.** A second recorder beside the existing one - two openings of the
same devices, two clocks, and a recording that is not "the buffer, kept". Live
transcription while listening - a machine doing speech recognition all day for
the one sentence that matters. Holding the buffer as samples - 230 MB an hour.
Keeping the saved minutes in the buffer as well - the next save would transcribe
them again.

**Verified.** `test/replay.test.mjs`: what is held and forgotten, the cut a
reaching-back recording makes and that the timeline stays gapless, where a
bookmark lands, the 48-to-16 kHz decimation across chunks, the transcript's
marked line. `test/e2e/listen.steps.mjs`, in the built app with generated tones
for the two captures: Listen on; a bookmark; a recording started from the
Ctrl+Alt+, prompt with "all" chosen, while listening - the devices opened once
for both, the buffer held, the file 16 s for 10 s held plus 5 recorded, both
bookmarks at their seconds; after the stop a hotkey save of only the 6 s since,
without changing the note on screen; the saved file 16 kHz two-channel with the
microphone's tone on the left and the call's on the right at their levels;
transcribed though its note was not open; a change of the default microphone
and a loopback that ended, each opened again once, with the old device let go
and the buffer then holding the new tones; a hotkey save with the window
minimised, done in under two seconds; Save from the button opening the note;
Stop closing the devices. With `NIB_E2E_CALL` it also plays the TTS call from
`scripts/make-call-fixture.mjs` through both captures, listens to it, saves, and
reads the transcript: the call's words, the bookmark on the owner's line that was
being spoken, and the owner as "Jag" with the far side's two voices as two
speakers.

**Not verified.** A real call through a real microphone and loopback. The
physical key presses: the e2e scripts call what the keys call, and the
registration is real and logged. Listening for hours (the memory is measured for
an hour; the bound is the setting). A real device change: the test changes what
Chromium would report and checks that the capture follows; whether Windows'
loopback capture already follows a new default output on its own, and whether a
real unplug fires the events the test fakes, is not known. A save while another
recording is being transcribed runs two whisper processes on the GPU at once.

## 2026-12-02 - A call's voices are put on a side one by one, and a fallback says so on the block

**What the first real call showed.** On a 26-minute two-person call, 0.24.22's voice
labelling did not run, and nothing on screen said so. The separation returned
56 voices for two people. The labeller looked for the one voice nearest the
microphone and compared it with the runner-up. The runner-up was another
fragment of the owner, so it decided "not a call" and kept whisper's channel
labels. Only the level log knew.

**Decided.**

- **Side first.** Each voice is put on a side on its own, by its lead (unchanged:
  the 80th percentile of mic minus speakers over its speaking frames). At least
  +6 dB is the owner and at most -6 dB is the far side. A voice in between keeps
  whisper's label per line. However many fragments the owner comes in, all are
  "Jag"; the far side's fragments are the far side. On that call the sides were
  +11 to +45 dB and -6.2 to -39 dB: nothing in between, but the nearest far
  voice only 0.2 dB inside the line.
- **The far side is split into people only when the separation has shown it can
  count.** The owner is one person, so the test is whether his side came out as
  essentially one voice (its largest holds 80%). Only then are far voices that
  each hold 15% of the far side's time, and ten seconds, taken as people: two to
  four of them, together covering 80%. Otherwise the far side is printed as one
  person under its name, as before 0.24.22. On that call the owner's largest
  voice held 56% of his side, so the one remote person stays one. Without the
  test, the two biggest far fragments (2064 and 1663 frames) would have become
  two speakers for one person.
- **A fallback is visible.** When the voices of a two-channel call are not used,
  the recording's block reads "labelled by channel only: <reason>". That covers
  levels unreadable, models missing, separation failed, no voice clearly on the
  speaker channel, and none clearly nearer the microphone. The reason also goes
  to the console and, where the levels could be read, the level log. A
  one-channel recording is not a call and says nothing. The reason is shown while
  the block is a transcribed recording; once the audio is discarded the block no
  longer shows it, and the level log keeps it.

**Re-checked against that call's level log.** I applied the new rules to the
logged voice table. They would have run: the owner as 20 voices (2412 frames),
the far side as 36 voices (5841 frames) printed as one person, and no voice left
on neither side. Which way each line would then go depends on where the
separation placed it, and the log does not keep that. The six lines the owner
found wrong are short lines at a change of speaker (PLAN, item 10). Whether
voice placement gets them right is not known until the next call is
transcribed again.

**Known limits, found in review and not solved by this.**
- A fragment of the owner's own voice that the separation forms from a bad
  stretch alone - his voice coming back through the speakers, or the microphone
  down - has a far-side lead and is printed as the far side. Nothing on the levels
  tells it from a real far-side voice. The owner being split up does at least stop
  the far side from being counted into people, so such a fragment cannot become a
  separate "Speaker".
- The lead is read at the 80th percentile so that the owner survives a long bad
  stretch, which leans every voice toward the microphone side. A small far
  fragment made mostly of the owner's interjections at a change of speaker can
  land on his side.
- A far side that is very quiet on the loopback (around -40 dBFS) with a noisy
  microphone can read as microphone-side in its pauses.

**Tested.** A unit fixture with the owner in five fragments and the far side's one
person in three (two of them large) fails on 0.24.22 and passes now: every
owner line is "Jag" and the far side is one named person. The earlier synthetic
cases and the real-engine TTS call (two far voices, the owner one voice) still
split the far side into two.

## 2026-12-01 - A call is labelled by voice, and the channels only say which voice is the owner

**The problem.** The owner records calls with a desk microphone and desk
speakers, and has decided that is the setup: no headset. Two faults on a real
three-person call: everyone on the far side came back as one person, because a
two-channel recording was labelled only by which channel was louder; and for the
last part of the call the owner's own lines were all handed to the far side,
because his channel lost to the speaker channel for that whole stretch. The cause
of that stretch could not be measured: the audio had been discarded before anyone
asked. What the labels themselves showed (kept out of this repo) was consistent
with either the speakers winning or the microphone dropping.

**Decided.**

- A two-channel recording is transcribed as before, then its two channels are
  mixed - each levelled over ten-second windows, capped at +24 dB, so a channel
  that drops is still in the mix - and the voices separated with the same models a
  one-microphone recording uses (`shared/call-voices.ts`, `main/call-levels.ts`).
- The channels decide one thing: which voice is the owner's. For each voice, the
  microphone's lead over the speaker channel is measured on the frames where that
  voice is actually speaking (within 15 dB of its own loudest tenth, so the room
  noise in its pauses does not count), with both channels floored at -70 dB, and
  read at the 80th percentile. The voice with the highest lead is the owner if it
  beats the next by 6 dB, if the next is louder on the speaker channel than on
  the microphone (otherwise nobody is on the call - a meeting in the room with
  nothing playing - and "nearest the microphone" would only mean "loudest"), and
  if each has at least two seconds of sound, so a laugh cannot compete.
- **Why the 80th percentile and not the median:** the bad stretch on that call was
  more than half of it. A voice in the room still has moments where it is clearly
  nearest the microphone, and a voice on the call never has one, since it reaches
  the microphone only through the room. Checked on a synthetic call with two thirds
  of the owner's lines in a bad stretch: the owner's lead +53.9 dB, the far voices
  -20 dB.
- **The voice, not the channel, decides each line.** The owner's lines print as the
  microphone side ("Jag"). One far voice prints as the far side's name, as before.
  Two or more print as Speaker 1, Speaker 2 and are named like a one-microphone
  recording's voices.
- **When it cannot tell, the old labels stand.** That covers fewer than two voices,
  no voice 6 dB clear, nobody on the speaker channel, or the models missing. The
  console and the level log say why. A one-channel file is not a call and is left
  alone without a log. A far-side line no voice was placed on prints as `?` when
  the far side is several people, not under one far-side name.
- **Every two-channel recording leaves a level log.** It is written when the
  recording stops, as `<userData>/recording-levels/<recording>.json`: one dB value a
  second for each channel, plus the share of seconds the microphone was louder.
  Transcribing rewrites it from the audio as it is then, a trim included, with what
  the labeller decided. It holds no words, is tens of kilobytes for a long
  meeting, and stays when the audio is discarded, so the next time a stretch goes
  wrong it can be measured. It is on this machine only, not in the synced notebook.
- **The audio is read a slice at a time, never whole.** The mix for the separation
  goes to `<userData>/call-mix/`, which is emptied before every run and at every
  start, so a run that dies part-way leaves no copy of the call behind. Measured on
  a 90-minute file: levels in 0.5 s and the mix in 1.7 s, with the main process
  never held for more than 19 ms.
- **The summary is told the mixed case in one sentence.** The user is the microphone
  side, and the far side is split into named voices.

**Tested.** Unit tests on synthetic levels and voices cover:
- two far voices;
- a bad stretch at 40% and at 60% of the owner's lines;
- the microphone going quiet;
- the fallback;
- the cases a review found: a meeting in the room with nothing playing, room
  noise in the far side's pauses, a one-second extra cluster, and an unplaced
  far-side line.

`test/e2e/call-voices.steps.mjs` runs the real engines on a TTS call made by
`scripts/make-call-fixture.mjs` (opt-in, never committed). It passed with the bad
stretch at a third and at two thirds of the owner's lines.

**Not solved by this.**
- Words whisper never heard cannot be labelled. A microphone that goes fully
  silent loses the owner's words, not just their label.
- If the separation hears the owner as two voices - his direct microphone and his
  voice coming back through the call sound different enough - the second is
  printed as a far-side Speaker. The test fixture puts the identical waveform on
  both channels, so it cannot show this; the next real call can (PLAN, item 10).
- Names given to Speaker numbers are carried to a new transcript by number, and a
  different run can number the far voices differently.
- Existing transcripts are not relabelled until "transcribe again" is clicked on a
  recording whose audio still exists.

## 2026-12-01 - Tab in a column moves to the next column, in a list too

**The decision.** The owner's: "Tab ska hoppa till nästa kolumn" - Tab should move
to the next column. Until now a list inside a column kept Tab's older meaning and
nested the item, so a column ending in bullets had no key to the next column at all,
and Tab there produced a nested bullet instead.

**Decided.**

- Inside a row, Tab moves to the end of the next column and Shift+Tab to the end of
  the previous one, whatever line the caret is on - a paragraph, a bullet, a
  checklist item or a nested item. The item itself is never indented or taken out.
- Tab at the last column and Shift+Tab at the first do nothing. The row is not a
  loop, and the key never leaves it, which is how Tab in a row already behaved.
- Outside a row nothing changed: Tab nests a bullet, Shift+Tab takes it out.

**What that costs.** Tab was the only way to indent a list item, and Shift+Tab the
only general way out. Inside a column there is now no way to nest a bullet, and only
a FIRST item of a sub-list can be taken out (Backspace at its start); a later nested
item cannot - Backspace there joins it to the item above. A nested list can still be
written outside the row and made into one - select it and press Columns - which keeps
its nesting, but only as the first column of a new row. If indenting inside a column
turns out to be missed, the next step is a second key for it, not giving Tab back.

**Found in review and fixed with it.** Landing at the end of a column that ended in a
list put the caret on the `ul` itself, between items, and the next Tab could not tell
which column it was in: Tab, Tab stopped there. The caret now goes into the column's
last line. A column ending in a divider, drawing or recording gets an empty line to
land on. A slash menu open on the line left behind is closed on the hop.

## 2026-11-29 - A column is a hard edge for lists, and the row's strip floats

**The reports.** "A bullet on the top line of the right column ends up as the last
line of the left column - maybe it's linked to the bullets in the left one." And:
"the column menu makes everything jump."

**Measured.** With the left column ending in a list, `- ` or the Bullets button on
the first line of the right column joined the new item onto the left column's
list and deleted the emptied right cell: the row lost a column. Chromium's list
commands join a neighbouring list chosen by where the caret can go, which crosses
from one cell into the next. The strip ("Columns 2 3 Back to text") stood in the
flow above the row, so the note moved down by its height when the caret entered
a row and back up when it left.

**Decided.**

- Every list command the editor issues goes through `listCommand`, which gives
  each cell an empty line at both ends for the length of the command and takes
  them away after. An empty line is not a list, so there is nothing across the
  edge to join - on the left, on the right, or below the row. Fencing rather than
  building lists by hand keeps Chromium's own handling of multi-line selections
  and its undo entry.
- The strip is an overlay on the row's top-right corner, measured from the row
  and re-measured on scroll, resize and edits. It takes no space, so nothing
  moves. It keeps the caret where it was when clicked. From the keyboard the same
  things are the Columns toolbar toggle and Backspace at the start of the row.

## 2026-11-27 - A column always holds lines, and a row is left the way it was entered

**The ask.** Three reports at once: columns were hard to get rid of; lines
selected and Columns pressed should become the first column, with the second
empty; and bullets did not work in the right-hand column.

**What was measured.** From a fresh row, `- ` and the Bullets button both made
bullets in either column, so the right-hand failure was not a rule that only the
first column had. What did break, in both columns: turning Bullets off inside a
column left the text loose in the cell (`<div data-col><span style=...>A</span>`).
From there `- ` stayed a dash, because the shortcut finds no line to turn into a
list, and Enter cloned the cell into a third column. The Bullets button also left
`<p><ul>` behind, which reloads as an empty line on each side of the list. And the
row's controls showed up only on a click, as a red "Remove" that reads as
deleting the text.

**Decided.**

- A cell holds blocks and nothing else, put right after every edit and on load
  (`tidyColumnCells`): loose text becomes a paragraph, a `br` ends a line, and a
  span that only carried Chromium's inline style is dissolved. That fixes the
  cause, not the case: whatever Chromium does next in a `div`, the column is back
  to lines before the next keystroke reads it.
- The list buttons normalise like the typed `- ` already did, so no `<p><ul>`.
- Columns is a toggle, like Bullets: lit in a row, and pressed there it turns the
  row back into lines, column by column. The row's strip follows the caret, so a
  row reached by keyboard has it too, and says "Back to text", not in red.
- Backspace at the start of the first column takes the row apart, keeping
  everything, the way Backspace takes a quote off. At the start of a later column
  it moves to the end of the previous one; Delete at the end of a column moves to
  the start of the next. Neither ever merges cells, which is still what the old
  refusal was protecting against.
- Columns with a selection wraps the whole blocks the selection touches into the
  first column and puts the caret in the empty second one. A selection ending at
  the very start of a line (triple-click, Shift+Down) does not take that line. A
  selection that includes a row falls back to adding a row below, since rows
  never nest.

**Not changed.** Tab inside a list in a column still indents rather than moving
to the next column - the older meaning, and nesting is what Tab does in every
list. Worth revisiting if the owner's right-hand bullet report turns out to be
that.

## 2026-11-27 - The language is chosen when transcribing, not when recording

**The ask.** "The recording asks for a language, but the choice should really move
to when it is transcribed." It also mattered for Ctrl+Alt+,: a quick recording must
not stop to ask.

**What made it possible.** Transcription never ran live. It runs after the
recording stops, when the block is clicked (or at once for an import), and reads
the language off the block's `data-language` at that moment. Asking at Start only
put a label on the block early.

**Decided.**

- Starting a recording - the Record panel and the Ctrl+Alt+, prompt - asks
  nothing. The block is labelled with the language last transcribed in
  (`lib/language.ts`, per machine in localStorage), Swedish until there is one.
- Before transcribing, the language on the block is a switch: a click flips
  Svenska/English and transcribes nothing; a click anywhere else on the block
  transcribes in whatever it says.
- A transcribed block offers "transcribe again **in English**" (or Svenska)
  beside "transcribe again", for the guess that was wrong. It replaces the
  transcript, the same as transcribing again already did.
- Import keeps its toggle, starting on the last language: an import is
  transcribed the moment it is saved, so its panel is the transcription's moment.

**Rejected.** Auto-detection. The two models are language-specific - the Swedish
one is not a multilingual model told "sv" - so detecting would mean running one
model to pick the other, on every recording, for a choice that is one click on the
block and right by default most of the time.

## 2026-11-27 - Ctrl+Alt+, records from anywhere, into the Inbox

**The ask.** Jot's quick capture (Ctrl+Alt+.) for Nib, one key to the left: a
hotkey that starts a recording from anywhere, maybe with a name, landing somewhere
it can be moved from to the right note afterwards.

**Decided.**

- **The key** opens a small prompt over whatever is on screen, the way Jot's does:
  a name field and Enter - no language, see the entry above.
  Enter on an empty field records too - a name is never in the way of starting.
  Escape or a click elsewhere puts the prompt away. The main window is not brought
  forward; the point is to start recording without leaving the call.
- **Where it lands**: a new note in a folder called **Inbox**, made the first time
  and found again by name. Titled with the typed name, or with the date and minute
  (`2026-11-27 14:05`) - not the date alone as an untitled note gets, because two
  recordings in a day are the ordinary case here. The note is opened in the main
  window, so it is in front of you when you get there.
- **Moving it** uses what Nib already has, nothing new: the recording block's own
  Move (block, transcript and marks travel together, the audio file is renamed),
  or dragging the note's card to another folder.
- **Pressed again while recording** - any recording, also one started from the
  Record button - the prompt shows that recording instead: its time and its note,
  with Enter to stop, Escape to leave it running, and Open note. Two presses to
  stop, never one: a stray key must not end a meeting.
- **Seeing that it runs**: an orange dot on the taskbar button for as long as
  audio is being written, however the recording was started, plus the recording
  bar that was already there. Nib has no tray icon and this did not seem reason
  enough to add one.
- **A recording goes into the note it was started in.** Before, the block went
  into whichever note was on screen at Stop, while the audio file still carried
  the first note's id - leaving the meeting's note during the meeting filed it
  wrong. Quick record makes leaving the Inbox note the ordinary case, so this was
  fixed for every recording: if the owning note is not open, the block is written
  into its file, the way the transcription path already patches a note that has
  left the body. Changes the in-app Record button too; that is the intent.

**The key on a Swedish keyboard.** Ctrl+Alt is AltGr there, so the hotkey also
takes AltGr+, system-wide. That is safe: the comma key has no AltGr character on
that layout. (AltGr+2..0, +, < and ¨ do - @ £ $ € { [ ] } \ | ~ - and must never
be taken.) If another program already holds the key, `register` answers false
rather than throwing; that is logged and shown as a dismissable line under the
header, since a key that silently does nothing reads as broken, not as a clash.

**What it adds and replaces.** Adds one window (the prompt) and one convention
(the Inbox folder, which is an ordinary folder). Replaces nothing: the Record
button and its level check stay as they were. The quick path skips the level
check - it is the price of one key - and leans on the in-recording microphone
warning, which says within twenty seconds if your side is silent.

**Rejected.** Recording straight into a note picked in the prompt: a picker is a
search to do while a call is starting, and the move afterwards is one click on the
block. A special Inbox kind of folder with a hidden id: the name is the whole
contract, so a renamed or deleted Inbox is simply made again. Stopping on a single
press while recording.

**Hardened after an adversarial review**, before release:

- The hotkey is not answered until the main window's index has loaded. Before,
  a start straight into a freshly made main window could find no Inbox in the
  empty placeholder index and save an index holding only that, over the real one.
- Closing the main window mid-recording stops the recording first (and files and
  saves the block), then closes - checked: the block was in the note file and the
  WAV header patched after the window closed mid-recording. The capture runs in that window's page, so closing it
  alone, with a sticky keeping the app alive, left an open file nothing could
  stop and refused every later recording.
- A hidden prompt never keeps the app alive: when a window closes and only the
  prompt is left, the prompt closes too.
- A failed start brings the prompt back with the reason, even if it had been
  hidden by a click or by a main window taking the focus; a second start while
  one is in flight is refused; devices opened for a refused start are released.
- A recording whose note was deleted meanwhile goes to the open note with its
  file renamed to that note, so the startup sweep does not delete the audio.
- A recording lands on screen only when the owning note's body has actually
  loaded, not merely been asked for.
- `useNib` no longer lets a stale read roll the index back. A reload whose read
  could predate a local change - because a change was made while it was in
  flight, or because our own write had not reached the disk yet - is dropped,
  and a read of any of our last few writes is recognised as our own. Before,
  the Inbox and its note (two changes in a row) could briefly vanish from the
  window, and the app, seeing its open note gone, closed it: two e2e runs in
  six. Cost: an external change landing during a local write waits for the
  next change event - which our own write is about to overwrite anyway.
- With no note open, the recording bar still shows while a recording runs.
- A stop saves the note at once rather than after the typing debounce, so a
  stop that is the last thing before the window closes keeps its block.

**Verified.** `test/e2e/quick-record.steps.mjs`, against the built app with
generated audio: the prompt, named and unnamed starts (the unnamed one with the
main window minimised: audio keeps flowing, and Open note restores it), the prompt showing the
running recording, a stop from the prompt with another note open (the recording
lands in the Inbox note on disk, not in the open one), and a Move out of the Inbox.
The key press itself is the one thing it does not send - a real Ctrl+Alt+, goes to
the whole desktop - so the script calls the same handler through a door the app
opens only under `NIB_E2E`. The registration is real and logged in every run.

## 2026-11-25 - The note list holds still while it is being pressed

**The bug.** Right after an edit, a click on another note's card sometimes did
nothing; a second click opened it. Found while testing the "Till nästa gång"
marking, after typing over a heading and clicking straight away, and present in
0.24.15 too.

**The cause.** Pressing a card takes focus from the body, and the body's blur
saves at once instead of waiting out the debounce. The save rewrites the edited
note's card, and if it lands between the button going down and coming up, the
cards under the pointer have moved. A pointer trace showed the press on one card,
the release on the card above it, and a click dispatched to the list itself,
which opens nothing. Three things move: the card's new preview can be a line
taller or shorter (the preview starts with the first heading, so typing over it
is the likeliest trigger), in Recent and the other newest-edited views the card
jumps to the top, and the "Till nästa gång" box above the cards can change size.

**Decision.** `NoteList` draws the list as it was when a press on it began, cards
and box both, and lets go a tick after the button comes up. The click reaches the
card it was aimed at, and then the list catches up with the save.

**Considered.** Deferring the blur save until after the click. The save is right
to happen when focus leaves, and the debounce timer can fire mid-press anyway,
so that would narrow the window rather than close it. Opening on pointerdown
instead of click was ruled out because cards are draggable.

**Verified.** `test/e2e/click-while-saving.steps.mjs` sends the click while the
edit is still pending, once with a card above the target growing and once with
the edited note jumping to the top of Recent. Both fail on the 0.24.16 package
and pass now, and both pending edits are on disk afterwards.

## 2026-11-25 - "Till nästa gång" is marked in amber, the way an answer is marked

**The ask.** Mark the section with a colour, "yellow or so", the same way the
answers to the questions further down are marked.

**Decision.** The same shape as a filled-in answer (`[data-filled]`): a rule down
the left and a wash, text kept aligned with the rest of the note. Amber instead of
the accent, because amber is the palette's yellow (the highlighter's own default)
and because the two should not read as the same thing - an answer is the app
talking, this is the part to read again before the next conversation. The heading
and every block under it make one band, not a box per line: inside the section a
block's bottom margin becomes padding, so nothing shows through between lines.

**How a note gets it.** `applyNextTimeSections` sets `data-next-time` on the
heading and the blocks under it, from the heading's text, on every load and every
edit. So a note written before this is marked when it is opened, with nothing
rewritten in advance; a heading renamed away from it loses the mark as it is
typed; and a line Enter cloned the attribute onto is put right by the same pass.
What counts as the section is one walker, `nextTimeSections`, shared with
`nextTimeOf` - the lines the folder shows are exactly the lines the note paints.
A recording, a transcript and the summary's provenance and flag button are passed
over, not painted.

**Considered.** A CSS-only rule keyed on the heading - CSS cannot match text, so
something has to put an attribute on the heading anyway, and once it does, the
section's extent (up to the next heading of the same or a higher level) is easier
to say in code than in a sibling selector. Storing the mark as a choice the user
makes - but the section is the heading; a second switch for it is a way for the
two to disagree.

**Not changed.** The box at the top of the person's folder keeps the accent
colour. The ask was about the section in the note; whether the box should match
is a separate call.

## 2026-11-25 - "Till nästa gång": what to pick up, in front of you before the next 1-1

**The ask.** A section in a 1-1 for the next time, to check quickly before the
next meeting with that person. The moment is the five minutes before it; what
was promised and left open was in last time's note, and opening and reading that
is the step that does not happen.

**Decided.**

- The 1-1 template ends with a heading, `Till nästa gång`, and a prompt. A
  section in the note rather than a field beside it, because it is written
  during the conversation, in the note. A notebook seeded before this gets the
  section only if its 1-1 template is still exactly the old default; one that
  has been rewritten is left alone.
- The summary gets `nextTime` for the conversations that have a `lastTime` - a
  1-1 and one with the manager - and writes it under the same heading. One rule
  reads both back: every `Till nästa gång` heading in a note (also `Nästa gång`
  and `Next time`), its lines up to the next heading of the same level, minus
  ticked items, the template prompt and the summary's signature. `nextTimeOf`.
- Shown in two places, both read from the newest note in the folder that has
  any - by the date the title starts with, since a 1-1 is often written up a
  day late:
  - **The folder.** A box above the cards with the lines and the note they come
    from; a click opens that note. Opening the person's folder is enough.
  - **The next note.** A 1-1 made from the template - from the folder or from
    Ctrl+K, which share `createNote` - starts with the list as open checklist
    items under its first heading, "Uppföljning", whose question is exactly
    whether those things got done. Looked for among notes with the template's
    tags, so a 1-1 follows the previous 1-1.

**Rejected.** A stored "next time" field on the note's metadata: a second place
to type, and one the summary and the editor would both have to keep in step.
A pinned sticky per person: the folder is already where the person is. Only one
of the two places: the folder answers "what is open with Kim" the day before,
the carried list is where it gets ticked off during the conversation, and both
are the same lookup.

**Not shown anywhere** until a note has the section with something in it: no
note in the real notebook had one when this shipped. `tsconfig.web.json` now
allows `.ts` import paths, as `tsconfig.node.json` already did, so a renderer
module `npm test` imports can reach a shared one.

## 2026-11-19 - The caret survives Start, and a mark stays on the line it was put on

**Two reports from one meeting.** The caret vanished as he started typing, and
times appeared on comments written under screenshots that nobody had marked.

**The caret.** Start is a button; a click focuses it, the record panel closes
under it, and the focus falls to the page. The selection was still in the note,
so nothing looked wrong until the first keys went nowhere. Decided: when the
record panel, the import panel or the recording bar appears or goes, the editor
takes the focus back and restores its selection - only when the focus fell to
the page, so a cursor in the title field stays where it is. Rejected: swallowing
mousedown on Start, as the toolbar does. It covers one button of several and
leaves the next panel to repeat the mistake.

**The times.** One press of Mark put `data-at` on a line. Chromium makes the
line after an Enter by cloning the one the caret was in, attributes and all, so
every line written after a mark carried it - and the next screenshot rebuilt
the labels and made them all appear at once. Decided:

- Enter on a marked line leaves the mark on one line: the one that kept the
  label, or the next one when the split left the marked line with nothing but
  its label (Enter right after the time moves the words down, and the mark goes
  with them). `settleSplitMark`.
- On load, and whenever labels are rebuilt, a line whose moment and recording
  an earlier line already has loses its mark. Two real marks cannot share a
  second - marking another line means moving the caret and pressing Mark again
  - so this only ever removes copies, and it is what repairs the notes the bug
  already wrote, in the app rather than by editing files under it.
  `dropCopiedMarks`. Screenshots are left alone: each paste has its own moment
  and a split never clones a picture.
- Deleting a line's time unmarks the line. Before, the label came back on the
  next load and the only way to take a mark off was Mark again, which needs a
  recording running. `dropUnlabelledMarks`.

Checked in `test/e2e/image-comments.steps.mjs` and
`test/e2e/copied-marks.steps.mjs`; both fail against 0.24.13. `run.mjs` now
takes a `seed` body from a script, for cases about what happens as a note loads.

## 2026-11-19 - A recording warns, while it runs, when the microphone channel is unusable

**The report.** A meeting where the default mic was at 0% input volume. The
meeting app had switched to another microphone; Nib records the Windows default
(it asks `getUserMedia` for no particular device) and went on recording that
one. The device, a virtual one, delivered constant loud noise rather than
silence: its level never fell to a floor in twenty-one minutes, about one sample
in a hundred was clipped, and neighbouring samples correlated at 0.4 to 0.6
where speech is 0.9 and above. The call's side was fine. whisper turned the
microphone side into one phrase repeated, and nothing said so until the meeting
was over.

**Decided.** The recorder measures every chunk it writes - level, peak,
clipping, lag-1 correlation of the microphone channel, level of the call's - and
a warning appears under the recording bar, naming the device being recorded and
saying to check its input volume and whether the meeting uses that microphone.
In the app, not a dialog; it never stops the recording; a cross puts it away
until the problem changes or clears and comes back. `src/renderer/src/lib/mic-health.ts`.

- **noise** - the quietest second in the last ten is still loud. At or above
  0.3 RMS that alone is enough, since speech cannot hold it for a second
  without clipping (the failure measured 0.34 to 0.46). From 0.03 it also needs
  the signal not to look like speech: lag-1 correlation under 0.8, or at least
  one sample in a thousand clipped.
- **silent** - for twenty seconds no microphone peak above 64 of 32768 (about
  -54 dBFS) while the call was audible in a quarter of them. Twenty, not ten,
  and worded as "if you have spoken, Nib is not hearing you", because a
  noise-removing virtual microphone sends true digital silence whenever you are
  quiet: listening and a dead device look identical, and only the person knows
  which.

**Tuned towards false positives**, the standing rule for attention signals: a
false warning costs a glance and clears itself, a missed one costs the meeting.

**Rejected.** A device picker - out of scope, and the warning is what makes the
mismatch visible in the first place. Checking only before recording - the level
check already exists there, and the failure happened mid-meeting. Stopping or
pausing on a bad signal - the other channel may still be worth everything.

**Verified.** Synthetic signals only, built from the measured numbers: unit
tests for constant noise, quieter noise, a silent microphone under an active
call, speech with pauses, a loud talker with no pause, a quiet room floor.
`test/e2e/mic-warning.steps.mjs` feeds generated signals into a real recording
and measures the warning as a box on screen; it passes against the packaged
build. Not verified: a real device at 0% input volume.

## 2026-11-17 - A 1-1 and a conversation with your manager also weigh the other person's part

**The ask.** The author reviews only himself in these conversations and assumes
the other person, his own manager above all, got it right. The summary did the
same: "Frågor modellen hade ställt" is about his side, and nothing weighed the
other person's contribution.

**Decided.** A field `theirs` - what the other person did well and what less
well, each point with the words it rests on - rendered as "Den andra partens
bidrag", good points first.

- **Only for a 1-1 and a conversation with the user's own manager.** Added in
  `schemaFor` through a `theirs` flag on the conversation kind, the same way
  `questions` and `lastTime` are removed, because a field that is not in the
  schema cannot be filled and an instruction to leave it alone can. A check-in,
  a meeting of several people, a status update, and any note summarised as a
  note never have it.
- **Empty is the normal answer.** Said in the schema and in the instruction, and
  an empty list renders as no heading at all: a heading waiting to be filled is
  how flaws get invented to fill it.
- **Every point must quote the other person, and code checks it.** `keepQuoted`
  drops a point whose quote is not in what the OTHER person said. The user's own
  lines are set aside when the user's label is known: the channel name on a
  two-channel recording, or a voice renamed "Jag" on an imported one.

**How a manager conversation is recognised: its own kind, guessed from the
folder.** `manager` ("Chefssamtal") is a kind beside `one-to-one`, and a note
filed in a folder whose name starts a word with "chef" or "manager" is guessed
as one. The guess fills the kind already chosen in the summary panel, so a wrong
one is seen and corrected with one click before anything is spent - the same
rule as the other guesses (2026-09-10).

- *The title* lost: those notes are titled by date.
- *A tag* lost: they are tagged as meetings, and a second tag on every note is a
  habit to keep up rather than a fact already there.
- *A flag set on the folder* lost for now: it needs a control and a change to
  the index that every synced copy has to understand, to say what the folder
  name already says.
- *Its own kind rather than a 1-1 with a flag* because the instruction differs:
  with a manager the user's habit is to defer, and the model is told that rank is
  not evidence that something was right.

A folder named after a book about managing is also guessed as `manager`. It only
matters for a note that holds a transcript, and the panel shows the guess.

**What the first real runs found, before this shipped.** Run locally against a
real 1-1 and a real manager conversation, read-only, nothing written:

- An exact quote match dropped every point. The model quotes across several
  transcript lines and elides with "...", and each line carries a timestamp and
  a speaker between the words. Now pieces between ellipses must appear in order
  in the other person's lines.
- Exact words were still too strict for real speech: the speaker said "ha", the
  model wrote "har", and a fair point was dropped. A piece now matches when four
  in five of its words appear in order within a short stretch. Words never said
  still fail - a test pins a paraphrase sharing half its words.
- On a two-channel transcript a continuation line starting "Jag ..." could not
  be told from the user's label, so these transcripts, too, now reach the
  summary as `Name: words` on every line. The page is unchanged.
- With all three, the 1-1 and the manager conversation each came back with two
  points, one good and one less good, every one kept and every one quoting the
  other person's own line. Under the exact match the same conversations had kept
  none.

## 2026-11-17 - A popover closes on Escape and on a click outside, wherever the focus is

**The report.** "Move to another note" on a recording opened the note picker,
and it could not be closed. It closed only on Escape while its own search field
had focus, and not on a click outside at all. A click on the note's text put the
caret back in the body, and from there nothing put the picker away short of
picking a note that was not wanted.

**The audit found the same gap in two more places.** The slash menu and the
calendar listened for Escape only in the note body, and for no click outside, so
with the focus in the title field or a click on the toolbar they stayed up.
TagPicker, CardMenu and Settings already closed both ways. VoiceRename takes the
focus and closes when it loses it, so it cannot be stranded.

**Decided.** One hook, `useDismiss` in `src/renderer/src/lib/dismiss.ts`: Escape
and a pointer-down outside the panel, both on the document in the capture phase,
the same shape the three that worked already had. Applied to the note picker
(both of its uses, link and move), the slash menu and the calendar. Escape is
stopped once it has closed the popover, so it does nothing else. A press inside
is left alone, so the rows and the field still work.

Closing the move picker only clears the picker: the recording, its file and its
note are untouched, and a transcription running at the time still lands on it.

**Verified** by `test/e2e/popover-dismiss.steps.mjs` in the built app. Six of its
checks fail on the code before this (Escape and an outside click, for each of the
three) and all pass after, along with the recording staying put and a
transcription started before the picker opened landing on it.

## 2026-11-16 - A meeting recorded on a phone is imported, and its voices are told apart here

**The ask.** In-room meetings will be recorded on a phone (Pixel Recorder) on
the table. Recorder transcribes Swedish but only labels speakers in English, so
a Swedish meeting comes out as one block. The cloud note-takers that split
speakers were rejected for work: they send colleagues' voices to a third party.
The audio must not leave this machine.

**Decided.**

- **Import audio**, beside Record. Pick the file; it is decoded in the renderer
  (Chromium already carries AAC, MP3, Opus, FLAC and WAV decoders, so an `.m4a`
  from the phone needs no converter installed), resampled to 16 kHz mono and
  written as `<noteId>-<stamp>.wav` in the recordings folder. That name is the
  whole integration with the audio rules of 2026-09-11: the size chip, discard,
  move and the startup sweep apply to it unchanged. The phone's own file is left
  where it was. Transcription starts by itself; the summary stays its own press,
  because it is the one step that leaves the machine.
- **Voices separated after the words, never instead of them.** whisper runs as
  it always has. Then sherpa-onnx's offline diarization runs in an Electron
  utility process, and keel's `labelSegments` gives each whisper segment to the
  voice that spoke longest in it. Voices are `Speaker 1, 2, ...` in the order
  they first spoke.
- **Renamed once, everywhere.** Every voice is listed on the transcript's
  summary line, so it can be named from the folded block; a name in a line works
  too. The rename applies to every label of that voice in that transcript - not
  the note, because two recordings are clustered separately. A second
  transcription of the same audio keeps the names by voice number.
- **The summary is told what the labels are**: clustered from how voices sound,
  usually right, can be wrong at a turn or when people talk over each other,
  trust the words over the label, never invent a name for an unnamed
  `Speaker N`. A voice named `Jag` is the user; without one, whose promise a
  line was is decided from the words.
- **Honest failure.** Missing models, a crash, a timeout, or only one voice heard:
  the transcript still lands, unlabelled, the summary line says
  "talarna är inte särskilda", and the block says why.
- **Nib's own recordings are untouched.** Separation runs only for a block with
  `data-source="import"`; a two-channel recording is labelled by channel as
  before, and a test pins that.

**The engine, and what lost.**

| | Runs where | Swedish | Packaging | Verdict |
|---|---|---|---|---|
| **sherpa-onnx** (pyannote segmentation-3.0 + speaker embedding, ONNX) | CPU, Windows, no Python | language-independent | npm `sherpa-onnx-node`, 23 MB of prebuilt N-API binaries | **chosen** |
| pyannote.audio itself | Python + PyTorch, ~2 GB | yes | a Python runtime beside an Electron app; the models are gated on Hugging Face | rejected |
| whisper.cpp `-tdrz` (tinydiarize) | with whisper | no - one English model only | free | rejected: marks turns without saying who, and not in Swedish |
| NeMo / Sortformer | GPU, Python | yes | Python, CUDA | rejected: the brief is no GPU |
| Writing MFCC clustering ourselves | anywhere | yes | none | rejected: accuracy nowhere near a trained embedding |

sherpa-onnx is pyannote's own segmentation model, converted to ONNX and run by
onnxruntime, so it is "pyannote via ONNX" without the Python.

**Spawned exe or addon.** keel spawns whisper-cli as a process, and the same was
the first plan here (sherpa ships `sherpa-onnx-offline-speaker-diarization.exe`).
The addon won: it comes through npm with the app, so there is no second
hand-installed binary, and running it in `utilityProcess` keeps what spawning
gave whisper - a crash cannot take the window down, and minutes of CPU cannot
freeze it. Two things it cost, both found on the first end-to-end run: sherpa's
`readWave` returns memory Electron's V8 memory cage refuses ("External buffers
are not allowed"), so the worker reads the WAV itself; and the DLLs must be
unpacked from the asar (`asarUnpack` in electron-builder.yml).

**The embedding model.** Measured on meetings built from TTS voices with known
change points, scored by the fraction of speech labelled right and how many
true changes were found within half a second:

| embedding | 2 voices, Swedish | 3 voices, Swedish | 3 voices, English | stable across thresholds | size, licence |
|---|---|---|---|---|---|
| **NeMo TitaNet-small** | 10/10 changes | 10/12 | 8/12, right count at 0.7-0.8 | yes | 38 MB, Apache-2.0 (NeMo) |
| 3D-Speaker ERes2Net (VoxCeleb) | 10/10 | 10/12 | 9/12 | yes | 25 MB, Apache-2.0; 2.5x slower |
| WeSpeaker ResNet34 | 10/10 at 0.5-0.6 | - | 8/12 at 0.5, collapses to 1 voice at 0.7 | no | 25 MB |
| 3D-Speaker CAM++ (VoxCeleb) | finds 5-6 voices | - | 7/12 | no | 28 MB |

TitaNet-small at threshold 0.7: close to the best on accuracy and the fastest of
the accurate ones. The segmentation model is 5.7 MB, MIT (pyannote, CNRS). Both
files live in `<whisper root>/diarize/` beside the whisper models, outside every
repo; keel's `DIARIZE_DOWNLOADS` has their addresses and hashes.

**Merging with whisper's words.** The Swedish whisper model prints every segment
boundary to the whole second (`.000`), while the voice turns are measured to a
few hundredths. So each segment's edges are first moved onto the nearest voice
boundary within a second, then the segment goes to whoever spoke longest in it;
a segment that still spans two voices is cut between sentences only, never
inside one. On the three-voice Swedish meeting, the snap took the first line of
each new turn from 10 to 11 of 12 right (lines 23/26 -> 23/25). Word-level
timestamps (`-ml 1`) were tried and were worse: the model spreads words across
pauses it did not transcribe.

**Measured in the built app** (`test/e2e/import-voices.steps.mjs`, an 85-second
three-voice Swedish meeting encoded to AAC `.m4a` with Windows' own encoder):
converted in 0.3 s, words in 10 s, voices in 7 s, 3 voices found, 21 of 22
lines right and 11 of 12 change points right on the first line of the new turn -
the same in three runs. The miss is a 1.4-second "Ja, till fredag." The same run
against a packaged build (`NIB_E2E_APP=dist/win-unpacked/Nib.exe`) passed, which
is what proves the unpacked addon loads.

A 45.6-minute meeting (a 44 MB `.m4a`) through the built app: 6 s to convert,
4.7 min of words (whisper on the GPU), **3.8 min to separate the voices** on six
CPU cores with five threads - 8.5 min in all. Measured on its own outside the app
with four threads, the separation took 5.4 min. It found four voices where there
were three: on a long file it split one of the two near-identical TTS voices.

**The summary reads every line with its speaker.** On the page only a turn's
first line is labelled. The first summary of an imported meeting gave the user a
promise that Speaker 2 made: the turn's second line began "Jag kan bygga två
stycken", and with the user's voice named "Jag" the flat text could not say whose
line that was. Voice-split transcripts now reach the summary as `Name: words` on
every line; the next two runs attributed every promise correctly. The page and
Nib's own two-channel transcripts are unchanged.

**What does not work well.**

- Short interjections - "Ja.", "Mm", a two-second reply - are the misses: too
  short to fingerprint, so they join the voice around them.
- Two people talking at once get one label.
- Similar voices merge. Two female English TTS voices from the same engine were
  confused under every embedding tried; real people differ more than that, but
  it is the failure to expect with many speakers. More than five or six voices
  in one room has not been tried.
- A long meeting can split one person into two; that shows up as an extra
  `Speaker N` to rename to the same name.

## 2026-11-16 - Stories live in their own folder after all

**Decided by the author.** Supersedes the filing argument in "Story bank: a
note kind, not a folder" (2026-08-24); the `kind` marker itself stands.

That entry said a story belongs filed with its incident, so stories sat in the
folder of the person or project they were about. In use, a person's folder is
the record of contact with that person, and a story filed there reads as one
more conversation with them - the wrong thing for the folder to say.

So stories are now kept together in a folder of their own, with a first line
naming the person or project they are about (`Person: ...`, `Projekt: ...`).
That line is plain text rather than a link: Nib links point at notes, and there
is no note that stands for a person.

Nothing in the app changed. `kind` never tied a story to a folder, which is why
the move was a filing change only: note ids, links and the story view are the
same wherever the note sits.

## 2026-11-10 - Backspace at the start of a first item takes the bullet off

**Decided by the author**, from the open question the audit below left: yes,
take the bullet off.

Backspace with the caret at the very start of a list's FIRST item now turns
that item into a plain paragraph in the same place, keeping its text - bullets,
numbers and checklists alike. A nested first item goes one level out instead,
the same move as Shift+Tab, its siblings following it as its sub-items. A
second Backspace on the plain line joins it to the line above, which is the
browser's own join. Ctrl+Z straight after puts the item back exactly, checklist
state included, with the caret at its start.

It reuses the Shift+Tab move in [list-outdent.ts](src/renderer/src/lib/list-outdent.ts)
and its one-step undo; only the trigger is new. "At the very start" means
nothing before the caret in the item - not text and not a picture or a
timestamp, so Backspace after a picture at the start of an item still deletes
the picture. Any item with one above it is left to the browser, whose join with
the item above is what Backspace should do there.

**Before**, Chromium joined the first item to the paragraph above, so the line
left the list and moved up into the text before it.

**Seen on the way, not changed:** any paragraph join in Nib - a plain `<p>` into
a `<p>` too - wraps the joined text in `<span style="color: var(--text)">`.
Chromium's doing; the sanitiser drops it on save, and nothing shows.

## 2026-11-10 - Shift+Tab is ours, and lists were audited for where the caret goes

**The report.** "When I Tab the next line in, the caret ends up at the start of
the line above" - only sometimes - and Shift+Tab did the same. Then: the caret
feels wrong in lists generally, "if you delete one or something like that".

**The Tab case, reproduced on demand on 0.24.5.** Type an item, Enter, Tab:
`indent` put the new sub-list BESIDE the item above, `normaliseLists` moved it
inside, and moving a node takes the caret out of it - the selection was left on
the outer list, between two items, belonging to neither. The next Shift+Tab then
found no item and did nothing, and the next keystroke landed at the end of the
line above. "Sometimes" was the shape: when the item above already had a
sub-list, Chromium indented into it, nothing was moved, and the caret stayed.
No race was involved: the one path that writes a note's body back into the
editor outside a note switch - picking up an edit made elsewhere - is gated on
the body not having focus and having nothing unsaved, and the case reproduced
the same with and without a save landing straight after the Tab. 0.24.6 already
held the caret through Tab (`keepingCaret`); the regression script now proves
it, including across the autosave.

**What the audit found**, driving bullets, numbers and checklists in the app
(test/e2e/list-caret.steps.mjs keeps the cases that were wrong):

- **Shift+Tab on a nested item reordered the note.** On the middle of a, b, c it
  read a, c, b. Ours: Chromium's `outdent` leaves an item inside an item with
  the rest after it, in the right order, and the `li > li` repair lifted the
  item out and left the rest behind.
- **Repairing that properly made Ctrl+Z lose text.** With the rest carried
  along, undoing Shift+Tab on the first of three nested items left only the
  parent. The browser undoes its own `outdent` against nodes the repair had
  moved. Also ours.
- **Shift+Tab on a top-level item left its text loose under the body**, in no
  block, inside `<span style="color: var(--text)">`. Chromium's output, ours to
  have left.
- Correct, and left alone: Backspace at the start of a middle or last item, in
  an empty item, at the start of a nested item, Delete at the end of an item -
  each joins the two lines with the caret at the join; Enter mid-text and on an
  empty last item; typing over or deleting a selection across items; select-all
  and delete; lists beside a pasted picture or a timestamp. Undo restored each
  of the browser's own steps.
- **Not changed, reported:** Backspace at the start of a list's FIRST item joins
  it to the paragraph above (the caret is at the join, which is consistent, but
  the line leaves the list and moves up). That is Chromium's default, and most
  editors take the bullet off instead. Changing it means taking over Backspace,
  which is a decision to make on purpose, not inside a caret fix - made the same
  day, in the entry above. Likewise
  Ctrl+Z after Enter on an empty item does not bring the bullet back - accepted
  on 2026-08-24.

**Decided.** Shift+Tab is done by hand, in
[list-outdent.ts](src/renderer/src/lib/list-outdent.ts): a nested item moves
out after its parent with the items that followed it as its own sub-items, so
the order on screen never changes; a top-level item becomes a paragraph between
the two halves of its list. It records what it moved, and Ctrl+Z straight after
moves it back exactly. The item element is kept, so a checklist state or a flag
travels with it - which replaces the state-copying the checklist entry below
describes. Tab stays the browser's `indent`, whose undo survives its repair.
The `li > li` healing on load now carries the following items along too, so an
old note with that shape opens in its written order.

**The cost** is the same one Enter on an empty item already pays: Shift+Tab is
not on the browser's undo stack, so it is undone by the editor's own one-step
undo, and only straight after.

## 2026-11-10 - A checklist's box starts where a bullet does

**The report.** Checklists should be indented a little, the way bullet lists
are.

**Measured, in the running app, against a bullet list** (left edges, px past
the paragraph text): bullet dot 5, number 8, checklist box 1 - at the first
level; 26 and 24 nested; 49 and 45 one deeper. The item TEXT was already at
22 / 44 / 66 in all three kinds of list. So the list was indented; the box was
not. An image marker is placed by its right edge, and the first box was 14px
wide with a margin of its own on the right, so it reached back almost to the
paragraph's own left edge.

**Decided.** The box image is 11px wide with no right margin and the box itself
slightly smaller: it now starts at 4 / 26 / 48, within a pixel of the bullet at
every level, and the text has not moved. `test/e2e/checklist-indent.steps.mjs`
measures it by scanning a screenshot, since neither a bullet nor the box is in
the DOM to be asked for its rectangle.

**Rejected.** Pushing checklist items further in with a margin. It moves the text
out of line with the bullets beside it, and every flag rule in the margin is an
offset from the item's own box, so each would have needed a checklist variant.

## 2026-11-10 - A picture pasted during a recording goes in with its timestamp

**The report.** Pasting a screenshot during a recording left the caret BEFORE
the picture's timestamp, so Enter and the next paste put the second picture in
front of the first one's time.

**Why.** The paste inserted the `<img>` alone, which leaves the caret right after
it, and `applyTimeMarks` then added the `14:32` label - right after the image,
which is to say right where the caret was. The caret ended up between a picture
and its own time.

**Decided.** The picture and its label are built together and go in as one
`insertHTML`, in `insertImageFromDataUrl`; `timeLabel` in notes.ts builds the
label for both that and the reload path. The unit ends in a zero-width space,
the way the inline shortcuts end theirs: the label is not editable, and an
insert that ends on a non-editable element left Chromium nowhere after it to put
the caret, so it went to the start of the line. A paste outside a recording is
unchanged - the picture alone.

**Rejected.** Moving the caret after the label once it had been added. That
fixes where the caret is and leaves the insert itself in two halves, one of them
outside the browser's undo.

**Regression scripts.** This is the first fix guarded by a script under
`test/e2e/` - `node test/e2e/run.mjs`, after a build - which drives the real app
through scripts/e2e.mjs, each script in its own scratch notebook written before
the app starts. `npm test` has no document and cannot see what Chromium's
editing commands do with the caret, which is where this bug and the list ones
beside it lived. It pastes twice with Enter in between, during a real recording
whose microphone is a tone, and asserts image 1, timestamp 1, image 2,
timestamp 2 on two lines.

## 2026-11-10 - A list can be a checklist, and its boxes are drawn, not inserted

**The request.** A to-do list, or a step-by-step procedure to follow, written in
a note and ticked off item by item.

**Decided.** A checklist item is `<li data-task="open">` or `data-task="done"`,
in an ordinary `ul`. It is started with `[ ] ` or `[x] ` at the start of a line
(or of a bullet, so `- [ ] ` works as markdown writes it), `Ctrl+Shift+9`, the
Checklist button or `/checklist`. A click on the box ticks it, and
`Ctrl+Shift+Enter` ticks the item the caret is in. Enter after an item makes a
new open one, Enter on an empty one leaves the list, and Tab and Shift+Tab nest
as bullets do. A ticked item is dimmed and struck through. Read as text - the
summary, the external reader - an item comes out as `[ ]` or `[x]`; the card
preview, the word count and search leave the markers out. See
[tasks.ts](src/renderer/src/lib/tasks.ts).

**This does not undo "the alert mark is a flag, not a checkbox"** (2026-08-23).
That decision was about marking any line as needing attention, where a column of
empty boxes would have said every line was a task. A checklist is the case where
the author did write a list of tasks, and the box is what they asked for. The
other half of that decision is kept: the box is drawn by CSS, as the item's list
marker, and never an `<input>` in the document - for the same reason, that a
control in a contenteditable is content the caret can land beside and delete
halfway. A checklist item can still carry a flag like any other line.

**The state is on the item, not the list.** Tab moves the `li` into a `ul`
Chromium makes itself, and Enter clones the `li`; a mark on the list would be
lost on the first and need re-deriving. The cost is that Chromium's clone copies
the state too - Enter after a ticked step began the next one ticked - so the
item that is new after an Enter is set to open by hand. `outdent` builds a new
item without any of the old one's attributes, so Shift+Tab carries the state
across by hand as well.

**The box is a `list-style-image`, not `::before`.** Every list item already
spends `::before` and `::after` on its alert flag. The SVG cannot read a custom
property, so the palette's hex values are repeated in two named properties next
to the rule.

**Found on the way, and fixed because nesting a checklist depends on it.** Every
list command lost the caret's place. After Tab, `normaliseLists` moved the new
sub-list into its parent item and the caret fell out of it, so a Shift+Tab
straight after did nothing and typing landed outside the item - for plain
bullets too. Making a line into a list put the caret at the start of it.
`keepingCaret` in notes.ts holds the place as a count of characters into the
line, which survives Chromium rebuilding the item, and puts it back after the
repair. `outdent`'s habit of wrapping the moved text in
`<span style="color: var(--text)">` is undone in the same step: the sanitiser
drops it on save, but until then it kept a ticked step at full strength.

**Rejected.** An `<input type="checkbox">` - see above. A separate list of
states in the index, keyed by position - stale the moment a line is added above.
Ticking on Ctrl+Enter, as some editors do - that is save here, and changing what
it does inside a list would make the save shortcut unreliable.

**Not covered.** A checklist copied from one note and pasted into another
arrives as plain bullets if Chromium's paste path drops the data attribute, as
it does for colour spans; not measured. Only the dark palette exists, so there
was no light theme to check against.

## 2026-11-09 - An open app finds updates, and says so

**The report.** "Nib blir inte auto updated" - the installed app did not pick up
0.24.4, published that morning.

**What was actually wrong.** Not the feed and not the release: `latest.yml` named
0.24.4, the release was latest and neither draft nor prerelease, the installed
`app-update.yml` pointed at AidinD/nib, and a Nib launched after the release
downloaded `Nib-Setup-0.24.4.exe` into `%LOCALAPPDATA%
ib-updater\pending` at
exactly the size `latest.yml` gives. The updater worked. What it did was check
**once, at launch**, download quietly and install **only on quit** - and Nib is
left open for days, so an update published while it was open reached nobody until
they happened to quit it, with nothing on screen to say one was waiting. There
was also no log: electron-updater logs to the console, and a packaged app has no
console, so "did it even check?" could not be answered afterwards.

**Decided.** [updater.ts](src/main/updater.ts): check at launch and then hourly
until a download lands; tell the renderer, which shows
[UpdateStrip](src/renderer/src/app/UpdateStrip.tsx) - "Nib X is ready", Restart
and update, Later; write `updater.log` in userData. Install-on-quit stays as the
fallback. The restart is silent and runs the app again (`quitAndInstall(true,
true)`); the library's default shows the installer wizard and leaves the app shut.

**Rejected.** Restarting by itself on download - a meeting may be recording, and
a window vanishing under someone is worse than a strip they dismiss. electron-log -
a dependency for one file append.

**Verified** on a packaged build of this code stamped 0.24.3, run in a scratch
profile (own userData, own LOCALAPPDATA so the cache could not touch the real
one) against the real GitHub feed: it found 0.24.4, downloaded it past a 504 on
the blockmap by falling back to a full download, the strip appeared with the
right text, and `updater.log` told the story. **Not verified:** the installer
actually running. It shares an app id with the real install, so running it in a
scratch folder would have overwritten the real install's registry entry and its
"close the running app" step kills by name.

## 2026-11-09 - A picture in a note opens large

**The report.** "När jag klickar på en inklistrad bild i nib vill jag att den ska
öppnas och förstoras." A screenshot pasted at reading size could not be inspected.

**Found first.** A single click on an image already means something: it selects
it and brings up the Enlarge/Smaller/Larger/Remove strip, which is the only way to
resize or delete one. So the click was not free to take.

**Decided.** A double-click on a picture opens it, and so does "Enlarge" on the
strip a single click brings up. The single click keeps selecting. Taking it for
the viewer would either have lost resize and delete or opened an overlay every
time someone meant to remove a screenshot; a double-click has no other meaning on
an image, and the button is there for anyone who does not think to try it.

**The viewer** ([ImageViewer.tsx](src/renderer/src/app/ImageViewer.tsx), sums in
[lightbox.ts](src/renderer/src/lib/lightbox.ts)) is a hand-built overlay, never a
native dialog or a second window. Esc, a click on the backdrop or the x closes it.
The picture is shown at 100% if the window holds it and shrunk to fit if not -
never upscaled, because a blown-up small screenshot is the blur it exists to avoid
- and a click on the picture toggles actual size, where the stage scrolls and a
drag pans. Left and Right step through the other pictures in the note. A file that
is not there says "Image file missing" and names it, instead of an empty overlay.

**What it covers.** Every `<img>` in the note body, which is every `nib-asset://`
picture, old notes included. A transcript's screenshots are in the same editable
body, so there is no separate read-only view to wire. A drawing block's rendered
image is excluded: clicking it opens the drawing, and it is not a picture in the
note to step to.

**Verified** against the built app on a seeded notebook: single click selects and
does not open, double-click and Enlarge open, a 2400x1400 shows fitted and then at
actual size scrollable, a 300x200 stays at 100%, the third picture shows the
missing state, and Esc, backdrop and x all close it.

## 2026-10-14 - The summary sees the screenshots

**The report.** "När jag lägger till bilder som marks när jag recordar - hur kommer
claude åt dem? det verkar inte gå." It did not. The summary was told
`[3:04] (skärmbild)` and instructed that it could not see the picture, so in a
meeting spent pointing at a screen ("den här", "om du går tillbaka") it had the
pointing and not the thing pointed at.

**Decided.** The transcript numbers its screenshots - `(skärmbild 2)` - and the
summary call attaches each picture under that same label, through keel's `ask`,
which now takes images (keel 0.1.28, stream-json input; see keel's DECISIONS).
The renderer sends only the `nib-asset:` URLs; the main process reads the files
through the asset resolver, so nothing the renderer sends becomes an arbitrary
file read. Meetings only - a note summarised as a note is asked about its text.

**The limits, and why they are what they are.**
- *Numbered, with gaps kept.* A screenshot that cannot be sent - an SVG, a missing
  file, one over the API's size limit - is skipped and its number is not reused,
  so every later picture stays on its own moment. The instruction says a label
  with no picture is only evidence the moment mattered, which is the old rule.
- *At most twenty.* Each picture costs roughly a page of transcript; past twenty
  the first ones have already said what was on screen.
- *Describe only what is visible, no section of their own.* The pictures make the
  existing sections specific - which export, which week - rather than becoming a
  fifth list that narrates screenshots back at him.

**What it changes about "the one step that leaves the machine".** It now sends
the screenshots as well as the text. They are pictures he pasted into the note
himself and can see in it, which is the same test the text passed: nothing goes
that is not on the page in front of him.

**Verified** against the built app on a seeded meeting whose transcript only
says "exporten" and "den här veckan", with the content only in two drawn
screenshots. The Haiku summary came back with "fakturaexporten för oktober",
"status EJ SKICKAD" and "schema för vecka 44" - words that exist only in the
pictures.

## 2026-09-11 - The audio you are keeping, where you can see it

**The report.** "Sometimes I forget to clear out audio files, so I would like an
easy way to see which cards have audio and clean them up."

**Decided.** A Recordings row in the rail carrying the total size, a megabyte
chip on every card that holds audio, and "Discard the audio" in the card's own
menu - so clearing one out never means opening it.

**It is the cost of an earlier decision, finally made visible.** The audio used
to be deleted the moment the transcript landed. That read as tidy and meant a
wrong word was permanent: the first real meeting came back about nine tenths
right, with names mangled, and there was nothing left to run again. So the file
stays until it is thrown away on purpose - and nothing in the app said what that
was costing. A meeting is 3.8 MB a minute; the notebook that prompted this is
holding 339 MB across four notes, one of them 149. "I will discard that later"
had nowhere to be later.

**The folder is the answer, and no note is opened to get it.** A recording's
filename carries the id of the note that owns it - the same fact the startup
sweep reads, and the same fact the move keeps true by renaming - so one directory
listing answers the whole question however large the notebook is.

**The chip is on every card, not only in the list.** The reason a list was needed
at all is that a kept recording is invisible everywhere else, and a list you have
to remember to visit is the same problem one step along. A three-figure number on
a card is what turns the intention into a click.

**Largest first, which no other list here does.** Every other one is ordered by
when something happened, because the question is what is going on. This one is
what is taking up room, and the answer is one meeting rather than thirty notes.
Archived notes are included: filing a meeting away does not shrink it.

**And the FOLDER decides what gets deleted, not the note.** This was found by a
test rather than by reasoning: a file existed whose note had no block pointing at
it, and discarding did nothing at all, because the first version read the paths
out of the note's own HTML. Such a file is exactly the kind that accumulates -
the startup sweep will not take it either, since the note it is named after still
exists. Clearing a card out has to mean clearing its bytes, so the folder's list
is what is deleted, with the note's own blocks added to it for anything pointing
somewhere unexpected.

**The block stays, marked as having lost its audio.** It says where the meeting
was and how long it ran. A note whose recording simply vanished reads as one that
lost something rather than one you tidied.

**Counted in notes, shown in bytes.** The row's number is cards to act on - a
meeting recorded in two halves is one card, and a row saying two would send you
looking for a second note that does not exist - while the size beside it is what
decides whether to act today.

**Refreshed on call, not watched.** The folder changes only when this app
records, transcribes, trims, discards or moves something, and all five happen in
the window. A watcher for a directory nobody else writes to is machinery that can
go wrong for no gain.

**Verified with a real recording made by the app itself.** The e2e harness gives
each run its own user-data directory, so a file seeded on disk would not be in
the folder the app is actually reading - the recording is made through the same
capture path a meeting uses, then the row, the chip, the list's ordering, the
menu item, the confirm and the deletion are all driven, ending with the folder
empty and the row gone.

## 2026-09-11 - A note with no file is empty, not missing

**The report.** Moving a recording into a note said "The other note could not be
read, so nothing was moved." The target was a note made a moment earlier and
never typed in.

**The cause.** `addNote` writes the index row and nothing else - the body file
appears on the first save - so `readNote` returns null for a note that exists and
is simply empty. The move read that as a failure.

**And it refused exactly the case the feature was built for.** You notice the
recording is in the wrong document, you make the right note, and you come back
for the meeting. That note is new and empty by definition. Shipped an hour
earlier, and the first real use of it hit the one path that was never exercised:
every test and every e2e run moved into a note that already had a body.

**Decided.** A missing file is an empty body. The document is built from the
index row the picker already has - id, category, title, timestamps - and written,
which creates the file the same way any first save would.

**And the moved blocks leave somewhere to type after them.** The same paragraph
`insertRecordingBlock` appends when a recording lands last, and it matters more
here: a note that holds nothing but a recording block and a folded transcript
opens with nowhere to put the caret.

## 2026-09-11 - A recording can be given to another note, and the file goes with it

**The report.** A recording was started in the wrong document, and there was no
way out of that. The transcript is guarded against deletion precisely because it
cannot be typed again, so the one thing the notebook would not let you do was
take it somewhere else.

**Decided.** "move to another note" on the recording block, raising the same
picker the link control uses. The block, its transcript and every moment pinned
to it travel together, and the audio file is renamed to the note that now owns
it.

**Why not the cut and paste that was asked for.** The clipboard cannot carry
this. Chromium's paste path sanitises what it inserts and strips data attributes
off it - measured in this app already, when a colour span arrived as an inline
style - so a pasted transcript would land as ordinary markup with no
`data-transcript`: no fold, no delete guard, no pairing with the block it came
out of. The audio would fare worse, since the path tying a block to its file is
an attribute too. And a cut leaves the only copy of a transcript in volatile
memory between two clicks, in an app that already refuses to delete one without
asking.

**The filename IS the ownership, and that is the part with teeth.** A recording
is `<noteId>-<timestamp>.wav`, the startup sweep reads the id out of it to decide
what is an orphan, and deleting a note schedules exactly that sweep. Move a block
without renaming and the audio keeps playing right up until the note it was
recorded in is deleted, at which point the sweep takes the file out from under a
note that is still using it. So `moveRecording` renames, using the same pattern
the sweep peels off - two different ideas of that would be a file the sweep no
longer recognises. It refuses anything outside the recordings folder: the path
arrives off an attribute in a note's HTML, which is the least trustworthy string
in this app.

**What travels, and why the marks are not optional.** A moment carries the
recording's own path in `data-rec`, so the set is stated in the markup rather
than guessed. Left behind, a screenshot's timestamp is a number counting from a
recording that is no longer in the note - `applyTimeMarks` would keep drawing it
and a click on it would find no transcript to land in.

**The other note is written first.** A failure anywhere leaves the recording
where it was, which is recoverable; the other order loses a meeting. And if the
editor has moved to a different note while the write was in flight, the source is
patched on disk instead - the same shape the transcription path uses, for the
same reason.

**A receipt, because the block simply vanishes.** It names what went and where,
and offers to go there. "And 2 more" would not be a receipt - two more of what,
and would you have noticed if it had said one - so the transcript and the marked
moments are named.

**And a real bug fell out of building it: a transcript was not a block.**
`adoptLooseText` gathers everything that is not a block into a paragraph, and its
list of block tags left out `details` - which is what a transcript is. So every
load wrapped the entire transcript in a `<p>`. It never reached disk, which is
why it went unnoticed: `<p><details>` is not valid HTML, so saving serialises and
re-parses and the parser closes the paragraph in front of the details. **The empty
paragraph sitting before every transcript in this notebook is the fossil of
that** - including the one `placeRecording` already had a comment about, working
around a shape nobody had explained. Harmless until something read the live DOM
and expected the transcript to be the top-level block it is on disk, which is
exactly what a move does.

**Verified in two halves, because neither could do the other.** The rename and
its sweep interaction are unit-tested end to end - move the file, delete the old
note's id from the live set, run the real sweep, and the audio survives; and the
same test without the rename shows the sweep taking it, so the reason the rename
exists cannot quietly stop being true. The markup, the picker, the receipt and
what lands on disk are driven in the running app. The two halves do not meet:
the e2e harness gives the app a per-run user-data directory, so a seeded audio
file cannot be inside the recordings folder the app is actually using, and the
rename correctly refuses. That refusal is itself the guard being exercised.

## 2026-09-10 - A violet lane under "Needs you", for what is being practised

**Decided.** A second ambient lane directly under the alert strip, holding the
principles currently being worked on. Violet, matching the rail's own marker.
The cards are the notes tagged as principles whose own flag is open.

**Under it, not in it, and that is the load-bearing part.** "Needs you" means
something precise - flagged action points still outstanding - and a principle in
practice is not outstanding. Mixed into that row it would sit there permanently,
and within a week the row would mean "stuff", which is the point at which it
stops saying anything and gets ignored. The sidebar counts were split for
exactly this reason once already: one number said nine when three were owed.

**Why a lane rather than the rail row that already exists.** The principles were
one click away, behind a row showing a number. A number tells you something
exists; the lane tells you WHAT, and only the second kind changes what you do in
a meeting an hour later. That is the whole ask.

**The flag is the source, read on every render.** Nothing is stored and no list
is kept. The flag is changed in the app, in the gutter, without announcing
itself, so a parallel list would start disagreeing with the document within a
day - and a reminder you have caught lying once is a reminder you stop
believing. The tag says what a note IS; the flag says whether it is live. In the
real notebook that is 2 of 60.

**The note's own flag, not a flagged line inside it.** A principle is a whole
note: there is nothing to quote and nothing to tick off halfway. So this returns
notes where `allAlerts` returns one entry per line, and a principle containing an
action point does not thereby appear here.

**No tick, and the asymmetry is deliberate.** The alert lane has one because an
action point is finished by doing it. Taking a principle off is a judgement that
you have it now, and that belongs in the note beside what you have been writing
about it, not behind a check mark on a strip you are walking past.

**One chip, two lanes.** The chip markup was pulled out of `AlertStrip` and is
now shared. Two copies would be two chips that drift, and a second lane sitting
directly under the first is where that becomes visible. The colour is one
variable: every chip rule already painted itself from `--alert`, so the lane
redefines that token to `--violet` and the label, the border and the wash all
turn together - and keep turning together the next time any of it is edited.

**Verified by cycling the flag in the running app**, not by rendering it once.
Clearing the flag on a principle removed its chip; flagging one that had never
been flagged added it; clearing the last one removed the lane rather than
leaving an empty bar. That sequence is precisely what a stored list would have
failed.

**Its sister card in Tend is deliberately separate.** Nib is where the principles
live and are edited; Tend is where "what am I working on in myself" is asked.
Neither reads the other's rendering.

## 2026-09-10 - The summary is told what kind of conversation it was

**The report.** One summary shape was laid over every recording. After a
fourteen-minute catch-up about one ticket, "Sedan förra gången" listed four
unrelated open matters as things that "were not raised and need raising next
time" - none of which had any business in a conversation about that ticket. They
belonged in the next real 1-1, and their absence was not a miss. It read as
findings, it was noise, and it took in both the author and a session reading the
note back, two days running.

**Decided.** The summary is told which of four kinds of conversation it is
reading - 1-1, check-in, meeting, status update - and that decides which
sections exist at all. The kind is chosen in the panel that already asks which
model and which source, pre-filled by guessing from the note.

**Two sections, one root.** "Sedan förra gången" only means anything for a
RECURRING conversation with the same person: it compares against the previous
note in the same folder, which for a one-off is a category error dressed as an
insight. "Frågor jag inte ställde" is a coaching device for a 1-1; asked of a
check-in about one bounded thing it produces filler, because there was nothing
else the conversation was for.

**Removed from the SCHEMA, not discouraged in the prompt.** An instruction not
to fill a field is something a model weighs against everything else it has been
told. A field that is not there is not. `schemaFor` builds the schema per call
and drops what the kind does not justify - verified by capturing the actual
`--json-schema` argument the CLI receives: a check-in's has no `lastTime` and no
`questions`, and does not require `questions`. The prompt is trimmed to match,
so a check-in never even receives the previous note. That is the larger half of
it: a conversation cannot be compared against a note it was not given.

The kind is ALSO stated in the instruction, and that is not redundant. Without
it the model reaches for the missing section sideways - a check-in whose summary
paragraph quietly does the work of the "Sedan förra gången" it no longer has a
field for.

**Chosen, and only pre-filled by guessing.** Three ways in were considered, and
the author named all three. Guessing from length and content is the one that
recreates the problem, because a wrong guess is invisible and this whole entry is
about an invisible wrong assumption. Asking at the start of the recording puts a
question in front of somebody trying to start recording. So the guess fills a
control in a pre-flight that already exists, is already read, and is one click
from being corrected before anything is spent.

The guess is cheap and mostly right: a 1-1 comes from a template that stamps its
tag and names the note after itself, and the tag is checked before the title
because it is not a guess at all. When nothing matches it picks the NARROWEST
kind rather than the richest. Too little is a quiet loss with the fix one click
away; too much is the loud one that was reported.

**And the section that spoke in his voice now says whose it is.** "Frågor jag
inte ställde" is first person, so it reads as a list HE compiled of his own
omissions - and it is the model's guess at what a good manager would have asked.
Noticed on 2026-09-03 and still unmarked a week later, by which time it had been
read as fact twice. It is now "Frågor modellen hade ställt". The heading rather
than a note under it, because the heading is where the misreading happens: a
disclaimer below a first-person title arrives after the reader has decided whose
list they are looking at. Nothing else in a summary needed this - everything else
either speaks in the machine's voice already or is lifted from the transcript
rather than invented.

**The note records which kind it was told.** On the provenance line, beside the
model. Without it a summary cannot be read back at all: a note with no "Sedan
förra gången" looks identical whether the model found nothing or was never
asked. It is also how a wrong guess is caught an hour later.

**Verified against what actually leaves the process.** Not by reading the code:
keel's `KEEL_CLAUDE_BIN` hook was pointed at a stub that records the arguments
and the prompt it is handed. A check-in sends a schema without either field and
a prompt without the previous-meeting block, the note-questions block or the
"good manager" line, and with the check-in's own instruction in place; a 1-1
sends all of them and none of the check-in's. The panel's own behaviour - which
kind is pre-selected, and what it promises - was driven in the running app.

## 2026-09-10 - A note with no name is titled with the day it was made

**Decided.** A note created without a title gets today's date, `2026-09-10`.
Enter on an empty add field makes one, where it used to do nothing at all.

**The dead end it removes.** The add field refused an empty Enter, so the
quickest way of writing something down was the one way that did not work - and
that is exactly the moment it matters, when something just happened and you have
somewhere to put it before you have decided what it is called. Naming it is what
the note itself is for. A blank note made any other way showed as "Untitled" in
every list, which is a note you cannot come back to.

**ISO, for the reason `today` is ISO.** A list ordered by name is the one place a
date format earns or loses its keep, and every other format loses. It is also
the title most of these notes would have been given by hand.

**Two notes on one day share a title, and that is left alone.** Everything else
on the card tells them apart, renaming one is a click, and a title that quietly
becomes "2026-09-10 2" is a worse surprise than two that match.

**One helper, because there are two doors.** `noteTitle` sits beside `titleFrom`
in [templates.ts](src/shared/templates.ts) and is what `createNote` calls, so the
add field and Ctrl+K cannot disagree about what an unnamed note is called. A
template still names its own note exactly as before - this only fills the gap
where there is no template and nothing typed.

## 2026-09-10 - The model's own scaffolding comes off the answer

**The report.** Summaries were ending in a stray closing `summary` tag. Three
notes of a hundred and thirty-five, and two of those carry a closing `invoke`
tag under it as well - which is what identifies the whole thing. That is the
shape of a tool call, not of a note about a meeting: the model typed its own
scaffolding INSIDE the field instead of around it.

**Decided.** Every text field of the answer has a trailing run of orphaned
closing tags taken off it, in `tidy`, before anything else looks at the answer.

**Why nothing caught it.** The schema is enforced by the CLI, so what comes back
is a perfectly valid string - a shape check cannot see that it ends in a tag. And
it reaches the page because the summary is escaped on the way into the note,
exactly as it should be, so instead of vanishing into the markup the reader gets
it as literal text. Two things behaving correctly, and the artefact walks between
them.

**An ORPHAN, which is the whole safety of it.** A note may legitimately contain
markup - somebody writing about HTML would - so this cannot simply delete tags.
The test is whether the closing tag has an opening one before it in the same
field. Real markup comes in pairs; scaffolding that leaked does not, because its
opening half was consumed as scaffolding. That is what makes it safe to run on
every answer rather than against a list of known tag names, and it is why nothing
here has to be updated when the model starts leaking a token nobody has seen yet.

**Measured before shipping, on the real notebook.** 9,618 blocks of prose swept
through it: it fires on the three known cases and on nothing else. That is the
number to re-measure if the rule is ever loosened.

**Not asked for in the prompt, deliberately.** A line telling the model not to
emit scaffolding asks it to control something it is doing by accident, in about
two answers in a hundred, and would cost an instruction on every call for a fix
that works most of the time. This works every time and costs nothing per call.

**Every field, and both kinds of summary.** The leak lands wherever the model
happened to stop, and a decision or a filled-in answer ending in a tag reads just
as badly as a summary does. Unlike the glossary correction it runs for a note as
well as for a meeting, because this is an artefact of the call rather than of
what was being read.

**The three notes that already have it are not rewritten** - the same line the
glossary correction holds. This changes the next summary, not the last one.

## 2026-09-09 - Ctrl+K, and the template a folder picks for itself

**Decided.** A launcher on Ctrl+K. Type a folder's name and the first row makes a
note in it, already on the right template; type a note's title and it opens;
type anything else and it becomes the title of a note where the list is
standing. Same key, same four keys inside it, as Helm's.

**The cost it removes is the setup, not the writing.** Making a note for somebody
takes three deliberate acts today: find their folder in the sidebar, click it,
then reach for the template menu beside the add field. All three land at the
moment you are least willing to spend effort - just after the conversation - which
is the argument templates were built on. Templates only solved the second half of
it, the remembering-the-questions half. This is the first half.

**Which template, decided by the folder rather than by a default.** A template
stamps its tags on every note made from it, so the notes in a folder are already
a record of what that folder is for: a folder whose notes are tagged `1-1` offers
the 1-1 template first, whatever order the catalog is in. Nothing is stored to
make this work and nothing has to be maintained - it is read off the notes each
time - so a folder that changes what it is for changes what it suggests without
anybody telling it. A template with no tags of its own cannot be recognised this
way and simply keeps its catalog position, which is honest: nothing about the
note it made says where it came from.

**A launcher, not a second search, and that line is drawn deliberately.** It
matches titles and the names of folders and tags. It does not read the note
bodies - Ctrl+Shift+F does that, reading every file and quoting the line it
matched. The two answer different questions. A launcher answers "take me there"
and has to answer between keystrokes; a search answers "where did I write that"
and is allowed to think. Merging them would make the fast one wait for the
thorough one, and the fast one is the whole point.

**Making beats going, and that is the thumb on the scale.** A folder whose name
you typed puts its `new` rows above its own `go to`. Typing a person's name is a
sentence about writing something; if it were about looking, the sidebar is right
there and is two clicks. Everything else is ordered by fit alone: an exact title
outranks a folder that merely contains the word, so the launcher does not have to
be told which kind of thing you meant.

**Four tiers of match, twenty points apart.** Exact, prefix, word-start,
substring, then subsequence. Subsequence is what makes it feel like a launcher -
`val` finds `Vale` and so does `vl` - and on its own it matches far too much to
order by, which is what the tiers above it are for. A length penalty breaks ties
inside a tier and is capped below the gap, so a worse KIND of match can never
outrank a better one however short the text.

**One function makes a note now, called from two doors.** The list's add field
and the launcher both go through `createNote`, because the awaited write in it is
load-bearing and is exactly the kind of detail that gets copied wrong the second
time: opening a note while its body is still being written meant the editor read
the file before it existed and drew an empty one.

**Helm's key, Helm's keys.** Escape closes, Up and Down move, Enter runs, and the
mouse selects what it hovers so the highlight never lies about what Enter would
do. Two apps in the same suite teaching two different palettes would waste the
only advantage of having written both. Jot has no palette - its fast path is a
global Ctrl+Alt+. capture window, which is a different thing: a place to put a
line of text without opening the app at all.

**Verified in the running app**, not only in the unit tests: the key reaching the
window from inside a note, the note being made on the right template in the right
folder, the list following it there, an existing note opening with its text on
screen, and Escape leaving nothing behind. The ordering is unit-tested, because
ordering is the feature - a launcher whose right row is fourth is one you stop
trusting, since trusting it means pressing Enter without reading.

## 2026-09-09 - The glossary correction is finished in code, not asked for harder

**The report.** A 1-1 note said a product's name correctly in its opening
paragraph and wrongly four more times - under "Sedan förra gången", in a question,
in an action point, once with a genitive `s` and once inside a hyphenated compound
- and the line at the bottom reported the correction as applied. It had been:
to the paragraph the model was writing when it decided.

**Decided.** Two passes over the answer after the model returns, in
`applyGlossary`. The corrections the model itself reported are applied to every
field it wrote; and each glossary term is matched by sound - same consonants,
vowels ignored - so a spelling that is an ordinary word is caught as well. The
transcript is still never touched, and every substitution code makes is added to
the note's own "Rättat mot ordlistan" line.

**Two failures, not one, and only the second is interesting.** The first is
ordinary: a model writing seven fields in one pass is not a find-and-replace and
should not be relied on as one. Once it has DECIDED a word is a mishearing,
applying that decision to the rest of its own answer needs no judgement, so code
does it. Its reported `heard` arrives improvised - three variants slashed into one
string in this instance - so the value is split rather than trusted as a literal.

The second is the one worth writing down. The transcript also carried a spelling
that is a real English word and a homophone of the term, and the model left that
one alone in every field, correctly following its own instruction: a word that
merely RESEMBLES a glossary term is not to be touched. A homophone is not a
resemblance. It is the same word heard by somebody who did not know how it was
spelled, and it is the commonest shape this error takes, because speech
recognition reaches for the word that exists. The instruction had a hole in it
exactly where the error lives.

**Matched by sound, which here means ignoring the vowels.** Crude, and enough:
the two spellings are the same consonants in the same places. It reads no
sentences and knows no English, so the safety is not cleverness but a floor -
**six characters, whole words only, single plain word.** Every short term in the
seed would misfire without it: `Tend` with its vowels ignored is `tand`, `tänd`
and `tond`, and a glossary term is not licence to rewrite the language around it.
Short terms are still corrected, by the model, which can read the sentence they
are in. This pass takes only the cases where not reading is safe.

**Verified by sweeping the real notebook** rather than by reasoning about it. Over
135 notes - transcripts included, which the real pass never sees - it fires on
three spellings and nothing else: the homophone, its lowercase form, and one
misheard product name. Zero false positives across a notebook of Swedish prose is
the evidence the floor is in the right place, and it is the number to re-measure
if the floor is ever lowered.

**Genitives and compounds are the same term.** The note had the misheard
spelling once with a genitive `s` and once as the first half of a hyphenated
compound. The hyphen is a boundary already; the inflections are not, so a short
list of them rides along on the match.

**Two lines added to the prompt as well, not instead.** The model catches the
garbled variants that share no consonants with the term, which no vowel match can
reach; code catches the homophone consistently across every field. They are
complementary, so the instruction now says plainly that a spelling which is an
ordinary word is still a mishearing when it sounds the same, and that the
correction belongs in every field rather than in the paragraph where it was
noticed.

**Notes that were already summarised are not rewritten.** This changes the next
summary, not the last one. Repairing existing notes in place was considered and
declined for the same reason the transcript is left alone: a note is a record, and
a background pass editing words inside one the author has read and filed is a
larger licence than fixing a name is worth. Pressing Summarise again is the
remedy, and it costs a few cents.

## 2026-09-07 - An auth failure says what to do, and the busy label speaks one language

**Decided.** When the summariser fails on credentials, the message leads with the
thing to do - `claude auth login` - and keeps Claude Code's own wording in
brackets. The mapping lives in keel, where the CLI is spawned, so every sibling
that calls it gets the same message. And the Summarise button's busy label is
English like its idle one.

**Why the raw message was the wrong thing to show.** "Failed to authenticate:
OAuth session expired and could not be refreshed" is accurate and useless in a
note-taking app: it names a mechanism the reader has no relationship with, in a
button that has nothing to do with signing in, and it reads as the app being
broken. The machine's stored login being gone is not something Nib can fix or
even see - which is exactly why it has to be said in a sentence that points
somewhere.

**In keel rather than here.** The knowledge that a particular string means "the
machine is signed out" is knowledge about Claude Code, and keel is where Claude
Code is spawned. Mapping it in Nib would have left Jot, Helm and Tend to
rediscover the same thing, and one of them would have got it slightly different.

**Two messages, not one.** A subscription session and a rejected API key both
fail authentication and need different actions - telling somebody to log in when
their key is wrong sends them somewhere that will not help. Anything unrecognised
keeps the passthrough, because a reason that says "signed out" about something
else is worse than the raw text.

**And why this could not be verified against the real failure.** Every process
spawned from inside a Claude Code session borrows that session's own
authentication over a socket - it overrode even a deliberately invalid
`ANTHROPIC_API_KEY`, which answered normally in 6.7 seconds. So the failure was
driven through `KEEL_CLAUDE_BIN`, keel's own test hook, pointed at a stub that
prints the error: main process, IPC, and the banner all carried the mapped
message, and the button went back to `Summarise` afterwards rather than sitting
on `Summarising…`.

**The 15-minute ceiling stays.** A long transcript really can take minutes, and
the summariser asks keel for fifteen. That is the right budget for the work and
the wrong one for a wait that cannot succeed - but a pre-flight check on
`claude auth status` would refuse calls that DO work, since a sibling running
inside a Claude Code session reads as signed out while its calls authenticate
over that socket. Left alone deliberately, and written down here because the
next person to see a stuck button will reach for a timeout.

## 2026-09-07 - The vowel changes are a list, and it says what is not on it

**Decided.** Thirteen pairs of Swedish stems whose plural changes the vowel -
`bok`/`böck`, `hand`/`händ`, `stad`/`städ` and so on - are followed in both
directions. `böcker` finds a note that says `bok`, and `bok` finds one that says
`böcker`. Everything else is untouched.

**It cannot be a rule, and that is the whole reason this looks the way it does.**
Taking `er` off `böcker` leaves `böck`, which is not a prefix of `bok` and never
will be: the two forms share no ending, and the vowel change is inherited rather
than derived. The trimming added the day before - see the entry above - handles
everything that inflects by adding to the end, which is most of the language, and
is powerless here. So this part is a list, and it will stay a list.

**Ending-tolerant, so one entry covers a word's forms.** `böckerna` is neither the
listed stem nor one ending away from it, so the lookup checks whether a term
STARTS with a listed stem and what follows is an ending. Which also means
`bokhylla` maps to nothing: it starts with `bok`, but `hylla` is not an ending, and
mapping a compound would search for books whenever a bookshelf was mentioned.

**Two pairs are left out on purpose, and a test enforces it.** Both because one
side is a string that sits inside unrelated words, and the matching is on
substrings. `man`/`män`: `man` is the impersonal pronoun as well as a noun, and it
is inside `manager`, `management` and `manuell` - so searching `män` would pull
the management shelf into a search about people. `broder`/`bröder`: the plural
stem is `bröd`, which is the word for bread. The test says so in as many words,
because the obvious thing for a later reader to do is add them.

**Verbs are out as a class.** `tog` from `ta`, `skrev` from `skriva`, `sprang`
from `springa` - that is not a list of thirty words, it is Swedish morphology, and
doing it properly needs a real dictionary and the note text stemmed as well as the
query. That is the point where a search index starts to earn its cost, and it is
not this feature.

## 2026-09-07 - The ending comes off the search, and that is all it does

**Decided.** A search of five characters or more is also tried with one common
inflectional ending removed, Swedish and English in the same list. So `mötet`
finds a note that says `möte`, `besluten` finds `beslut`, `onboardingen` finds
`onboarding`, and `meetings` finds `meeting`. What was typed is always kept as
well.

**Which direction was broken, precisely.** It is easy to state backwards, and was:
matching is on substrings, so a search for `möte` ALREADY found `mötet`, `möten`
and `mötesanteckningar` - Swedish inflects by adding to the end, which makes the
base form a prefix of its own inflections. The failure is the other way round.
You type the form that is in your head, `mötet`, and the note says `möte`, and
the search says there is nothing there.

**Not a stemmer, deliberately.** A real one rewrites words to a root, needs the
TEXT stemmed as well as the query, needs a dictionary for the vowel changes
(`bok` and `böcker`), and takes substring matching away with it: `rota` would
stop finding `rotavator`. This trims at most one ending off the query and adds it
as a second term, so it cannot break anything that already matched - the only
thing it can do is find more.

**The trimmed term is not required to be a word.** `mötet` becomes `möt`, because
the list takes `et` off and the definite form of an `-e` noun only added `-t`.
That is not a defect: the term has to be a prefix that finds the word, and `möt`
finds `möte`, `möten` and `mötesanteckningar` alike. Making it exact would mean
knowing which words end in a vowel, which is the dictionary this is avoiding.

**Two floors, and both were found by trying it.** Nothing under five characters is
trimmed, because a short word is usually the base form already and `plus` without
its `s` is `plu`, which matches `plugin`. And nothing is trimmed to fewer than
three characters, because `gående` would leave `gå`, which matches a good part of
the language.

**The snippet follows whichever term the note actually holds** - the typed word
first, the trimmed one only when the note does not contain what was typed.
Otherwise a note found by its inflection would quote its opening lines instead of
the line it matched on, which is the one thing the snippet exists to prevent.

## 2026-09-07 - Search reads the notes, and says which line it matched

**Decided.** The search matches the text of every note, not only the title and
the preview. The bodies are read on the first search of the session and kept, and
a card whose match is deeper in the note shows that line in place of its preview.

**What it replaced, measured.** The old search matched `title` and `preview`, and
a preview is the first 200 characters of a note. On a real notebook - 127 notes,
411,000 characters of text - the previews came to 24,000 of those characters, so
the search could see about 6% of what had been written, and only the opening of
each note. A word in the middle of a meeting note was not findable at all, which
is the one question a notebook has to be able to answer: "I know I wrote this
down somewhere."

**Read on demand, not indexed and not loaded at startup.** Opening Nib to write
one line should not read 127 files, and someone who never searches should never
pay for it - so the cost lands on the keystroke that needs it, once per session.
Two alternatives lost. A search index on disk is a second copy of the notes that
can go stale and has to be maintained by everything that writes; and putting the
text in `index.json` would have added 400,000 characters to the one file that
already grows fastest, which is the file whose size is the real long-term
constraint here.

**Kept honest by the `edited` stamp.** The metadata arrives with every index
change, so a note edited in this window, in its sticky window, or on another
machine through the synced folder comes back with a newer stamp and is read
again. Without that the search would answer from the text a note had when it was
first read - and the note it would miss is the one being worked on right now.
Verified in the app by typing a word and finding it a second later.

**One character does not reach into the bodies.** With the whole notebook in
scope, one letter matches essentially every note, and a list of everything is the
same as no answer. The title and the preview are still matched from the first
character, so typing widens at the second keystroke rather than being gated.

**The matched line is shown on the card.** Full-text search without it answers
with a card whose every visible word is missing the thing that was typed, which
reads as a fault in the search rather than as a hit deeper in the note. The line
replaces the preview only when the match is in the body: where the title or the
preview already holds the needle, hiding the opening of the note would cost
something and add nothing.

**The batch read, which is where the time actually was.** Reading the notes one
after another took 991ms for 130 notes and 237 kB, measured in the running app,
against about 30ms for reading the same files synchronously in a tight loop
outside it. The disk was never the cost: it was 130 round trips through the thread
pool, each waiting for the last. Reading in batches of 24 brought it to 24.6ms,
and the text extraction on top of that is 3ms. Every keystroke after the first is
a scan of strings already in memory, which does not register on a millisecond
clock. Batches rather than one `Promise.all` over everything, because a notebook
is unbounded and opening every file in it at once is how a machine with a synced
folder and an antivirus hook starts refusing handles.

**And the block separator, found by reading the output.** Reading a whole body as
text ran the end of one line into the start of the next - `textContent` puts
nothing between `</p>` and `<p>` - so the first snippets said "the order can
wait.closing the meeting". It had been that way for as long as previews and word
counts have existed, where it was invisible; a search that quotes the line it
matched made it visible immediately. The separator goes beside each block rather
than inside it, because `buildPreview` reads each block's own text and joins them
itself.

## 2026-09-07 - Colour and highlight: six names and five washes, never a hex value

**Decided.** Words can be given one of six colours or one of five highlighter
tints, from a swatch row behind two toolbar buttons. `Ctrl+Shift+H` highlights in
the first tint. With nothing selected, a swatch paints the word the caret is in.

**Names, not a colour picker.** This is the disagreement worth recording, because
a picker is what was asked for. A note is the durable artefact here, and `#c8a2ff`
written into one is a decision frozen into data: the palette can never be
adjusted afterwards without editing every note that used it. The app is also one
dark surface, and a colour chosen from a system picker is as likely to be
unreadable on it as not. So the swatches are the app's own tokens, and what a note
stores is the NAME - which is also the only thing that survives the sanitiser,
since `style` is not on the allowed list and this feature is not a reason to add
it. A free-form picker remains possible on top of this: it would need its own
decision about where the hex lives and what happens to it when the theme changes.

**The names are turned into colours in the stylesheet, and nowhere else.** A
coloured run is `<span data-color="amber">`, a highlighted one
`<mark data-tint="amber">`, and no code re-applies anything after a load - so a
sticky window shows the same colours with nothing running over the note, the same
way the column rows work. The cost is that a name lives in two files, so a test
reads the stylesheet and fails if a swatch has no rule: a name with no rule is a
button that lights, an attribute that reaches the note file, and no visible change
anywhere.

**`insertHTML` cannot carry a data attribute into the document.** Every other
formatting command in this editor goes through `execCommand`, deliberately - it
writes to the browser's own undo stack - so this did too, and it does not work.
Chromium sanitises the fragment through its paste path, which DISSOLVES a `span`
it reads as stylistic and pushes the computed style down onto the children as
inline CSS. Painting a phrase produced `<span style="color: var(--amber)">` around
one half and a styled `<strong>` around the other, with the attribute gone: the
words looked right until the next save, where the sanitiser stripped the styles
and the colour vanished. Measured in the running app. So the wrappers are built
and placed by hand.

**Which cost the undo stack, so the editor keeps a one-step undo of its own.**
Chromium's stack holds only Chromium's own commands, and without this Ctrl+Z after
colouring a word would skip the colour entirely and undo whatever was typed
before it - which is worse than doing nothing. The same shape as the undo the
removed-transcript path already keeps, and cleared by the next real edit so it can
never answer a Ctrl+Z that meant something else. It reverses both directions:
painting is undone by lifting the wrapper out, clearing by putting it back.

**One wrapper per line, never one across several.** A `span` holding paragraphs is
not something the parser keeps: a note is stored as HTML and read back by
re-parsing it, and `<span><p>a</p></span>` comes back as an empty span followed by
the paragraph. A highlight dragged over two lines would have looked right until
the note was next opened, and then been gone. So the range is clipped to each line
it touches and each piece gets its own wrapper.

**Painting the same kind twice replaces rather than nests.** Wrappers of the same
kind inside the new one come off, and one that encloses it and holds nothing else
goes too. Otherwise a word recoloured three times carries three spans, of which
only the innermost shows - and the file grows a layer every time somebody changes
their mind. Colour and highlight are separate axes, so a word can be both.

**Clearing acts on the whole run, however much of it is selected.** Clearing half
a coloured word means splitting the wrapper and putting the halves back either
side, and the failure mode of getting that wrong is a note carrying a stray empty
span. Lifting the whole run out has one obvious meaning, and Ctrl+Z puts it back.

**And `mark` finally has a style.** The tag was on the sanitiser's allowed list and
nothing in the app produced one, so a `mark` arriving in a paste got the browser's
default - black text on flat yellow, in the middle of a dark note. Anything
highlighted now reads as this app's own highlight whether the app or a web page
put it there. A wash rather than a fill, for the same reason a highlighter on paper
leaves the words readable.

## 2026-09-07 - The toolbar says what the caret is standing in

**Decided.** The formatting buttons light up for the line the caret is in: the
heading level, body text, a bullet or numbered list, a quote, code, and bold,
italic, underline and strikethrough. The same grey wash every other active
control in the app uses.

**Why it was missing is the interesting part.** The toolbar was write-only. It
offered to make a heading and never said whether you were in one, so the only way
to know what a line was was to look at the text and infer it - which works for a
heading and does not for a word that is italic in a serif face, or for telling an
H2 from an H3 in a note where no H2 sits nearby. A toolbar is the one place that
question is supposed to be answered at a glance.

**Derived from the document, never remembered.** The obvious implementation keeps
a "bold is on" flag that the buttons toggle, and it drifts: press bold, click into
a plain line, and the button is still lit over text that is not bold. So the marks
are read out of the caret's ancestors on every selection change. The state in the
editor is a cache of a question about the document, and it is thrown away and
re-asked rather than maintained.

**The inline marks come from the tags, not from `queryCommandState`.** Chromium
answers that from the computed style, so inside a heading it reports bold -
because a heading is bold - and the B button would have been lit on every heading
in the notebook, while pressing it would have done something visible. A `strong`
or a `b` in the ancestors is what the note actually holds. `queryCommandState` is
still asked for one thing the tags cannot answer: the moment after B is pressed
with nothing selected, which Chromium holds as a pending state with nothing in the
document yet. It is ignored for bold inside a heading, which is the reading it
gets wrong.

**`Body` means a plain paragraph, so it is dark inside a quote and inside a list.**
The block there is often a paragraph too, and answering "is this a paragraph" from
the tag alone lit Body beside a lit Quote and said the line was both. The button
turns whatever the caret is in INTO a plain paragraph, so it is lit only where
pressing it would change nothing.

**H4 lights nothing.** It exists in notes that arrived by paste and the toolbar has
no button for it. Lighting H3 for it would be a lie about which button leaves the
line as it is.

**Re-rendered only when the answer changes.** `selectionchange` fires on every
arrow key and every character, and setting state each time re-renders the whole
editor panel while typing. The computed list is compared with the last one and the
same array is returned when nothing changed, which is the common case - moving
along one paragraph changes nothing.

## 2026-09-07 - Columns are a block in the note, and there are two or three of them

**Decided.** A row of two or three independent columns, inserted where the caret
is, filled like any other part of the note, and taken apart again with a control
that keeps every line. The count is changed on the row itself; Tab moves between
the columns; each column carries its own flag gutter.

**A block, not a setting on the note.** "This note is in three columns" would put
the whole body in them - the title's metadata row, every paragraph typed six
months later - and what is actually wanted is one row of side-by-side lists with
prose above and below it. As a block it composes: a note that IS three columns is
a note whose first block is a row, and nothing else had to learn about columns to
allow that.

**Independent cells, not flowing text.** CSS can put a block into columns with
`column-count`, and that is a different feature: it moves its own content, so the
line written under "Finished" climbs into the next column as the one above it
grows. A column of a note is a place you put things, and it has to stay where it
was put. A table was the other candidate and loses for the opposite reason: a
table cell is for a value, it brings borders and a header row with it, and a
heading, a bullet list or an image inside one reads as a spreadsheet holding
prose.

**Two or three, and no fourth.** The editor's measure tops out at 1000px, so a
fourth column is around thirty characters wide - narrower than the text it would
hold. The limit is a pair of constants rather than a number typed in four places,
and a test asserts them, because the toolbar, the slash menu and the stylesheet
each spell the numbers out separately.

**Marked with data attributes and laid out from them, with no JavaScript.** A row
is a `div` with `data-cols`, holding cells with `data-col`, and the stylesheet
addresses those attributes rather than a class. The drawing block does it the
other way round - its class is re-applied on every load, because the sanitiser
keeps no classes - and a row needs none of that: the attributes survive the
sanitiser, so a note with columns lays out identically in a sticky window, where
no code runs over the body at all. Verified in a 280px sticky window, where the
same row renders and the columns stack.

**The cells are believed, never the count.** `data-cols` is what the stylesheet
lays out and the cells are where the text actually is, so on load the count is
corrected to the cells. Trusting the attribute instead is what would lose text: a
row that says two and holds three would be laid out as two, and the third column
drawn off the side of a note that has no horizontal scroll. A row left with fewer
than two cells is taken apart rather than shown as one narrow column with two
thirds of the note empty beside it. Neither state can be produced by typing; both
can arrive in a note file written by something else.

**Backspace at the top of a column, and Delete at the bottom, do nothing.**
Chromium's answer to either is to merge the cell into what sits beside it, which
takes the column with it - one keystroke and a row of three is a paragraph with
the other columns' text run together. Both keys still work everywhere else inside
the column, including on an image or a divider. The way out of a row is the
Remove control, which lifts every line out in order and drops only the empty
ones.

**Every column has its own flag gutter, and this was not optional.** An action
point is an attribute on a line, and `Ctrl+Shift+A` or the slash menu will set
one on a line anywhere - including inside a column. The document-wide flag rules
are written against the body's direct children, which a line in a column is not,
so the first working version had a flagged line whose flag was invisible: an
entry in `index.json`, a chip under "Needs you", and nothing marked in the note to
go back to. That is the same phantom the transcript guard exists for. Measured as
`opacity: 0` in the running app, and fixed by rules specific enough to win against
the reveal-on-hover ones, which is the arithmetic the existing flag rules already
document.

**And the body's own gutter deliberately cannot reach into a row.** It runs the
whole height of the note's left margin, so a click level with a row would
otherwise have to guess which of the two or three lines beside it was meant - and
the existing rule takes the last match, which is the line furthest right. Beside
a row, the body's gutter now flags nothing.

**Getting out of a row needed its own answer, added the same day.** Two dead ends
were reported from real notes within hours. A row that starts a note has nothing
above it and no way to make anything: the caret has no position there, and Enter
inside a column makes a line in the column. And the empty line between a row and
a divider, once deleted, could not be typed back for the same reason. The general
shape is that some blocks have no line of their own at their edge - a row has
lines only inside its cells, a divider and a drawing have none at all - so the
boundary beside one is a position no keystroke can create.

Three answers, and all three were needed. **A click in the gap** opens a line
there, but only where there is no line on EITHER side of the boundary. The first
version asked whether either side was a block with no line, which is a different
and much broader question - and it made the editor insert a blank line on any
click in the margin around a divider, since a divider normally has an ordinary
paragraph under it. Clicking a few times inserted a few lines, into real notes.
Corrected the same day: a boundary with a line on one side is a boundary the caret
can already reach, so a click near it goes on meaning "put the caret in the nearer
line". That also makes the gesture self-limiting, since the line it opens is
itself a line at that boundary.
**ArrowUp from the top of a column and ArrowDown from the bottom** leave the row -
to the block on the other side, or to a new line when there is none - because
Chromium's own vertical movement does not reliably leave a grid, and cannot leave
one at all when the position it would move to does not exist. **And Backspace no
longer merges the line below a row into the row's last column**, which is what
turned "delete this empty line" into "move this line into the third column". An
empty line there is removed, and one with something written on it is left alone,
because pulling written text into a column is not something a delete key should
be able to do.

A row inserted where it would start the note also gets a line above it from the
outset, rather than relying on the reader finding one of the three ways out.
Auto-repairing the boundary on every load was the alternative and is worse: a line
the author deleted on purpose would come back by itself the next time the note was
opened.

## 2026-09-04 - A glossary, applied to the summary and never to the transcript

**Decided.** The summariser is given the words this notebook uses, corrects a
plausible mishearing of one of them on the way into the summary, and says which
corrections it applied. The transcript is not touched.

**What it is for.** Speech recognition reliably mishears technical terms and
proper nouns, which is exactly the vocabulary carrying the meaning. Three
confirmed instances in one week, all of that shape: a level in the career ladder
heard as two ordinary words, twice in one 1-1; and two product names wrong
throughout another note, including in its own decisions and in a KPI.

**Why the summary is the place to fix it.** A transcript LOOKS unreliable - it is
choppy, it mislabels speakers, it drops words - so it is read with suspicion. A
summary does not look like that. It is clean, coherent, confident prose, and a
mishearing that reaches it is laundered: it goes from obviously broken text into
something that reads as fact. Someone opening the note in six months sees a KPI
of 32 daily users for a product whose name does not exist, and never connects it
to the one that does. The summary is also the layer people actually read.

**The transcript is not rewritten, and this is the hard constraint.** It is the
record of what was HEARD. Editing a record is a different and worse kind of
damage than leaving it wrong, and it would destroy the one thing the transcript
is for - being the place you go when the summary is not enough. Verified byte
for byte in the running app, before and after a real call.

**What was corrected is stated in the note.** A summary that silently diverges
from its own transcript blurs the line between what was said and what was
inferred, which is the single distinction this note format exists to keep. So a
line reads `"heard" -> meant`, and ends by saying the transcript was left alone -
without that clause a reader who checks the transcript finds a different name and
cannot tell which layer is wrong. It sits above the provenance rather than below,
because it is a fact about the words in front of you and not a footnote about the
machinery, and it is dimmed at full size rather than shrunk to eleven pixels for
the same reason.

It doubles as the only feedback a glossary can give: a term that never appears on
that line is a term the file is missing.

**Only a mishearing, and the model is told so twice.** A glossary term is not
permission to replace a word that is simply a different word - "Meta" in the list
must not turn every "better" into it. Checked with that exact control planted in
the transcript.

**Data in a file, and the seed in the source is short for a reason that is not
about taste.** The glossary is `glossary.txt` beside the notebook, one term per
line, `#` for comments - a text file rather than JSON because it is edited by
hand and JSON punishes that. It is read fresh on every summary, so an edit takes
effect on the next press rather than the next restart.

The seed compiled into the app holds public names only. This repository is public
and has a pre-push hook that refuses private terms, so the client and product
names that caused all three instances CANNOT live in the source at all. They live
in the glossary itself, which is the user's own file and not version-controlled -
which is where colleague names belong anyway. The seeded header is what says so.

Deriving names from Tend's role map would be nicer and is deliberately not done:
Tend reads Nib, not the other way round, and this is not the change that should
invent a dependency in the other direction.

**Meetings only.** A note summarised as a note is mostly the user's own typing,
and correcting a man's spelling of his own project back at him is not what this
is for. All three reported instances came out of a microphone.

**The directory is a parameter.** `readGlossary(dir)` rather than resolving the
data directory inside `summary.ts`, so that module still knows nothing about
where the notebook lives - the same reason every other input arrives on the
request. It also let the tests hand over a scratch directory, and it is what made
them runnable at all: Node's type stripping cannot resolve an extensionless
relative import, so the first version failed to load.

**Not this change, and it is decided as the follow-up.** Giving whisper the same
list as an initial prompt PREVENTS the error where this only CORRECTS it. Its
blocking precondition is now resolved rather than open: `whisper-cli.exe` is on
this machine, found through the `WHISPER_DIR` user variable, and its own `--help`
does list `--prompt PROMPT` with a `max n_text_ctx/2 tokens` limit. That limit is
the real design question for that half - the list may need to be a marked subset
rather than the whole file.

**Verified with a real call.** A seeded transcript carrying both a misheard
technical term and a misheard product name, a scratch glossary holding the right
spellings, and a control word that merely resembles a third term. The summary used
both correct spellings, stopped repeating either misheard phrase, left the control
alone, stated both corrections with the transcript-unchanged clause, and the
transcript came out byte-identical - on screen and on disk. Eleven unit tests over
the reader and the line, including escaping and the empty cases.

## 2026-09-02 - Two rows: what you owe, and what you are practising

**Decided.** The flags split into two sidebar rows - "Needs you" and
"Practising" - and which one a note's flags land in is decided by whether the
note carries the Principle tag.

**What was wrong with one row.** A commitment is finished by doing it. Something
you are working on is not finished at all: "listen longer than it is
comfortable" has no done state. One list holding both made the count
meaningless - it said nine when three were owed - and made every principle look
permanently overdue. The strip under the header had the same problem in a worse
place, because a line that is always in it is a line you learn not to read.

**The tag rather than the flag.** Put as a question, and this was the answer. It
costs the case where one note holds both kinds - a 1-1 summary can carry "send
the underlying material", which is owed, and "listen longer", which is
practised, and splitting by the note's tag cannot tell them apart. A mixed note
lands wholly on one side. What it buys is a rule with nothing to learn, no
second gesture in a gutter where a stray click has already caused trouble once
today, and agreement with how Tend already separates the same two ideas -
`openActionPoints(notes, principleTagId)` was doing this before Nib was.

The cost is pinned in a test rather than left as a surprise, so nobody later
reads it as a bug.

**One branch, not two.** The two lists are the same predicate and the same sort,
differing only in which side of the tag they want. Written as two branches they
would drift.

**Named for what it is.** "Needs you" is a demand and gets answered; "Practising"
is a habit in progress and does not. A row called "To do" beside it would have
made them the same thing again.

**Violet, and on the note rather than the list.** The marker keeps the same ring
shape - both are flags put there by hand, and a different shape would say they
were unrelated - in violet rather than a paler orange, because a near-orange
reads as a weaker version of the same thing. A practice note's flags, its bullet
markers and its count badge are violet in every list, not only inside the
Practising one: they ARE practice flags everywhere, not orange ones seen through
a filter. The first cut coloured only the sidebar marker and the violet row was
full of orange flags, which read as "the same alerts, filtered" - found by
looking at it rather than by reasoning about it.

The done state stays green on both. That is whether a thing is finished, not
which kind of thing it is.

**Not done here, and it is the half that matters most.** Tend turns every Nib
flag into a promise with a clock: `nib:<note>:<alert>`, with no tag guard. So a
principle flagged for practice still arrives there as something owed, whatever
Nib's sidebar now says. That is a change in Tend, in another repo, and it is
recorded here because the split is only cosmetic until it happens.

**Verified in the running app.** A 1-1 with two things owed, a principle with two
to work on, and a note with neither: two rows with the right counts and
different marker colours, each row showing only its own note, and the strip
listing what is owed and nothing else. Eleven unit tests over the counts, the
lists, the naming and the accepted cost.

## 2026-09-02 - A summary goes to the note that asked for it

**Decided.** `summarise` carries the note's id, not a reference to the editor's
body. When the answer arrives and that note is no longer on screen, the note is
patched on disk instead.

**What happened.** A summary was started on one 1-1, the author changed card to
read another while it worked, and the first note's summary was pasted at the top
of the second one - and saved there. Reported an hour after the transcription fix
for the same underlying mistake shipped.

**Why this one is worse than the transcription version.** `transcribeBlock` held a
CHILD of the body. A note switch detaches it, and `after()` on a parentless node
is a no-op, so the result vanished quietly: a wasted call and nothing else.
`summarise` held the body ITSELF - and the editor reuses that one contenteditable
for every note. So the reference stayed perfectly valid and simply started
pointing at a different meeting. `root.insertBefore(section, root.firstChild)`
then did exactly what it was told, to the wrong note, and `onBodyInput()` saved
it. One conversation's account of itself written into another's, which is the
worst thing this app can do.

Both halves of a summary leak, not just the block: `fillAnswers` also ran against
whatever body was there, so a 1-1 note's answers could land under another 1-1's
identical template questions. In the real incident they did not, because the
summary that leaked came from a note with no prompts - luck, not design.

**The lesson, which is not "check the other one too".** It was sitting in plain
sight while the transcription fix was written, in a function that had already
been read that session. The durable rule is that `bodyRef.current` captured
before an await never means "this note" afterwards - the element outlives every
note in it - and the only thing that still means this note is its id. The test is
`loadedId.current === noteId`, never `root !== null`, which is always true and was
the old guard.

**Shared insertion, so both paths agree.** `insertSummary` runs against a root -
the live body, or a detached copy of the stored HTML - and does the whole job:
fill the answers first (the provenance line reports how many), build the block,
put it at the top, normalise. Two copies of that is how an off-screen note would
quietly start getting a different shape from an open one.

**In the renderer, not the main process.** It is the side with a DOM. The main
process would have to do the same placement by string surgery, on HTML the
renderer owns.

**Verified with a real call.** Two seeded notes carrying the same template
prompts, so a leak had two ways to show. Summary started on A, switched to B
while it was in flight - confirmed still running after the switch - and it landed
in A only: one summary, about A's conversation, three of its own questions
answered. B got no summary, no filled answers, and still held only its own words.
Back on A the summary sits at the top with its provenance line.

## 2026-09-02 - A transcription survives you changing note

**Decided.** A running transcription is no longer tied to the element that
started it. The block is found again by its audio path when the words come back,
the note is patched on disk when it is not the one on screen, `working` never
survives a reload, and one audio file cannot be handed to two whispers.

**What it looked like.** "When I transcribe and change card the transcription is
cancelled - is that meant to happen?" It was not cancelled. Nothing anywhere
cancels one: whisper runs in a child process off the main process and finishes
the job. What was lost was the result.

**Why, measured rather than reasoned.** The editor keeps ONE contenteditable and
swaps its `innerHTML` per note, so the recording block a transcription is holding
is detached the moment the card changes - with no parent at all. `after()` on a
parentless node is a no-op by specification, so the line that places the
transcript did nothing, threw nothing and logged nothing. The progress
percentages went to the same invisible node, which is why coming back showed a
block that had apparently sat at nothing for ten minutes, and
`state = 'transcribed'` went with them, so the note on disk still said `recorded`
and offered the click again.

**And that offer is what did the damage.** Accepting it starts a SECOND whisper on
the same audio, because the guard against that lived on `data-state` - on the
block that was thrown away. Two of them, each holding a 1.08 GB model plus
compute buffers on an 8 GB card, and the third attempt died with `CUDA error: out
of memory`. whisper.cpp turns that into a hard abort rather than a message, so
what surfaced was exit `0xC0000409` and the last four lines of stderr, which
happened to be about reading the audio file. Two real conversations looked
corrupt for an afternoon and both files were perfectly fine - verified by running
the identical command by hand once the GPU was free, which transcribed them
without complaint.

That is the whole reason this is one entry and not two. A silent dropped result
and a GPU out of memory look like unrelated bugs; the first causes the second.

**A separate, permanent trap, found on the way.** `working` reaches disk - setting
it mutates the body and the next save takes it, and typing one line during a
transcription is enough. Left there it is forever: `transcribeBlock` returns
immediately on `working`, and the load-time rescue only looked at recorded,
failed and transcribed. So the block said "transcribing…" and no click could ever
retry it. Now `forgetStaleTranscribing` puts it back to `recorded` on load,
sparing only paths actually going through whisper this second.

**Before `applyRecordingBlocks`, not after.** That correction has to run before the
pass that writes the label FROM the state. Put after it, the state was right and
the block still read "transcribing…" - which the test caught on its first run,
and which would have been the same bug wearing a different face.

**The off-screen write happens in the renderer.** It is the side with a DOM, so the
same `placeTranscript` runs against a detached copy of the stored HTML and an
off-screen note ends up with exactly the shape an open one would. Two copies of
that placement logic is how the two would quietly stop agreeing. The note is read
immediately before it is written rather than from anything cached, and the index
is updated too - `note:write` only writes the file, so without that the card
keeps its old preview for a note that just gained nine thousand words.

**In-flight paths live in a ref, not in the DOM.** That is the point: it outlives
the element. `data-state` cannot guard against a double start because a note
switch throws away the thing carrying it.

**What is deliberately not done.** Nothing cancels a transcription, still. It runs
to completion and lands where it belongs, which is better than cancelling - the
work is minutes of GPU time and the reason to start it is to walk away. A cancel
button may be worth having; losing the work by accident was never the thing to
fix.

**Verified in the running app, with real whisper.** Synthetic audio, because the
real recordings are somebody's 1-1s and copying one into a temp folder to test
with is a mistake this project has already written down. A note started
transcribing, clicked twice on purpose, then left for another note: exactly one
whisper process across forty samples half a second apart, the transcript arrived
in the note that was not on screen, the note that WAS on screen was untouched,
and going back showed the transcript sitting directly after its recording with
the block marked transcribed. Plus a block seeded as `working` loading back as a
clickable `recorded`.

## 2026-09-02 - A summary also answers the questions the note came with

**Decided.** When a note holds predefined questions - a template's prompts - the
summary answers the ones the conversation answered and writes each answer under
its own question. In addition to the summary block, which is unchanged.

**What was missing.** A 1-1 note starts from a template: six headings, eight
prompt lines, the questions you meant to ask already on the page. Recording that
conversation and summarising it produced four sections at the top and left every
one of those questions sitting there unanswered. It is the one shape where a
transcript and a note are looking straight at each other and neither says so -
the answers were in the transcript, the questions were in the note, and nothing
joined them.

**The unit is the LINE.** This is the part that decides whether the feature
works, and it took being told. A prompt in the 1-1 template is not one question:
"Hur går det med det vi kom överens om förra gången? Något som behöver ändras,
eller kan vi checka av det?" is two questions and one thing a person asks.
Splitting on the question mark gives two half-answers to that. Keying on the
heading gives one answer where "Energi och friktion" needs two, because the
fortnightly rotation writes both weeks into the note as separate lines. So: one
answer per prompt line, covering every question on it, keyed by an id that
addresses the line rather than its words.

**Under what you wrote, never over it.** The answer goes at the end of the run
belonging to its line, below anything typed there during the conversation, and
nothing hand-written is touched. That was the choice made when it was put as a
question, and it is the same rule the instruction already ran on: what you typed
while it was happening is a judgement the transcript does not contain. It also
decides what gets sent - the existing text goes to the model so it adds rather
than restates, but a previous pass's own answer does not, because feeding that
back would have the model defer to itself.

**One call, not two.** The questions ride along with the transcript in the same
request. The transcript is what this costs, so asking a second thing about the
same words in a second call doubles the bill - and the two halves of the answer
should agree with each other, which two independent calls cannot promise.

**A signature, not every heading.** A question is a wholly-italic paragraph,
which is how both shipped templates write one and the shape `story.ts` already
reads back. A heading ending in a question mark counts too, but only in a section
with no italic line at all. Treating every heading as a question was the
alternative and it fills in under "Anteckningar" and under a heading typed
mid-meeting to separate two topics - the model writing into structure that never
asked anything. The cost is that a template written without italics is not
recognised, and that is the failure worth having: nothing happens, rather than
something unasked-for happening.

**Blank beats plausible.** The instruction says to leave a question out unless
the conversation actually answered it. These are questions you chose to ask, and
a confident invention under one that never came up is worse than an empty
section, because an empty section is readable as "we did not get to it". The
verification run bore this out: of eight questions six were answered, and the two
the conversation never reached - the balance-of-pressure week and "Något annat" -
were left exactly as they were.

**It says so, twice.** The panel counts the questions before you press, and the
summary's provenance line reports how many were answered afterwards. The summary
block itself sits at the top under its own heading and could not be mistaken for
yours; an answer filled in under your fifth heading, in your structure, could -
and finding one later without having been told is the moment you stop trusting
which words in the note are yours. `data-filled` marks each one and a rule down
its left says it at a glance.

**And the question moves too, which the first version missed.** Marking only the
answer was not enough: a question and its answer are both a paragraph of body
text at the same size and weight, one of them italic, and in a real note they ran
together. Reported after the first real 1-1 went through it. Both ends move now
and in opposite directions - the prompt is dimmed, the answer keeps full contrast
and gains an accent rule and a wash. A prompt is scaffolding, the same words
every fortnight, and once something is written under it nobody reads it again;
dimming it is what lets the answer stand out without being loud. The prompt rule
is keyed on the same wholly-italic signature the fill-in uses, so it also makes
visible which lines the app treats as questions - what the button will do stops
being a surprise.

**It skips the app's own blocks by `blockKind`, not by its own attributes.** A
transcript read back from disk arrives wrapped in a paragraph - measured, not
assumed - so the top-level child standing for it is a `p` holding nine thousand
words of meeting. Left in the scan it classifies as prose and counts as something
you wrote under the question above it: the answer would land beneath the whole
transcript, and the model would be told you had written the meeting out by hand.

**Meetings only.** Summarising the whole note instead reads the note's own text
as the source, so asking it to answer that text's questions out of that same text
is a circle. A transcript is a different source, which is the entire reason there
is anything to fill in.

**Verified with a real call.** The shipped 1-1 template seeded into a scratch
notebook with a transcript placed last - the position that can fool the scan -
then the real Summarise button, the real panel, Haiku, and the real model. Six of
eight questions answered, both rotation weeks under "Energi och friktion"
answered separately, the hand-written line still there with the answer below it,
the transcript intact and not misread, nothing flagged, and every answer still
present after a reload past the sanitiser. Plus thirteen unit tests over
`promptLayout`, which is where the placement decision lives.

**Then checked against the first real one.** An 18-minute 1-1, 355 transcript
lines, read back off disk. Eight prompt lines, six answered, zero misplaced - and
the two left blank were both the rotation's other week, which is exactly right
for a conversation that only asked one week's questions. Worth recording how the
blanks were checked rather than assumed: the transcript has no line anywhere
about a technical blocker, so that question genuinely never came up. The other
blank is the interesting one - there IS a nearby passage about finding a balance
in how much to lean on AI without losing the habit of thinking, and the question
asks about balance between pressure and time to learn. Adjacent, not the same,
and it was left alone. The rule errs toward the blank, and on this evidence that
is the right direction.

## 2026-09-01 - A summary's own headings cannot be flagged

**Decided.** `cycleAlert` refuses to put a flag on a heading inside
`[data-summary]`. It still clears one that is already there.

**What happened.** A real note came back with its summary's first heading -
`Sammanfattning` - carrying `data-alert="done"`, so the index held an action
point whose text was the opening 160 characters of the summary. Nothing in the
code sets that by itself; every path that writes `data-alert` needs a gesture.
The gesture is the point though: the gutter runs the whole height of the
document's left margin and a heading is a valid target in it, so a stray click
level with the first line of a summary flags the summary. Then the three-state
cycle - flag, done, gone - turns the obvious attempt to undo it into a green
tick rather than into nothing.

**Why it matters more than it looks.** A flag is not decoration. It is an entry in
`index.json`, an action point on the card, and a promise with a clock on it once
Tend reads the index. Filing a summary's heading there invents a commitment out of
a section title, which is the same failure as the auto-flagging removed earlier
today, reached by a different route.

**In `cycleAlert`, not in the gutter's candidate list.** The reason is about the
block and not about which gesture reached it, and `Ctrl+Shift+A` with the caret in
the heading is the other way in. One guard covers both.

**Refusing to create, not refusing to touch.** The check sits inside the
`state === undefined` branch, exactly where the empty-line guard sits and for the
same reason: a heading flagged before this existed has to stay one click from
being cleared. A fix that stranded the note that reported the problem would be
worse than the problem.

**Only the headings.** The action lines are the whole reason a summary is worth
flagging, and whether the summary's prose or a decision line deserves a flag is a
judgement left to whoever is reading it. Just the structure the summary writes
stops being a target.

**Verified in the running app.** Three real pointer events into the gutter of a
seeded note: an already-flagged summary heading cleared, an unflagged one refused,
and a heading typed outside the summary still flagged. Plus three unit tests over
`isSummaryHeading`.

## 2026-09-01 - A summary flags nothing; flagging is a decision you make

**Decided.** Action points in a generated summary are listed, never flagged. The
`kind` parameter that used to decide it is gone from `summaryHtml`, and so is the
`newAlertId` it needed. Every summary now carries the flag-all control that only a
note's used to get, and a summary written under the old rule keeps its flags and
gains that control on load.

**Why.** A flagged line is `data-alert` in the note, an entry in `index.json`, an
action point on the card, and a promise with a clock on it once Tend reads the
index. So the old behaviour took a list the model chose out of half an hour of
talking and made the reader answerable for it before they had read it. That is a
lot of consequence for an inference.

**This was already half-decided and the half was the whole thing.** A note's
summary was exempted on 2026-08-31 because summarising a story about a
conversation in 2019 flagged "presented three arguments" and "held the position" -
the past tense, not a task. The reasoning given for keeping it on meetings was
that a promise made out loud and left in a summary nobody reopens is not a
promise. True, and not an argument for who decides: the fix for a promise that
would be forgotten is a control that flags all of them in one click, which the
note case already had. Deciding which lines are actually yours takes ten seconds.

**The parameter went rather than being defaulted to `note`.** A parameter with one
live value is somewhere for the old behaviour to come back from. There is now no
argument that turns flagging on, and the test asserts that passing the old ones
anyway changes nothing.

**Old summaries keep their flags.** Unflagging them on load would be the same
mistake pointing the other way - some of those lines have been acted on, and a
flag that disappears on upgrade is worse than one that should not have been set.
They get the control instead, backfilled by `applySummaryBlocks` the way the
transcript's delete cross is, and placed after the last action line so it sits
under the list rather than below the signature.

**Verified in the running app, both directions, as far as the index.** Two seeded
notes - one summary in the old shape, one in the new - driven through
`scripts/e2e.mjs`. The old one loaded with both flags intact, gained the control
reading **"Ta bort flaggorna"**, and one click took both flags off, both ids with
them, and left `alerts: []` in `index.json`. The new one loaded unflagged with
nothing in the index, and one click put two flagged lines in the note and two
entries with fresh ids in the index. The index round trip is the part worth
driving: a line that loses its flag on screen and keeps its promise in the file
would be the worst of the three states.

## 2026-09-01 - A recording goes to the top of its note, not the bottom

**Decided.** A finished recording's block is inserted at the top of the note -
under a summary if there is one - rather than appended at the end. Its transcript
still goes immediately after it. Existing notes are not reordered.

**What was wrong with the end.** The end was never a decision; it was where the
last thing that happened landed. The reason for not using the caret is still
sound - the caret is wherever you were typing during the meeting, and a block
dropped into the middle of that sentence is not what **stop** should mean - but
"not the caret" was answered with "the end". The first meeting marked with
moments settled it: nine screenshots, and the recording, its controls and a
half-hour transcript all sat below the ninth. Opening the note meant scrolling
past every image to reach the thing the note is about. It costs one line at the
top rather than a wall, because the transcript is folded.

**Under the summary, not above it.** The summary is an account of the meeting and
the transcript is the meeting, and that is the order to read them in. It also
means the summary keeps the place it already had, at `root.firstChild`.

**A second recording goes after the first, and that is the whole difficulty.**
Document order is what pairs a transcript with its own recording block in
`transcriptsWithMarks`, and what tells the summary which half of a two-recording
conversation came first - so recorded order and document order have to stay the
same thing. `recordingInsertAt` therefore returns the position after the last
recording OR transcript, whichever is later.

**Not "after the block, or two on if a transcript follows".** That was the first
version, and the note that prompted this showed why it is wrong: it had saved as
`<div data-recording><p></p><details data-transcript>`, with an empty paragraph
in between - left over from the place-to-type the old code appended
unconditionally. A rule that looked only at the next child would have inserted
the second recording into that gap. On screen that is a blank line; to
`transcriptsWithMarks` it is a transcript now preceded by the wrong block, which
files every screenshot under the wrong meeting.

**The place-to-type is now conditional.** The empty paragraph is appended only
when the block lands last. Anywhere else it is a blank line shoved above content
that was already there - and it is what produced the gap above.

**Existing notes are left as they are.** The alternative was the rule
`applyTranscriptBlocks` uses, putting the order back on every load so old notes
get it too. Rejected: it would move blocks in notes where prose was deliberately
written above them, and reordering somebody's document on open is not a
placement change. An old note keeps its block at the bottom, and a second
recording added to it still goes below - which is both where it used to go and
the only place that keeps the order.

**Stop scrolls the block into view, minimally.** At the end of the note the block
appeared next to where you had been typing, so stopping showed you the result. At
the top it can be off screen, and the block is the only place the offers to
transcribe or to trim live. `scrollIntoView({ block: 'nearest' })` does nothing
when it is already visible.

**Verified against the app, and it corrected the plan.** Thirteen unit tests over
`recordingInsertAt` and `blockKind`, then a run of `scripts/e2e.mjs` against a
scratch notebook seeded with a note of the same shape - moments as images, block,
empty paragraph, folded transcript. The live DOM came back `p p p div p p p`:
the transcript is a **paragraph** once loaded, not the top-level `details` it is
on disk. So `blockKind` asking about the subtree rather than the child's own
attributes is load-bearing rather than defensive, and the measured seven-kind
array is pinned as a test. The one assertion that failed was the one where the
expectation had been written from the note file instead of from the app.

## 2026-09-01 - The recording knows when the call ended, so it offers to stop there

**Decided.** When a recording is stopped, the file is scanned for a stretch where
every channel is under a peak of 512 for at least twenty seconds. If one is found
with real audio left over on either side of it, the block carries
`data-call-end` and offers **"the call ends at 14:10 · trim the rest"**. Taking
the offer shortens the audio in place and drops the transcript lines past that
point, together, after asking.

**Why the file can answer this at all.** When a call drops, the microphone stream
and the machine's output stream stop delivering at the same instant, and what
lands in the file is not a quiet room - it is nothing. A live capture never does
that. On the meeting that prompted this, the recording never fell below a peak of
a few thousand while the dead stretch never rose above 312, which is not a close
call. That is also why the test for it is peak-based and not
speech-detection: this is not asking whether anybody is talking, it is asking
whether the capture is still running.

**Near-silence, not exact zeros.** The first attempt looked for runs of literal
zero and was wrong on the real file: single 100 ms blocks inside the dead stretch
carried a handful of samples peaking at 224, which split one 83-second answer
into pieces and moved the suggestion 36 seconds past the truth. Blocks with a
peak threshold survive that and still cannot be tripped by somebody being quiet.
The test named "stray samples in the dead stretch do not break the run" is that
bug, kept.

**The longest stretch wins, not the first.** Muting yourself mid-meeting produces
the same shape as a call ending. Between the two, the longer one is the better
guess: the mistake this exists for leaves minutes behind, not seconds.

**Verified three ways.** Twelve unit tests over built files - a dropped call, a
recording left running into an empty room, a ten-second pause that must NOT
trigger, mono, a file that is silence from the start, the stray-sample
regression. Then against the two real recordings on this machine: the 19-minute
one answered `ends 14:10 · dead 83s · tail 220s`, which is exactly where the call
ended by hand, and the 53-minute meeting that was stopped properly answered
nothing - the false positive that would have mattered most. 0.2s over 70MB, 0.4s
over 200MB. Then end to end in the running app: the offer survives the sanitiser
and a load from disk, cancelling changes nothing, and confirming leaves the audio
at exactly 60 seconds with 7 of 22 transcript lines and a relabelled summary.

**Both halves or neither.** Shortening the audio and leaving the words that came
after it would leave the note describing a conversation the file no longer holds,
which is worse than either mistake alone. The lines go by the timestamps every
transcript already carries, so this reaches transcripts written before the
feature existed.

**It is an offer, never an act.** It appears on a recording and on a transcribed
one alike - discovering the mistake after reading the transcript is if anything
the likelier way round - and it goes through the same dialog as discarding the
audio. The one artefact here that cannot be made a second time does not get
shortened because a heuristic was confident.

**What was rejected.** Trimming automatically on stop, which is the same argument
as above. Detecting it during capture in `recorder.ts`, which would only ever
help recordings made after it shipped, where reading the file works on everything
already in the notebook. And using whisper's silence handling for it, which
answers a different question and costs minutes rather than a fraction of a second.

**A measurement that came out the other way.** The concern that made this look
urgent - that a long silence would make whisper invent sentences, which is why
PLAN.md flags `--vad` being off - did not reproduce. Fed the 93-second dead
stretch, the Swedish model returned empty segments labelled `speaker ?` rather
than filling it in. So the reason to cut is what the tail contains, not what the
transcriber does with the gap.

## 2026-09-01 - The summary could not read a long meeting, which is the only kind worth summarising

**What happened.** Summarising a 53-minute meeting failed with
`Could not start Claude Code: spawn ENAMETOOLONG`. The prompt was passed to the
`claude` executable as `-p <prompt>`, and Windows caps a whole command line at
32,767 characters. That transcript is around 40,000 characters on its own, before
the instruction, the schema and the system prompt.

**Fixed in keel 0.1.9**: the prompt goes in on stdin, which has no such limit.
Measured, 45,072 characters through it, exit 0, the schema still honoured. See
`keel/src/claude/ask.mjs` for the whole reasoning, including why the pipe is
closed the instant the prompt is written.

**The part worth remembering is the shape of the failure, not the fix.** The
ceiling sat at roughly forty minutes of meeting - so every test recording worked,
every short call worked, and the feature broke precisely at the point where it
starts being worth having. A limit that scales with the input a feature exists
for is invisible until the day it matters, and this one had been shipped since
the summary was built.

It also means nothing in this app should pass user content as a command-line
argument. `summarise` is the only caller of `ask`, so there is nowhere else to
fix today, and this is the note to read before adding a second one.

## 2026-08-31 - The second copy of the whisper payload is gone

**Decided.** `%LOCALAPPDATA%\whisper` is deleted. 1.47GB, 47 files, nothing in it
unique: `D:\whisper` holds the large Swedish model under the active name, the
English model, `small` kept beside it as `ggml-small-q5_0.bin` for comparing
against, and the binary.

**Why it had to go rather than be re-synced.** Since the model swap it held
*small* under the name `ggml-model-q5_0.bin` - the name the large one now uses.
`WHISPER_DIR` is authoritative, so nothing that inherits it ever looked there;
anything that did NOT inherit it fell through to a copy that transcribes
measurably worse, with nothing in the app saying which one ran. Keeping it in
step was the other option and is the one with a trap in it: it only stays correct
until the next swap that somebody forgets to mirror.

**What a process without `WHISPER_DIR` gets now**, which is the point:

```text
whisper-cli.exe is not in D:\Repo\Tools\.whisper.
Set WHISPER_DIR to the folder holding Release/ and the models.
```

A complaint naming a path, rather than a quiet fallback to worse output. Both
languages verified ready through `whisperStatus` afterwards.

## 2026-08-31 - Who spoke comes from the wiring, not from the voice

**Decided.** A meeting is recorded as **two channels** rather than one: the
microphone on the left, the machine's own output on the right. whisper is then
given `-di`, which labels each segment by which channel was louder, and the
transcript prints a name on the turn - "Jag" for the near side, and the note's
sub-category for the far side, because that is the filing the author already did.

**What was rejected.** Telling one person from another *within* the far side.
That is real diarization: voice embeddings and clustering, a separate model stack
outside whisper.cpp, and it degrades exactly where a meeting is hardest - several
people talking over each other through one channel. It also is not the question
being asked. The summary's job is to separate what the author promised from what
somebody else promised, and "which side of the call" answers that completely.

**The cost is not what this file used to claim.** `recorder.ts` said keeping the
two apart "doubles the transcription". That is true of transcribing two files;
this is one file, and whisper mixes down to mono for the words and uses the
stereo only for the label. **Measured on a 50-second clip: 9.3s against 7.9s.**
Eighteen percent. What it does cost is the file - 3.8 MB a minute against 1.9 -
which only became affordable when the audio stopped being deleted with the
transcript, and only became *useful* for the same reason.

**Verified end to end**, not assumed:

```text
00:00:22 | 0 | om andra YouTubers.
00:00:24 | ? | Sa vi kan ju forsoka fa med det ocksa
00:00:26 | 1 | och se hur det har tolkas, transkriberas.
```

The label turns over at the seam of a file built with the first half in the left
channel and the second in the right, and the segment lying *across* the seam
comes back as `speaker ?` rather than as a guess. The Web Audio graph was checked
separately in the renderer with two oscillators at different levels: the
processor sees two channels and the peaks come back 0.9 and 0.3, so the sources
reach the file still apart rather than summed into both.

**The caveat, which is the author's actual setup.** He works on speakers, not
headphones, and the room occasionally feeds back - so his microphone also hears
the far side and the left channel is not purely him. It survives: the right
channel has the call at full level straight off the machine while the left has it
through a room, so the right still wins those segments, and while he talks there
is usually nothing coming out of the speakers at all. Genuine overlap comes back
as `?`, which is the honest answer.

`echoCancellation` on the microphone stays **off**. Turning it on would clean the
left channel up and is the lever to reach for if the labels do smear, but it also
processes the one recording of a conversation that cannot be made again - and a
transcript is worth more than a label on it.

**What the label is not.** It says which side of the call spoke. The *name* is
only what this notebook calls that side, taken from the folder the note sits in.
That is why getting it from the filing is honest and getting it from the words
would not be, and it is why the summary is told the labels come from a microphone
rather than from recognising anybody's voice.

## 2026-08-31 - A screenshot pasted during a meeting remembers when

**Decided.** An image pasted while a recording is running, and any line marked
with the new **Mark** button beside Stop, carries `data-at` - the offset in
seconds - and `data-rec`, the recording it belongs to. The note shows a small
`14:32` beside it; clicking that opens the transcript and lands on the words that
were being said then. The summary gets the moments threaded into the transcript
at the right line.

**Nothing is written into the audio file.** It was the obvious place and it is
the wrong one: the WAV is the only artefact here that cannot be made a second
time, and it does not need to hold this. The offset comes from
`recorder.seconds()`, which counts samples rather than wall clock, so it cannot
drift from the file it points into. Data attributes survive the sanitiser - the
same mechanism `data-canvas` and `data-alert` already rely on - so the moment
survives a save and a reload, while the label itself is rebuilt on load like the
transcript's cross.

**Saying "Bild" out loud was rejected.** It interrupts the meeting, and it depends
on the transcriber hearing one specific word correctly - which is the exact
failure that made the model swap necessary in the first place.

**Marking marks the line the caret is in**, rather than inserting a new one below
it. You press it mid-sentence and the sentence keeps going; a button that moved
the caret into a fresh block is a button you stop using in the third meeting.
Pressing it again on the same line takes the mark off, because there is otherwise
no way to correct marking the wrong one.

**The honest limit.** The summary call is `claude -p` with its tools off, sending
text. So the model is told `[14:32] (skärmbild)` - that something was on screen,
and when - and is told explicitly that it cannot see the picture and must never
describe one. Making it actually see the image is a change to keel's `ask` and a
separate job.

## 2026-08-31 - The e2e harness gets its own userData, not just its own notebook

**Decided.** `scripts/e2e.mjs` now passes `--user-data-dir` as well as inheriting
`NIB_DATA_DIR`.

**What happened.** A test run against a scratch notebook deleted a real
recording. `NIB_DATA_DIR` is not enough on its own: recordings live in `userData`
rather than in the data directory, and the startup sweep removes every recording
whose note the *current* index does not know about. Pointed at a seeded scratch
notebook, that is all of them - so the run reached into
`%APPDATA%\nib\recordings` and emptied it. The file was an orphan that the
author's own next launch would have swept anyway, and it was still not this
harness's to delete.

The project rule was already "always point `NIB_DATA_DIR` at a scratch folder so
a test never writes into real notes". The rule was followed and was insufficient,
which is the useful part: an isolation rule that names one directory is only as
good as the assumption that all the data is in it.

## 2026-08-31 - The Swedish model is large, and the fallback copy is now a trap

**Decided.** `D:\whisper\ggml-model-q5_0.bin` is KBLab's **large** checkpoint. The
small one it replaced is kept beside it as `ggml-small-q5_0.bin`, for comparing
against. No code changed: the filename is what keel maps `sv` to, so the swap is
a rename.

**Measured on a 50-second clip of the author alternating with a YouTube video,
which is the mixed case a meeting actually is.** Same file, same flags, both
models:

```text
small   10.5x real time   "guidat till Mandina Svenska YouTubers"
large    6.3x real time   "guidad hur man blir en svensk YouTuber"
small                     "senskriveringsprogrammet kladde av"
large                     "transkriberingsprogrammet klarar av"
```

Everything else in the clip was the same in substance. So the difference is not
in the ordinary sentences - it is that small answers a phrase it cannot hear by
**building a plausible one**, complete with an invented proper noun. A dropped
word is visible. "Mandina" reads like something that was said. That is the
failure the first real meeting hit, and the reason this was worth an hour.

**A 45-minute meeting goes from 4.3 minutes of waiting to 7.1.** On an RTX 3070,
1.03GB of weights against 8GB of VRAM. Not a consideration.

**What is worse: large quantises its timestamps to whole two-second blocks**,
where small reports 3.32 and 7.42. Two seconds is precise enough to jump to a
moment in a transcript and for a summary to point at one, so this was not worth
keeping small over - but it is visible in the note.

**The trap this creates.** `WHISPER_DIR` points at `D:\whisper` and, per
`keel/whisper`, an explicit setting is the answer right or wrong - so the second
copy of the payload at `%LOCALAPPDATA%\whisper` is never consulted while that
variable is set. It still holds **small** under the name
`ggml-model-q5_0.bin`. Any process that does not inherit the user environment
variable - the failure this project already has a warning about - now falls back
to a copy that transcribes measurably worse, and nothing in the app says which one
ran. The copy is 1.5GB on C: and either wants deleting or wants the same swap.

## 2026-08-31 - The audio outlives the transcript

**Decided.** A recording is no longer deleted when its words land in the note. It
stays on disk until it is discarded from the block on purpose, and a transcribed
block offers both things worth doing with it: transcribe again, or discard the
audio. Discarding asks first.

**What happened.** The first real meeting went through it. The transcript came
back about nine tenths right, with some things heard as entirely different words -
and the audio was already gone, so there was no second run to be had: not with a
better model, not with a better prompt, not at all. The old behaviour read as
tidy. What it actually did was make every mistake permanent at the moment it was
least understood, which is the second the transcript appears and before anyone has
read it.

**Nine tenths is fine for a summary and not fine for a record.** The summary pass
reads over a misheard word. A person reading the note back in a month does not, and
the words most likely to come out wrong are names - the ones a meeting note is
least able to be wrong about.

**`transcribed` stopped meaning "the audio is gone", so `lost` had to start.** The
two were the same state before because they always coincided. Now a block can be
transcribed with its file still there, and the load-time check that marks a
recording `lost` covers transcribed blocks too - which is also what quietly
migrates every note made before this: their audio really is gone, so they load as
`lost` and stop offering a second run that could never happen.

**A second run replaces the transcript rather than stacking under it.** Found in
document order, stopping at the next recording. The first version walked siblings
and looked wrong in a way only the app could show: a transcript comes back from
disk wrapped in a paragraph, so the block's next sibling is a `p`, not the
`details` inside it, and the check quietly matched nothing. Two transcripts, no
error. `node scripts/e2e.mjs` caught it on the first run.

**And the confirmation on deleting a transcript had to be rewritten**, because it
said the audio was already gone and offered that as the reason to be careful. It
is not necessarily gone any more, and where it is not, the words can be made
again.

**What this costs is disk.** 1.9MB a minute, so a 45-minute meeting is about 86MB
sitting in `userData/recordings` until it is thrown away. The startup sweep still
clears recordings whose note is gone. Kept audio whose note is alive is the user's
to discard, which is the whole point of the change - an app that quietly tidied
these away would be back where it started.

## 2026-08-31 - The mentions footnote folds, and the fold is a reading preference

**Decided.** The "Mentioned in N notes" heading is now the control that folds the
list away, the chip titles are capped so several fit a row, and the rows are
bounded at 16vh with their own scroll. The open/folded choice lives in view
preferences, so it holds for every note.

**The case that broke it was a hub note** - one note that lists a dozen others,
each of which links back to it. The panel sits below the scrolling body on
purpose, so every row it takes is a row the note loses. Measured on a fixture of
twelve mentions: 411px of a 714px editor, 58%, with the note being read squeezed
into what was left and no way to say otherwise. Each chip was 370px of a 640px
column, because the title was never truncated, so twelve mentions meant twelve
rows.

**On a hub note the panel is also a second copy of the note.** The body lists the
twelve, and the footnote lists the same twelve back. That is not a reason to drop
backlinks on notes that link out - the general case is still worth having - but
it is why the panel had to become something you can put away.

**The heading is the control, rather than a separate chevron button.** It already
carries the count, so a folded panel still says twelve notes point here. Hiding
the rows without hiding the fact is the only version of folding a footnote that
does not lose information.

**Remembered globally, not per note.** Whether backlinks are worth screen space
is a fact about how someone reads, not about which note is open: navigating by
backlinks means wanting them everywhere, and ignoring them means wanting them
gone everywhere. Per-note state would also have meant putting view state into
note data, which the notebook does not do.

**Defaults to open.** Folded-by-default would leave a first-time reader with a
grey line and no reason to press it. The height cap is what makes open safe, and
it binds on the rows alone - the rule, the label and the margin above are fixed
cost and do not grow with the notebook.

## 2026-08-30 - An empty summary wrapper is not a summary

**Decided.** On load, a `[data-summary]` block holding neither the model
signature nor any action line is unwrapped - its contents move up into the note
and the wrapper goes.

**The bug.** The summary block is ordinary editable text, deliberately: you have
to be able to fix a sentence the model got wrong. So its contents can be deleted,
and deleting them leaves the `div`. It draws a rule under itself to mark where
the machine stopped writing, so an empty one is a line across the note that
cannot be removed - it is a border, not a character, and there is nothing to put
the caret on.

**And it takes a hostage.** Chromium answers a deletion that empties a block by
pulling the next block into it, so the note's own first heading ended up inside a
wrapper it had nothing to do with. On the note this was found in, the whole note
below the rule was outside the wrapper and the heading above it was inside.

**Recognised by the signature and the action lines**, both of which every
generated summary has and neither of which anyone types by hand. Unwrapped rather
than removed - whatever ended up in there is the note's now, and deleting a
heading to tidy up a border is not a trade worth making.

**Not made atomic like a transcript.** A transcript is a record and editing it is
meaningless; a summary is a draft about you, and correcting one is the point.

## 2026-08-30 - One click for all of them, in the summary, not in a dialog

**Decided.** A note's summary ends its action list with a control:
"Flagga alla N som atgardspunkter". Clicking it flags every line the summary
wrote; once they are flagged it reads "Ta bort flaggorna" and takes them off
again. Meetings are unchanged - they still flag themselves.

**The alternative was a modal after every summary**, listing the action points
with checkboxes. Three reasons it is worse. It arrives before the summary has
been read, and whether a line is a promise is a judgement about the paragraph
above it - shown alone in a dialog, that context is gone. It arrives after a wait,
so the first thing back from a slow operation is a form rather than the answer.
And it would almost always be answered the same way, which makes it a thing you
click through - and a dialog clicked through looks like consent without being it.

**What was actually missing was the price of the plural.** One gutter click is
right for one line and wrong for four. A control where the lines already are
fixes that without putting anything between the summary and reading it.

**The lines it acts on are marked, not inferred.** `data-action` is written on
each one, so a line typed in among them later is left alone in both directions -
position under a heading would have been a guess.

## 2026-08-30 - A note's action points are listed, a meeting's are flagged

**Decided.** `summaryHtml` takes the kind. A meeting's action points carry
`data-alert`; a note's are written as plain lines.

**What went wrong.** Summarising a note about something that had already happened
produced two flagged lines describing what the writer did - the past tense, not
tasks. Flagged means promised, and a flagged line reaches Tend as an open
promise, so a note about a finished conversation created two commitments nobody
made.

**Two faults met there.** The instruction for a note asked for "any action the
writer clearly took on", meaning committed to - and the model read it as
performed. In a note written in the past tense about something you did, every
sentence is an action you performed, so it answered correctly and the question
was wrong. It now says an action is a task still ahead, gives the failing example,
and says a past-tense note contains none however many verbs it has.

**And nothing but a meeting flags itself.** A promise you made out loud in a
conversation belongs in Tend without being asked twice; a line a model lifted out
of your prose does not. The lines are still there to read, and one click on the
gutter turns one into a real action point - which is the right amount of work for
a decision about what you owe somebody.

**Implied commitments in a MEETING still flag themselves**, unchanged: "I can
take a look at that" is a promise in effect, marked "(underforstatt)" so the
reader knows it was inferred rather than heard.

## 2026-08-30 - An action point in a summary looks like an action point

**Decided.** Lines inside the summary block get the same gutter as lines of the
note: the flag, the margin bar, the green tick when dealt with.

**What was wrong.** The summary's action points were real alerts everywhere it
counted - in the note's index, on the card, in Tend's promises - and looked like
ordinary prose in the one place you read them. The flag hangs off
`.doc-body > p`, direct children, because that is what a line of the document is;
an action point is a paragraph INSIDE the summary block, so it matched nothing.

**Written out for the summary rather than loosening the selector to
`.doc-body p`.** That would hand a flag to every paragraph of every transcript
too, and what somebody said in a meeting is a record, not a thing you tick off.

**Which turned out to be more than cosmetic.** The gutter's click target searched
`p, h1, h2, h3, h4, li, blockquote` anywhere in the document, so a click beside a
transcript line already set `data-alert` on it - a flag with nowhere to be drawn,
invisible in the note and present as a chip in the strip. The same phantom the
empty-line guard was written for, reached by a different door. Transcript and
recording blocks are out of the click target now, and so is the model signature.

## 2026-08-30 - A transcript is a block, not text you can edit

**Decided.** Transcript blocks are `contentEditable = 'false'`, and every deletion
that touches one goes through the confirmation the cross already had.

**What happened.** A Backspace with the caret below a transcript emptied the
block instead of removing it. Chromium will not delete a `details` element, so it
deleted the inside: the summary line survived, still saying "1 min - 8 avsnitt",
over nothing. The next save wrote that to disk, and the words were gone - the
audio with them, because a recording is deleted the moment its words are in the
note. Found on a test note about SC Alert, which is the only reason it cost
nothing.

**Non-editable was the first half.** It stops the gutting, but Chromium answers
Backspace at the edge of an atomic block by removing the whole thing - silently,
past the confirmation that exists precisely because a transcript cannot be typed
again.

**`beforeinput` is the second, and it is the part that works.** It is the only
place the browser says which range an edit is about to remove, so it catches
Backspace, Delete, cut and drag alike. Guessing from the caret's siblings caught
none of them: the editor puts an empty paragraph between a block and the text
below it, so the sibling check looked at that paragraph and let the deletion
through. Measured, not reasoned about - the first version of the guard was
verified as working and was not.

**And the listener is attached per note, not once on mount.** On the first mount
no note is open, `bodyRef` is null, and an effect with an empty dependency array
attached nothing at all. That version passed a review of the code and failed the
first run of the app, which is the argument for running it.

## 2026-08-30 - A recording block says when its audio is gone

**Decided.** On load, every recording block whose file is missing is marked
`lost` and reads "the audio is no longer on disk". Clicking it does nothing.

**Why it can happen at all.** By design: the WAV is deleted once its words are in
the note, and the startup sweep clears recordings whose note was thrown away. A
block restored from a saved note can outlive its file, and it kept saying "click
to transcribe".

**What clicking it used to produce.** whisper-cli answers a file it cannot open by
printing its whole usage text and exiting 2, so the note filled with help about
VAD padding. Guarded in `keel/whisper` now, which fixes Helm at the same time.

## 2026-08-30 - Summarise asks what it is about to do, rather than going grey

**Decided.** The button is never disabled. It opens a small panel: what to
summarise, and with which model.

**What was wrong with the disabled button.** It greyed out until the note held a
transcript, and said so only in a tooltip. A control that is grey for reasons it
will not give teaches one thing - do not press it - and the reason it was grey was
a rule nobody outside the code could infer.

**A note can always be summarised.** Which removes the disabled state honestly
rather than by hiding it: with a transcript, the meeting shape - decisions,
promises, questions not asked. Without one, an ordinary note gets an ordinary
summary, and the schema changes with it, because asking "what did you commit to"
of a page of book notes is a request to invent a promise.

**The model is chosen per meeting, not in Settings.** It is a judgement about this
conversation - whether anything here needs reading between the lines - and that is
not a preference that holds across all of them. Priced in words rather than
dollars in the panel: "reads between the lines" is what is actually being chosen.

**And it summarises every transcript, not the first.** `querySelector` returns one
element and the first version used it, so a note holding two recordings - a
meeting stopped and restarted, two calls in an afternoon - was summarised from
half its own contents with nothing to say so.


## 2026-08-30 - A meeting is recorded into a note, not into an app

**Decided.** Transcription lives in Nib, and the note is the container: Record
sits in the toolbar beside Image and Canvas, the recording belongs to the note it
was started from, and the summary lands at the top of that same note.

**Rejected: a separate app.** It would have needed its own copy of the folder and
person model and would then have had to write into Nib's index - which is exactly
the coupling that took two days to untangle between Tend and Nib. And the output
is a note either way.

**Rejected: a Record button in the window header, filing afterwards.** Aidin's
counter-proposal was better and it removed a whole step rather than moving it: if
the note exists first, whatever you type during the meeting is already in the same
document as the transcript, so there is nothing to merge. The panic path survives
as Ctrl+Shift+R, which creates an untitled note in the current folder and starts.

**The pre-flight is not ceremony.** The language is chosen at the click because
the two whisper models are language-specific - measured, not assumed: the Swedish
checkpoint transcribes English speech into Swedish words. And both meters must
move before Start, because the expensive failure is forty-five minutes of silence
from a device that was never listening, and the seconds beforehand are the only
chance to catch it.

**Both sides of the call, mixed to one channel.** The far end comes out of the
speakers, so it is taken from the machine's own output. Keeping the two streams
apart would allow speaker labels and was not done: it doubles the transcription,
and the audio is deleted once the transcript exists, so there would be nothing
left to go back to.

**The money is last, and it is a button.** Recording and transcription are local
and free - whisper runs on the GPU here, so a colleague's voice never leaves the
machine and costs nothing. The summary is the only step that leaves, and it
happens when asked rather than because you stopped talking. Everything before it
is already saved, so a failed or unaffordable summary costs a note nothing and can
be retried tomorrow.

**It goes through Claude Code's own sign-in**, via keel, so there is no second
credential to store and the spend is the one that already exists.

**The transcript arrives folded.** Measured: typing in a note holding a
45-minute transcript costs 23ms a keystroke against 0.7ms in a short one, because
Chromium relays out several hundred blocks per character. Folded content is not
laid out at all. Aidin chose one note over two, and this is what makes that choice
cost nothing.

**Action points come back as flagged lines**, the same marker the alert gutter
sets by hand - so a promise made out loud becomes a flagged line, becomes a count
on the card, becomes a promise with a clock on it in Tend. Nothing is retyped, and
that chain is the reason this belongs in Nib rather than in a transcription tool.


## 2026-08-26 - What a note starts as is data, not code

**Decided.** A template catalog on the index beside the tags, seeded with a
one-to-one and the story. A template carries a name, a title pattern where
`{date}` becomes today, a body in the same HTML the editor already stores, and a
line saying when to reach for it. `src/shared/templates.ts` holds the behaviour,
`Template` sits beside `Tag` in `types.ts`.

**The cost being removed is the setup, not the writing.** A recurring note costs
the same title format typed by hand every week and the same questions remembered
or copied from the last one. Both are small, both fall due at the moment somebody
is least willing to spend effort - just after the conversation - and together they
are why the note does not get written at all.

**The story stopped being special, and that is a simplification.** It was the only
template and it was hard-coded. A second hard-coded one would have been two
special cases and a third would have settled the shape by accident; the data
version has fewer moving parts than the version with two buttons, not more.

**What did NOT collapse into it: the note kind.** A story has its own card
styling and its own half-captured check. A template only decides what a note
starts with. So a template MAY set a kind and exactly one does, guarded by a
test - collapsing the two would have made every template a note type, which is a
far larger claim than "here is what to write".

**One substitution, `{date}`, and nothing else.** A recurring note is almost
always dated and almost never anything more elaborate. Every token added is one a
reader has to know before they can predict what the button will do.

**The title never comes out empty.** Pattern, then whatever was typed, then the
template's own name. Anything typed keeps the date and replaces the fixed half,
because a typed title is somebody saying which particular one this is. A note you
cannot find again is the one failure a capture tool cannot afford.

**A missing catalog gets the defaults; an empty one stays empty.** The
distinction is the whole upgrade path: a notebook written before templates
existed has no list, while an empty list is somebody having deleted them all.
Restoring the defaults there would bring every deleted template back on the next
launch, which reads as the app arguing with you.

**The cost, stated rather than hidden: the story lost its single click.** The
button was deliberately one click away, with a comment saying a control two
clicks away is one used in March while trying to remember October. It is now one
of two entries behind a menu. That is a real loss and the trade was made
knowingly - what it buys is that the second template did not need a second button.

**Not done yet, and deliberately not a tab.** Editing lives nowhere: the bodies
can only be changed in code. The next step is "save this note as a template"
rather than a template editor, because the real editor already exists and because
iterating on a set of questions happens IN a real note - you find out the wording
is wrong while using it, not while sitting in a settings screen.

## 2026-08-24 - Six tag ids are a contract with Tend

**Recorded, not decided here.** Tend maps a Nib tag to the kind of contact a note
represents, and it keys on the tag's **id**, never its name. Six seeded ids are
part of that agreement:

`tag-one-to-one`, `tag-second-hand`, `tag-feedback`, `tag-observation`,
`tag-sideways`, `tag-principle`.

**Renaming or recolouring any of them in Nib is free.** Changing an id, or
deleting one and re-creating it with a new id, silently breaks the mapping on the
other side - Tend would go on working and would simply stop counting those notes
as the thing they are. Nothing in Nib will complain, because nothing in Nib knows.

**Why an id and not a name.** The same reason a note link stores an id: names are
the part the author is meant to be free to change. This is the second place in
Nib where that trade shows up, and both times the answer was the same.

**A tag with no rule on the Tend side is ignored rather than guessed at.** Most of
Nib's tags mean nothing to Tend and should keep meaning nothing.

**The seam is pinned by a test on the Tend side** that builds a version 2 index in
Nib's current shape and asserts the mapping still resolves. Worth knowing it
exists: the two apps ship separately, and that is exactly where agreement stops
quietly.

## 2026-08-25 - The body is the truth about action points

**Decided.** Opening a note corrects the index's list of action points against
what the body actually holds. Metadata only, never the body, and only when the
two differ - so opening a note is not an edit and its `edited` stamp does not
move.

**The bug it fixes.** A note in this notebook listed an action point that no
marker anywhere in its text claimed: `{ text: "", done: true }` in the index,
zero `data-alert` attributes in the body. It put the note in "Needs you" with
nothing to find - a reminder that cannot be answered, which is worse than no
reminder. The marker is an attribute on a line and the index's copy is derived
from it on save, so a save whose index write never landed leaves exactly this.

**Rejected: a sweep of every note at startup.** It would have healed the whole
notebook at once and it reads every file on disk to do it, every launch, for a
problem that only matters on the note you are looking at. Opening the note is
already the moment you ask the question.

## 2026-08-25 - The flag column stops six pixels short of the text

**Decided.** A click flags a line only within 20px of the body's left edge, not
26.

**Why.** The gutter is 26px and the flag is drawn between 2 and 18, so the six
pixels immediately left of the first character were a hit target for something
invisible - and clicking just left of a line is how anyone puts the caret at its
start. Three or four action points in this notebook were set that way by someone
who never meant to, and one of them survived as the phantom above.

**A dead strip is the point.** The flag itself is unmoved and still one click; what
is gone is the part of the target that overlapped an ordinary editing gesture.

**And a flag on a line with no words now says so in the strip** - "flagged line,
no text" rather than a blank chip. It has to stay findable, because getting back
to it is how you clear it.

## 2026-08-25 - A card hands over its own id, not a new number

**Decided.** Right-clicking a card offers "Copy reference", which puts
`nib:<noteId> "Title"` on the clipboard. The id is the note's own - the name of
the file its body lives in, and what Tend keys its rows on.

**Rejected: a short human-friendly number.** It was the nicer thing to type and it
was the wrong thing to build. A second identifier for the same note is a second
thing that can disagree with the first, and this notebook has been bitten by
exactly that twice in one day: a tag mapped by name instead of id, and a folder
addressed by its path instead of its id. Both failed silently. A long ugly id that
cannot drift beats a short one that can.

**The title travels with it** so the person pasting can see they copied the right
card. It is decoration for the reader, not part of the address.

**The id is shown in the menu as well as copied**, monospaced and selectable,
because sometimes the answer is to read it out rather than to paste it.

**Built in the app, not as Electron's native context menu.** The suite's rule
about native dialogs, and a practical reason: a native menu cannot show the id,
and showing it is half the point.

**The clipboard write goes through the main process.** `navigator.clipboard` needs
a secure context and a permission the app would be granting itself, and it fails
by resolving quietly. Electron's own clipboard has neither problem.

## 2026-08-25 - A card shows when it was written, and only then when it changed

**Decided.** The meta row carries the creation date as a fixed date - "17 May",
with the year once it is not this year - and the edit only when it falls on a
different day, as a relative time: "17 May · edited today".

**They answer different questions.** When a note was written is a fact you cite:
the 1-1 was on the 24th whatever happens to the note afterwards, so it gets an
absolute date. When it last changed is only ever "how fresh is this", which is
what a relative time is for.

**Both on every card would be two ways of saying one thing** for anything written
and finished the same afternoon, which is most notes. So the edit half appears
only when it adds something.

**The exact timestamps are in the tooltip**, for the rare moment the day is not
precise enough.

## 2026-08-25 - The note list is dragged, not configured

**Decided.** The width of the note list is set by dragging the edge between it and
the editor. It is remembered per machine, in the same place as the editor's
measure, and Home or a double-click puts it back to 280.

**Why not a setting.** The reason to widen the list is a truncated title in front
of you right now, and a panel three clicks away is the wrong distance from that.
The editor's measure is a slider in Settings because it is a typographic decision
made once; a column width is a reaction to what is in the column today.

**Pointer events with capture, not mouse events on the window.** The handle is six
pixels wide and a hand is not, so the pointer leaves it in the first millisecond
of every drag. `setPointerCapture` keeps the events coming and ends the drag by
itself if the button is released outside the window.

**The width comes from where the drag started, not from a running total.** Adding
up per-event deltas drifts, because each one is rounded and clamped - and a drag
that has hit the maximum then needs the same distance back before anything moves,
which feels like the handle has stuck.

**It is a real separator for the keyboard.** Arrows nudge it 16px, Home resets it.
A control that can only be dragged cannot be used by someone who is not holding a
mouse.

**Clamped on read, not only on write.** The stored width outlives the window it
was chosen in: 560 on a wide monitor leaves nothing for the editor on a laptop, so
the value is checked against the bounds every time it is read.

## 2026-08-24 - Backlinks are stored, not searched for

**Decided.** Every note's meta carries `links`, the ids it links to, written from
the document on every save. A note's backlinks are then a walk over the index,
which is in memory already.

**Why not read the notebook when the question is asked.** The question actually
asked is the reverse of what the text holds: a note's body says what it points
at, and "what points at me" can only be answered by reading every other note.
That is a read of the whole notebook every time a note is opened - fine today,
and quietly worse every month the notebook grows.

**The index version went from 1 to 2**, because the links cannot be derived from
an old index - they are in the bodies. Loading a version 1 notebook reads every
note once, fills the field in and saves. Leaving existing notes empty until they
happened to be edited would have looked exactly like the feature not working.

**The migration runs after the file watcher is set up**, so the renderer hears
about the rewritten index through the same path as any other external change and
reloads itself. No "migration finished" message to wire up.

**A note is never listed as mentioning itself.** A link to the note you are
reading tells you nothing.

## 2026-08-24 - Where a card says what it needs, and where it says what it is

**Decided.** The count of open action points inside a note goes beside the card's
title. Not in the meta row with the tags, and not on the left edge.

**The split it keeps.** The card's top row is what the note needs from you - the
flag, the action-point count - and the meta row is what the note IS: where it
lives, when it changed, what it is tagged with. Both rows stay scannable as long
as neither borrows the other's job.

**Why not the left edge.** A flagged NOTE already owns that edge. Two different
things in the same place in the same colour would mean neither could be trusted.

**Why a count and not a mark.** A note holding one loose end and a note holding
five look identical otherwise, and the difference is the whole reason to look.

## 2026-08-24 - Mouse back and forward are ordinary mouse events

**Decided.** Note navigation has a history, walked with the mouse's side buttons
or Alt+Left / Alt+Right. The buttons are read in the renderer, from `mouseup`
with `button` 3 or 4 - the way Jot and Helm have both done it for months.

**Superseded, same day: the first version routed them through the main process.**
The reasoning was that Windows turns those buttons into an `app-command` on the
window, which only the main process can hear. That is true in a browser, where
the buttons already mean "go back". In an Electron window with nothing to
navigate, Chromium hands them to the page as buttons 3 and 4 and no app-command
is emitted - so the wiring was correct, listening in the right place for an event
that never came, and the buttons did nothing at all.

**The lesson is not about Electron.** Two sibling apps in this suite already had
this working, and the answer was twenty lines away in Jot's `App.tsx`. The suite
is the reference; reaching for it first would have cost a minute and saved a
release. That is what CLAUDE.md means by "look at how Jot solved it before
inventing something new", and this is the second time it has been the shortest
path to a right answer.

**One mechanism, not two with a guard.** The main-process forwarding is removed
rather than kept as a fallback: if both ever fired, every gesture would step
twice, and a dedupe window measured in milliseconds is a worse thing to own than
a single event source that two other apps have proved.

**The trail is recorded from an effect on the open note**, not at each place that
opens one. There are five such places already - a card, a link in the text, the
action-point strip, a search result, a fresh note - and a list of call sites to
keep in step is a list that will fall out of step.

**Walking the trail is self-cancelling.** A step back opens a note, the effect
offers it to be recorded, and `visit` drops it because the cursor already points
at it. Without that, every step back would append a new entry and there would
always be somewhere further back to go.

## 2026-08-24 - A note can link to another note

**Decided.** `/link` opens a search over the notebook and inserts a link to the
note chosen. Clicking it opens that note and takes the list and the sidebar with
it. The link stores `data-note="<id>"` and nothing else.

**Why an id and not a title.** Titles change. A link that carried the title would
be wrong the moment a note was renamed, and there would be no way to tell a stale
link from a link to a different note. The label is refreshed from the index on
every load, so renaming a note updates every sentence that mentions it.

**Why not an `href`.** There is no URL for a note. A fake one would have to be
intercepted before the browser tried to navigate, and any that escaped would open
a browser window pointed at nothing.

**A link to a deleted note is marked, not removed.** It keeps the title it had and
is struck through. "This pointed at the 1-1 from March, which is gone" is worth
more than a blank, and quietly editing a word out of someone's sentence is not a
thing an editor should do.

**The picker takes focus, unlike the slash menu and the calendar.** It needs a
field of its own, because what is typed into it is a search over the notebook
rather than text going into the note. The caret survives because the editor
already keeps the last range inside the body and restores it before inserting -
the same mechanism the toolbar buttons use.

**Inserted with DOM calls, not `insertHTML`.** `insertHTML` will not be told where
whitespace goes: given a space, a link and a zero-width space, it wrapped both
spaces in styled spans and moved the leading one to the far side of the link, so
`Se ocksa /link` came out with the words run together.

## 2026-08-24 - A paste is stripped down to Nib's own blocks

**Decided.** `class` is no longer an allowed attribute, and `div` and empty `span`
wrappers are taken apart on load. The one class Nib needs - the drawing block's -
is put back from its `data-canvas` when the note loads.

**What made it necessary.** The 1-1 template in this notebook was pasted out of a
web app and arrived as a list buried three `div`s deep, with `mat-mdc-menu-trigger`
and `ng-star-inserted` on the wrappers and a `span` around every line. None of it
styles anything here. It is not merely weight: a `div` is not a block this editor
recognises, so a list inside one was out of reach of the markdown shortcuts, Tab
and the alert marker - and a `span` splitting a line into pieces is enough to stop
an inline shortcut from finding its own pair.

**Rejected: cleaning only on paste.** Then the notes already carrying the mess
would stay broken, and the one that mattered was the template every future 1-1
gets copied from.

**Rejected: keeping `class` and filtering by name.** A list of another app's class
prefixes is a list that grows every time something is pasted from somewhere new.
Nothing in a note needs a class, so the attribute goes.

## 2026-08-24 - A card shows state at rest, and affordances on hover

**Decided.** The pin is hidden until the card is hovered, like the flag, the
archive arrow and the delete cross. A note that IS pinned still shows its amber
dot at all times.

**Why it was the odd one out.** It sat at 0.35 opacity - dim but present - which
the design spec asked for, and which was right when the pin was the only thing in
a card's top row. Three affordances have joined it since, all appearing on hover,
so the pin became the one mark on a resting card and read as a state rather than
as a button.

**The line it draws.** A state is always visible: pinned, flagged, dealt with. An
affordance appears when the pointer is on the card. The pin is both, and it splits
along exactly that line - invisible when there is nothing to say, amber when
there is.

**The spec is updated rather than overruled quietly.** Its original wording
described a card with one affordance; leaving it as written would have made the
implementation look like a mistake to the next reader.

## 2026-08-24 - Enter in a list is ours, not the browser's

**Decided.** Enter on an empty bullet is handled in Nib: a sub-bullet outdents
one level, a top-level bullet becomes a paragraph after the list, and items below
the one being left travel with it. `document.execCommand('outdent')` is no longer
in that path.

**What went wrong.** Two Enters in a sub-bullet did not walk out of it. Chromium
moved the whole sub-list out to sit BESIDE the item it belonged to -
`<li>Two</li><ul>...</ul>` - which is invalid, since a `ul` cannot be a child of
a `ul`, and put the caret on a new top-level bullet several lines up. The next
line typed joined the list again. Reported as "Enter at a bullet sometimes jumps
to another line", and the jump was the list being rebuilt underneath the caret.
Worse, the invalid shape is exactly what `normaliseLists` repairs on load - so
the lines moved again the next time the note was opened, which is what made it
feel intermittent.

**Rejected: let the browser do it and repair afterwards.** That is the pattern
used everywhere else here, and it is why the editor is small. It fails for this
one: the repair has to run while the caret is inside the nodes being moved, and
the shape Chromium produced does not carry enough information to know which item
the author was on. Repairing on load is fine; repairing under the caret is not.

**The cost is the undo stack.** Moving nodes by hand keeps this one step off the
browser's own undo, so Ctrl+Z does not put the bullet back. Accepted, because the
alternative was a command that wrote a document needing repair on its next read.
Everything else - the markdown shortcuts, every toolbar button - still goes
through `execCommand` precisely to stay undoable.

**`li > li` is now healed on load too**, so notes already carrying the shape come
back right rather than staying broken.

## 2026-08-24 - One flag column, outside the bullets

**Decided.** A list item's flag is pushed back out of the list's indent, one step
per level of nesting, so every line's flag sits in the same column in the
document's margin. And a flagged line in the main window gets the margin bar
only - the border-and-padding version is now for sticky windows alone.

**What it looked like.** The flag is positioned relative to its line, and a
bullet's line starts one indent further in - so the flag was drawn exactly where
the bullet is, and hovering the document put a grey smudge on every bullet in the
note. A flagged bullet was worse: two orange bars with the bullet trapped between
them, and flagging a line shunted its text sideways.

**Rejected: hiding the flag on list items.** Simpler, and it would have taken the
feature away from the lines most likely to be action points - a bullet is what a
follow-up gets written as.

**Enumerated per level rather than computed**, because CSS cannot count
ancestors. Three levels, the same limit the bullet shapes already have.

**And a flagged flag no longer fades on hover.** The reveal-on-hover rule was one
step more specific than the flagged rule, so moving the pointer into the document
dimmed every flag that meant something to a quarter.

## 2026-08-24 - `/date` opens a calendar; `/today` does not need one

**Decided.** `/today` and `/tomorrow` insert a date directly. `/date` opens a
month at the caret, driven by the arrow keys, Enter to take it.

**Why both.** Today's date is one keystroke and the app already knows it; a
calendar for it would be a click in the way. A date a fortnight out is the case
worth a calendar - a follow-up, a deadline - and working that out by counting is
what the calendar exists to stop.

**It takes no focus.** The highlighted day lives in the editor beside the caret it
is going to write to, and the arrow keys reach it through the same handler as the
slash menu. A picker that took focus would have lost the caret, and there would
be nowhere to put the date. Same reason its buttons swallow mousedown.

**Dates are written `YYYY-MM-DD`.** Sortable, unambiguous, and the same string
whichever command produced it.

## 2026-08-24 - The slash menu counts a non-breaking space as a space

**Decided.** The trigger accepts any whitespace before the `/`, including
` `.

**Why it had to.** A contenteditable stores the space at the end of a line as
`&nbsp;`, because an ordinary one would collapse. So `endsWith(' ')` was false in
exactly the situation the menu is for - typing `Deadline: /` - and the menu opened
at the start of a line and nowhere else. It read as the menu being unreliable
rather than as a rule, which is the worst way for a rule to be wrong.

## 2026-08-24 - Search reaches the archive only when it would have missed something

**Decided.** A search never shows an archived note by default. When the archive
holds matches the search is not showing, a line appears above the cards saying so
and how many, and one click brings them in. Clearing the search clears the choice.

**The problem archiving created.** "I know I wrote this down somewhere" is half
the reason to archive rather than delete, and hiding archived notes from search
is precisely what makes that fail. Archiving something and then being unable to
find it is worse than not having archived it.

**Rejected: a permanent "include archived" checkbox beside the search field.** It
would be a control that does nothing almost every time it is looked at, and it
would keep the archive on the reader's mind constantly - which is the opposite of
filing something away. Worse, it invites being left switched on, and then the
archive is quietly back in every search.

**So the control is offered rather than parked.** It exists only when it would
change the answer: no search, no line; a search the archive cannot help with, no
line. What is left is a footnote that reads "1 match in the archive - Show", in
the one place the answer was missing. When there is nothing to say, the feature
is invisible, which is what a default of "don't pollute the search" means.

**The flag widens a search, not a mode.** `selectedNotes` ignores
`includeArchived` when the needle is empty: honoured with nothing typed, it would
merge the archive into every list and there would be no archive left. A test
asserts that, because it is the one line that would quietly undo the whole
feature.

**It is not remembered between launches, and resets when the search is cleared.**
A decision made about one search should not silently apply to the next one a week
later. Filing something away has to keep meaning it stays away.

**An archived card in a mixed list carries an `archived` tag**, since that list is
now the only place the two can appear side by side. The Archive list itself still
carries no tags: every card in it is archived.

## 2026-08-24 - Archive is a note-level flag, and delete stays final

**Decided.** `archived` on `NoteMeta`, an Archive smart row, and an archive/restore
action on every card. Categories and sub-categories still only delete.

**Why archiving at all.** Every delete in Nib was final - no trash, no undo - and
notes are the kind of thing whose loss is discovered months later, when you go
looking for something you half remember. That is exactly the case a confirmation
does not cover: the click was deliberate, the regret was not.

**Notes only, deliberately.** Archiving a category immediately raises "and the
notes inside it?", which is the question the two delete paths already answer two
different ways - a category takes its notes, a sub-category does not. A third
answer on top of those would make the confirmation dialog harder to write than
the one just fixed, and the dialog is the part that has to stay legible.

**Not a trash, and not a replacement for delete.** Two different needs get
confused here. Getting a finished project out of the sidebar is what archive is
for; surviving a mis-click is what a trash is for, and a trash was not built -
the data is plain files in a synced folder, so file history already covers the
catastrophic case. An archive that doubled as a safety net would also make the
delete confirmation feel less final, which makes the mis-click *more* likely.

**The filter lives in `allNotes`**, the one function the lists, the counts and
the alert strip all pass through - not at each call site. The way this feature
fails quietly is an archived note that still counts towards "Needs you", or still
shows in the strip, or inflates a sidebar number the list then contradicts. Tests
assert each of those, because none of them is visible until weeks later.

**Archiving lets go of the pin.** A sticky window is a note kept in front of you,
which is the opposite of what archiving says. Restoring does not bring the pin
back: it was given up, not stashed. The start-up sticky restore also refuses an
archived note outright, because a synced index can carry a pin from a machine
that had not archived it yet.

**A category delete still takes the archived notes, and now says so** - "and the
5 notes inside it, 2 of them archived". Archiving promises "not gone", and the
sidebar has been showing the smaller number all along, so the count in the dialog
would otherwise be the first and last warning.

**Verified in the running app**: a pinned, flagged note carrying a block alert
left every list and every count, the strip went with it, the Archive row appeared,
the round trip reached `index.json`, and an index planted with `archived` and
`pinned` both true opened no sticky window.

## 2026-08-24 - The delete confirmation names the sub-categories too

**Decided.** The category delete dialog says what is in the category - the
sub-categories as well as the notes - and an empty category is not described as
taking "0 notes" with it.

The dialog's one job is to say what is about to be lost, and it was leaving out a
whole level of it: `"Work" and 7 notes inside it will be deleted for good.` A
category holds sub-categories, and deleting it takes them, because they live
inside the category object the index filters out. Somebody reading that sentence
with three sub-categories on screen has to already know the answer to trust it.

The note count was never wrong - `Category.notes` is flat and already includes the
notes sitting in sub-categories - which is exactly why the omission was easy to
miss. It reads correct and is incomplete.

**The behaviour is unchanged, and worth writing down while it is in view:**
deleting a category removes the sub-categories and deletes every note file,
including the ones inside subs; deleting a sub-category keeps its notes and moves
them up to the category (`subId` becomes null); images and drawings are not
deleted with either, because they are content-addressed and shared, so
`note:delete` schedules the orphan sweep instead.

**Verified against the running app**, four fixture categories through
`scripts/e2e.mjs`: subs and loose notes, one of each for the singular wording,
no subs, and empty - then a real delete, checking the sub-categories left the
sidebar and the note files left the disk.

## 2026-08-24 - The e2e harness refuses a port it does not own

**Decided.** `scripts/e2e.mjs` fails if something already answers on the
debugging port, and `NIB_E2E_PORT` overrides it.

Every sibling app's harness was copied from this one and every copy picked 9333.
Two runs at once collide, and the collision is silent: Chromium logs `Cannot
start http server for devtools` and carries on, `findPage` then finds the *other*
app's window on the port, and the steps drive it. This was found by a Nib run
attaching to a Helm run - with a steps file whose next click was a delete button.

Failing to start is the whole fix. Guessing a free port would hide the collision
again, one layer down.

## 2026-08-24 - Story bank: a note kind, not a folder

**Decided.** `NoteKind` on `NoteMeta`, currently `'' | 'story'`, plus a Story
button beside the note field and a template of four questions.

**A marker on the note rather than a category.** A story about an incident
belongs filed with the incident. Sorting stories into a "Story bank" folder
fights the filing you already have, and it is the same objection as binding Nib
folders to people by naming convention rather than by an explicit binding.

`kind` copies the shape of `flag` on purpose: a small enum on the note that
drives a view and a marker, not a new entity. The idea note called for "a
template and a tag" - Nib has no tags, so the tag is this.

**The headings are questions, and the wording is load-bearing.** "Result"
invites a summary; "What changed, and how you know" invites a number. `Action`
is split from `Task` because collapsing them is what produces "we shipped it" -
a sentence that says nothing about you - and the hint says so outright. A rewrite
that softens those headings brings the problem back, so a test asserts the
action prompt still asks what *you* did.

**Capture, not composition.** Nobody writes career stories in advance; everybody
tries to remember them afterwards, when the numbers are gone and "what I did"
has blurred into "what the team did". So the button sits next to the note field
rather than behind a menu: a button two clicks away is a button used in March,
trying to remember October.

**`unanswered()` tells a half-captured story from a finished one**, reading each
section only as far as the next heading. Reading to the end of the document would
let one answered section mark every later one as answered, which is the failure
that makes such a check worthless.

**Nib has tests now.** Eight, against `src/shared/story.ts`, which Node type-strips
on import so they run against the source rather than a build. It was the only app
in the suite with none.

**A latent CSS bug came out with it:** `--accent-soft` was referenced by an
existing rule and never defined, so that background painted nothing. Defined now.

## 2026-08-24 - NIB_DATA_DIR is a relocation, not an isolation

Worth its own entry because the habit from every sibling app is wrong here.

Pointing `NIB_DATA_DIR` at an empty scratch folder does not isolate a test run
from real notes. `migrateLegacyData()` copies the entire notebook into it, which
is exactly right for its job - moving your data to a synced folder - and exactly
wrong as a test habit.

It surfaced the only way it could: a dev run against a fresh scratch directory
came up showing a real note about a named colleague resigning. It copies rather
than moving, so nothing was lost, and a copy of a private notebook sitting in
`%TEMP%` is still a copy. Deleted, and written into CLAUDE.md as a rule.

The general shape, which has now cost time twice in one day: a default that
reaches for real data is not made safe by the caller being careful. Tend read the
real Jot board until its harness was given a fixture; this copies the real
notebook until the scratch directory already has an index.

## 2026-08-23 - The header mark was missing its slit, and the ladder was missing two rungs

Two defects in the mark, both found while giving Loom the same treatment.

**The slit did not render.** `NibMark`'s slit is `M50 52 V86`, a vertical line,
so its bounding box has zero width - and an `objectBoundingBox` gradient (the
SVG default) on a shape with a zero-width or zero-height box renders *nothing at
all*. So the window showed a nib with a vent hole and no slit, while the taskbar
icon showed both, because the icon script paints with distance fields rather than
an SVG gradient. Two drawings where the whole point of the previous entry was
one. Fixed with `gradientUnits="userSpaceOnUse"`, which also makes a single ramp
span the mark instead of restarting inside every path.

It is worth naming why this survived review: the mark still looked like a nib.
Nothing was obviously broken, and the only way to catch it was to render the
component and compare against the icon, which is now the habit.

**20 and 24 were missing from the .ico.** Windows asks for those at 125% and
150% display scaling; without them it resamples a neighbouring frame and the
mark goes soft at exactly the scales most displays actually run at. The ladder is
now 16/20/24/32/48/64/128/256. Jot and Loom carry the same set.

## 2026-08-23 - One mark, at every size and in the window too

The icon is one drawing. An earlier version had two - the full nib for 48px and
up, a simpler tip-and-drop for 16 and 32 - on the reasoning that detail turns to
mud at small sizes. It does, but the cure was worse: Windows showed one logo in
the taskbar and a different one in search, and the honest reaction to that is
"which one did we pick?".

So the silhouette, the slit and the colour are the same at every size, and what
changes is weight and detail: below 32px the stroke thickens and the vent hole
goes, because a one-pixel ring is a smudge. Recognisably the same mark, drawn for
the space it has.

The mark is also in the window now, beside the wordmark - drawn as inline SVG
rather than the packaged PNG, because it sits at 20px next to 20px text and a
downscaled 512px bitmap is soft exactly where the eye is most critical. The same
mark went into Jot's header in the same change, so the two apps introduce
themselves the same way.

A note on how the marks were checked, since one of them could not be: Jot takes a
single-instance lock, so a second copy exits rather than opening a window, and
driving the author's own running copy is not on. Its mark was rendered in a
header that *can* be driven - Nib's - purely to be looked at. The test harness
gained a screenshot helper for it, which is the missing half of not using the
pointer: a check about how something looks still needs an image, and one taken
from inside the renderer cannot catch another window by accident.


## 2026-08-23 - Alerts stay in Nib, and any bridge to Jot is a manual button, later

Nib keeps its own action points. The overlap with Jot's todos is real and known -
a flagged line collected in a "Needs you" strip is a to-do list living inside a
notes app - and it is accepted rather than resolved.

The reason to keep it: an action point comes out of the note it was written in, and
it is useful where it was written. Reading back a meeting note and flagging the
line you need to act on is one gesture in one place; the same thing routed to
another app is two apps and a context switch, for a note you may deal with in the
next five minutes anyway.

Considered and rejected for now:

- **An automatic bridge**, where flagging a line creates a Jot todo. Rejected today on two counts: it would have Nib writing into another application's store as a side effect of typing, and it would promote every flag to a tracked commitment whether it deserved one or not. Most flags are read-and-clear within the hour.
- **Dropping alerts and letting Jot own everything that needs doing.** Cleaner on paper, and it is the answer if the overlap ever becomes annoying in practice. It is not what the author wants while using the two side by side.

What is left open, deliberately: a **manual** `Add to Jot` on a flagged line, for
the ones that turn out to be real commitments. A button, pressed on purpose, for
the few - not a rule that fires for all of them. Not built, and not scheduled.

The thing that would change this decision is usage, not argument: if the flags in
Nib start being things that live for days, they belong in Jot and the strip is in
the way.


## 2026-08-23 - The alert mark is a flag, and a card carries the same three states

The mark beside a line is a flag, not a checkbox, and a note's own flag has the
same three states a line's does: unflagged, needs you, dealt with.

Two things were wrong with the checkbox:

- **It said the wrong thing.** A column of empty boxes down a note reads as a checklist of things not done yet. Most lines are not tasks, and the mark means "this needs attention" - so it is a flag, in the alert colour, grey once it has been dealt with.
- **Ticking a card off made it disappear.** The review list filtered to notes that still needed you, so the card you had just ticked vanished from under the pointer, which reads as deletion rather than completion. The list now shows every note carrying a flag at all, outstanding ones first; the strip and the count are what a dealt-with note leaves.

`done` is deliberately not the same as unflagged, at both levels. A note that
needed doing and has been dealt with keeps a quiet grey edge and a grey flag - the
history is the useful part, and clearing it altogether is one more click.

## 2026-08-23 - Verify by driving the renderer, never the mouse

Checks against the running app go through the Chrome DevTools Protocol -
`scripts/e2e.mjs` starts its own instance with a debugging port, dispatches input
into the page and reads the DOM back.

The alternative was what came before it, and it was bad in three separate ways: it
moved the pointer of whoever was using the machine, it clicked into their other
windows whenever the app was not in front (twice into their own apps, once
navigating a browser tab they were reading), and every coordinate was a guess
from a screenshot that went stale as soon as a toolbar wrapped to two rows.

Synthetic input into the page has none of those problems and is more precise: a
selector cannot drift, and the DOM can be asserted on directly rather than
inferred from pixels.

The same session produced the other half of the rule: **never kill a process by
name.** `Stop-Process -Name Nib` was closing the author's own installed copy on
every test run, because the packaged app's process is also called `Nib`. Kill the
PID you started, nothing else.


## 2026-08-23 - Releases publish themselves, with a token nobody stores

Nib now ships the way Jot does: `npm run release` cleans, builds, packages and
uploads to GitHub Releases, and the installed app updates itself from there.

Three choices inside that:

- **The token comes from `gh auth token` at release time.** The gh CLI is already logged in with `repo` scope, so nothing new had to be created and no long-lived `GH_TOKEN` sits in a shell profile or a file. electron-builder does not read gh's keyring itself, which is why a script feeds it.
- **The upload is electron-builder's publisher, not `gh release create`.** `latest.yml` names the installer in a dashed form; a local package produces spaces and a hand-made upload produces dots, and electron-updater then 404s on the asset in a release that looks published. Jot's DECISIONS entry of 2026-07-04 is the record of finding that out.
- **The release script cleans `out/` and `dist/` first**, because electron-builder packages whatever is already there. Jot shipped a release from the previous day's build that way.

The check runs once at startup and installs on quit, and it is skipped in
development, where there is no packaged app to replace. Until the first release
exists the check fails with `ERR_XML_MISSED_ELEMENT` - GitHub's feed has no
entries to read - which is logged and otherwise ignored.

What this changes about the version number: it stops being a label and becomes
the delivery mechanism. An unbumped version reaches nobody, and a bad release is
corrected by bumping to the next one, never by republishing the same.


## 2026-08-23 - A toolbar button must not take the focus

Every button in the editor's toolbar swallows its own `mousedown`, so pressing
one never moves focus out of the document.

Without it the formatting buttons did nothing at all - not intermittently,
always. Pressing a button focused it, the selection in the contenteditable
collapsed, and `execCommand` then had nothing to act on. The same cause made the
Alert button need several tries: it looks for the block the caret is in, and by
the time it ran there was no caret.

There is a second line of defence for the cases where focus legitimately left the
body first - the title field, another pane: the last selection seen inside the
body is remembered and restored before a command runs. The mousedown fix is what
makes the ordinary case work; this is what makes the awkward one work.

The lesson generalises past this app: a contenteditable's selection is global
state that any focus change can wipe, so every control acting on it has to either
preserve focus or restore the range.

## 2026-08-23 - An action point has three states, in a marker beside the line

A line is not flagged, flagged, or done - and one marker in the document's left
column carries all three, cycling in that order as it is clicked.

Ticking one off used to remove the flag, which threw away the interesting part: a
line that needed doing and has been dealt with should still read as one. So `done`
keeps the mark - the box, now ticked, the bar gone grey, the text dimmed - while
leaving the strip and the count. One more click clears it, for the line that
should never have been flagged at all.

Where the control lives matters as much as what it does. It began as a button at
the right-hand end of the toolbar, which is a long way from the sentence it is
about; now every line has a marker in its own margin, faint while the pointer is
in the document and solid once the line is flagged.

Three details that had to be got right:

- **The column is permanent**, not conjured on hover. A marker that appeared inside the line would push every paragraph sideways as the pointer crossed it.
- **The markers appear on hovering the document, not the line.** The marker sits beside the line, so reaching for it leaves the line - and a marker that fades as you reach for it cannot be clicked.
- **It is drawn by CSS, not as an element.** A real checkbox in the document would be content: selectable, deletable halfway through, and visible in the note's preview and word count.

The same box appears beside each line in the "Needs you" list, doing the same job
from the outside, and `Ctrl+Shift+A` is the keyboard route - which, with the caret
in no particular line, flags the whole note.

## 2026-08-23 - A note can be the action point, not just a line in it

Alerts exist at both levels: a block inside a note, and the whole note.

Some notes are the action. A card that says "call the contractor" has no line
worth singling out, and flagging its only paragraph to make it show up in the strip
is a workaround, not a design. So a note carries `flagged` as well, toggled by the
flag that appears on its card on hover - or by `Ctrl+Shift+A` with the caret in no
particular line, so the editor is not a dead end for it.

A flagged note shows an orange edge on its card, appears in the strip as its own
chip with no line to quote, and counts as one thing that needs you.

## 2026-08-23 - Destructive actions ask first, in the app's own dialog

Deleting a note, a category or a sub-category now opens a confirmation. All three
used to happen on a single stray click, next to controls you click all the time -
the pin, the scope chip, the disclosure caret.

The dialog is the app's own, never `window.confirm`. The native one is a
light-mode Windows box in the middle of a dark frameless app, and it blocks the
renderer thread while it is up. Cancel takes focus, so an absent-minded Enter
cancels rather than deletes, and the message says what goes with it - a category
takes its notes, a sub-category leaves them behind and moves them up.

## 2026-08-23 - Closing a sticky window unpins its note

A sticky window is what a pin means, so closing the window clears the pin and the
card stops being marked sticky. It was possible to end up with a card claiming to
be sticky and no window anywhere.

The signal comes from the window's own `closed` event rather than from its × - Alt+F4,
the taskbar and every other way of closing a window has to count too. The one
exception is quitting: shutting the app down closes every sticky window, and
unpinning them all would mean coming back to none.


## 2026-08-23 - Orphaned images are swept, not deleted with the note

Deleting a note - or a section of one - does not delete "its" images, because
assets are content-addressed and shared: the same image pasted into two notes is
one file on disk. What can be said for certain is which files no note refers to
any more, and a sweep removes those.

It runs a few seconds after writing stops (a sweep per keystroke would be absurd)
and once at startup, which catches anything orphaned by a crash or by a note
deleted on another machine and synced down while this one was closed.

The grace period is the part that matters. An image is written the moment it is
pasted, and the note referring to it is saved 600ms later; a sweep in between
would see an unreferenced file and delete the paste. Nothing younger than ten
minutes is touched, so that window is never a race. Drawings are swept the same
way, keyed by the `data-canvas` id still present in some note.

Considered and rejected: reference counting, incremented on paste and decremented
on delete. It is exact until the first crash, external edit or sync, and then it
is silently wrong for good. Recomputing from the notes on disk cannot drift.

## 2026-08-23 - An action point is ticked off, not checked off

There is no checkbox in the document. The flag is an attribute on the block, and
it is cleared in one of three places: the `Alert` button in the editor toggles the
block the caret is in, and a tick appears on the alert strip's chip and beside
each line in the "Needs you" list.

The reason is that the flag is not part of the note's text. A checkbox in the
document would be content - it would show up in the note's preview, be selectable,
be deletable halfway - and would then need reconciling with the index. Clearing it
from the strip, on the other hand, means the note you are reminded about does not
have to be opened at all, which is the whole point of the strip.

Clearing from outside the editor edits the note file directly and re-derives the
alert list from it. The index is a shadow of the body; changing only the shadow
would put the two out of step and the flag would come back on the note's next save.


## 2026-08-21 - A drawing is stored twice: its strokes and a cropped PNG

This closes the question the canvas was waiting on. A drawing is kept as **both**:

- `drawings/<drawingId>.json` - the strokes, so the drawing stays editable and reopens exactly as it was left. Not pretty-printed: it is thousands of coordinates, and indenting them triples the file for nobody's benefit.
- a PNG in the assets folder - so a note can show the drawing without a canvas, and so the note renders anywhere the images do.

The note body holds neither. It holds a block - `<div class="canvas-block"
data-canvas="<drawingId>">` - with the rendered image inside it. The id ties the
block to its stroke file; the image is what makes the block worth looking at.

Three things came out of building it:

- **The PNG is cropped to the ink**, not to the surface. Exporting the whole canvas gave a mostly empty image, which then had to be scaled down into a 170px block - so the drawing itself came out tiny. Cropping to the ink's bounding box, padded by the widest nib, means the thumbnail shows the drawing and the asset is smaller.
- **The block is inserted with DOM calls, not `execCommand('insertHTML')`.** A div is not valid inside a paragraph, so when the caret sat in one the browser unwrapped the block and left its contents behind as text - which then turned up in the note's preview. It is placed as a sibling of that paragraph instead.
- **The block's header is drawn in CSS**, not markup, for the same reason: "Drawing · click to open" is chrome, and chrome in the DOM leaks into previews, word counts and search.

Closing a canvas with nothing drawn removes the block and its file. Opening a
canvas, changing your mind and closing it should leave the note as it was, not
leave a 170px hole in it.

## 2026-08-21 - A translucent stroke is one path, not a run of segments

The pen paints each segment separately, because each segment's width comes from
the pressure at that point - which is the whole reason a stylus stroke tapers.
The highlighter cannot: overlapping round caps compound their alpha, and a sweep
came out as a string of beads rather than a band.

So any tool with alpha below 1 is painted as a single path at the stroke's mean
pressure, and a live translucent stroke repaints whole on each move rather than
appending a segment. The cost is that a highlighter does not taper with pressure,
which is fair - a real one does not either.


## 2026-08-21 - Alerts are block-level flags, shown in a strip and a review row

An action point is a flag on a **block** inside a note - `data-alert="1"` plus a
`data-alert-id` on the paragraph, heading, bullet or quote itself. A note counts as
needing you when it holds at least one. Both levels exist, and the block is the
truth.

The flag lives on the block rather than in a list of positions because text moves:
a stored offset would be stale the moment a paragraph was inserted above it. The
id is minted when the flag is set, which is what lets a click jump back to that
exact line.

The index carries a shadow of each note's alerts (id plus the block's text, capped
at 24 per note and 160 characters each), so both views can be built without
opening a single note file - the same reason the index carries a preview.

Two surfaces, doing different jobs:

- **A horizontal strip under the header**, holding up to six chips. Action points cut across categories, so they belong to no single list, and a row that is simply *there* nags in a way a list you have to open cannot. It renders nothing when there is nothing to show, so it costs no space until it means something.
- **A "Needs you" row in the sidebar**, appearing only when the count is above zero, whose list shows each note's flagged lines instead of its opening lines. This is the review view; the strip's "+N more" chip hands over to it.

Considered and rejected: **a separate always-on-top window** for the action points,
like the sticky windows. Stickies already do the floating-list job, and two
competing floating lists on one desktop is one too many - the pinned note you
chose to float would end up next to a window listing things you did not choose.

Also considered: flagging **only whole notes**, which is simpler and reuses the
note list as it stands. Rejected because a long meeting note with one action point
in it is a coarse hit - the requirement was written as marking a line, not a
document.


## 2026-08-21 - View preferences are per machine, not part of the notes

The accent colour, the serif body switch and the measure live in the renderer's
localStorage, not in the data directory beside the notes.

They are display choices, not note data: how wide a column should be on this
screen, which accent this monitor suits. Putting them in the synced folder would
mean the laptop's window width fighting the desktop's on every start, for no gain.

Every window of the app shares one origin, so a sticky window reads the values the
main window wrote - which is how a sticky picks up the accent without any wiring
between the two.

The accent is applied by overwriting the `--accent` token on the root element.
Everything already built against that token - focus rings, the drop marker, the
image tag, the pressure meter to come - follows without knowing a setting exists.


## 2026-08-21 - An image's size is stored in a data attribute, not a style or a width

The width of an image in a note is stored as `data-w` and applied as an inline
style every time a note is loaded.

Two more obvious approaches were tried and both lost the size silently:

- **An inline `style`.** `style` is not on the sanitiser's allowed-attribute list, on purpose - letting arbitrary CSS in from a paste is exactly what a sanitiser is for. The resize looked right and was gone after a reload.
- **A plain `width` attribute.** Allowed on paper, and still not present in the saved HTML. Data attributes, on the other hand, survive this configuration.

So the size is kept as data and turned back into a width in one place,
`applyImageWidths`, which every load path calls. Found by resizing a real pasted
image, saving, and reading the note file back: the DOM said 375px and the file
said nothing.

## 2026-08-21 - Drag and drop is the native API, not Jot's @dnd-kit

Jot reorders its lists with @dnd-kit. Nib uses the browser's own HTML5 drag and
drop instead.

What Nib has to drag decides it: a note card is dropped on three different kinds
of target across two panes - between cards, on a category row, on a sub-category
row - and the editor already handles native file drops for pasted images. One API
for all of it beats a sortable-list library plus the native path side by side.

Two things the native API forces and are worth knowing:

- `dataTransfer` cannot be read during `dragover` (the spec calls it protected mode), so the dragged item is also kept in a module-level variable. A target has only `types` to go on otherwise.
- Reordering is expressed as "place this before that", not "move to index N". The index form has to be corrected for the fact that pulling the item out shifts everything after it, and that correction is exactly the off-by-one everyone writes twice.

Reordering is offered only inside a category, where the order is actually stored.
The smart lists have their own sorts - Recent by edit time, Sticky by pin - so a
card dropped there would snap straight back, and no marker is shown.

## 2026-08-21 - A window picks up edits made to the same note elsewhere

A note open in both the main window and its sticky window is one file, and either
window reloads its body when the other one saves - but only while it is clean and
unfocused.

Both halves of that condition matter. Replacing the text under a caret that is
mid-sentence is worse than showing the change a moment late, and a body with
unsaved edits must never lose them to a reload. The result is that the two views
converge as soon as you look away from one of them, instead of drifting apart and
then overwriting each other.

This is also what makes another machine's sync visible without a restart: the
index watch fires, the note's `edited` stamp moves, and any window showing it that
is not being typed into reloads.


## 2026-08-21 - Pasted images live in a content-addressed assets folder

Images pasted into a note are written to `assets/<sha256>.<ext>` in the data
directory and referenced from the note body through a custom `nib-asset://`
scheme, rather than embedded in the note file as a base64 data URL.

This closes the question left open by the file-per-note decision below.

- A note file stays small and readable. A screenshot embedded as base64 is a megabyte of unreadable text in the middle of the document, and it is rewritten on every keystroke's save.
- The filename is the content hash, so the same image pasted into two notes - or re-pasted after an undo - is stored once.
- The scheme is registered as privileged and resolved in the main process, which also refuses any path that climbs out of the assets folder. The renderer never gets filesystem access to make this work.

The cost is that an image is no longer *inside* the note it belongs to: deleting a
note cannot delete its images, because another note may reference the same bytes.
A sweep for unreferenced assets is the answer and is not built yet. That is
recorded in PLAN.md as an open question rather than solved speculatively.

Considered and rejected: base64 in the note file. It keeps a note perfectly
self-contained and portable, which is genuinely attractive for a local-first
tool, but it loses on every write and makes the note file unreadable by hand -
and readability is exactly why this app is not a database.

## 2026-08-21 - Rich text uses the browser's own editing commands

The editor is a `contenteditable` region formatted through `document.execCommand`.

`execCommand` is deprecated and its replacement is not shipping, so every
contenteditable editor either uses it or ships a whole editing engine. For a
local notes app run in one known Chromium version, the trade is worth it: the
whole formatting layer is a few lines per command instead of a dependency with a
document model of its own.

The fallback, when it does break, is a real editor library - not a hand-rolled
selection model. That is the point of writing this down.

Two details that came out of building it:

- Pasted HTML is sanitised on the way in **and** on the way out. A paste from a browser brings scripts, inline styles and remote images; a note file is also something an external tool or a synced folder can write, so it is never trusted just because we wrote it.
- The bullet-list shortcut is matched on `event.code === 'Digit8'`, not on the character. On a Swedish layout Shift+8 produces `(`, not `*`, so keying off the character would have made `Ctrl+Shift+8` silently disappear on the author's own keyboard.

## 2026-08-21 - One renderer bundle, two window types, routed by the hash

The main window and the sticky windows are the same built renderer. Which one a
window is comes from its hash: `#sticky/<noteId>` is a sticky, anything else is
the main window.

Jot ships a second HTML entry point for its capture window. That works, but the
sticky window shares almost everything with the main one - the tokens, the index
store, the sanitiser, the note read/write path - so a second entry point would
duplicate a bundle to change two components.

The sticky window edits the same note file the main window edits, rather than
holding a copy. There is no reconciliation step because there is nothing to
reconcile: the note is the single source of truth, and both windows reload when
the index changes.

## 2026-08-21 - The frameless window keeps three small window controls

The design spec says no title bar and no window buttons, with the header row
doing that job. The header is the drag handle as specified, but it also carries
minimise, maximise and close at its right end.

A frameless window with no close affordance has to be closed from the taskbar or
by a keyboard shortcut, which is worse than the three 26px buttons it takes to
avoid. This is a deliberate, documented departure from the spec, not a detail
that slipped through: if it turns out to be wrong, the fix is to delete the
controls and restore the frame decision, not to re-derive why they are there.


## 2026-08-19 - The data directory follows Jot's pattern

Nib stores its notes in Electron's `userData` folder by default (`%APPDATA%/nib` on
Windows), and honours a `NIB_DATA_DIR` environment variable that relocates them.
On the author's machines that variable points at a Dropbox folder, the same way
`JOT_DATA_DIR` does for Jot.

The reasons are Jot's, and they still hold:

- A fresh install works with no setup, so a distributed copy stays portable. The synced location is per-machine configuration, never baked into the app.
- It puts the data somewhere an external tool can reach without Windows' filesystem virtualisation getting in the way. Writes to `%APPDATA%` from a sandboxed process can land in a private overlay the app never sees; a path on a real drive does not have that problem.
- Sync comes free from the folder itself, with no sync layer to build or run.

Copy Jot's one-time migration too: when `NIB_DATA_DIR` points somewhere that has no data
yet, move the existing `userData` contents across once. It runs on every start and is a
no-op afterwards, so it can never clobber newer data.

The file-per-note decision below is what makes the synced folder work well: editing one
note touches one file, so two machines editing different notes do not collide.

## 2026-08-19 - Notes are a flat list carrying a sub-category id

A category holds `subs` (id and name only) and a **flat** `notes` array, where each note
carries `subId`, which is null when the note sits directly in the category.
Notes are not nested inside the sub-category they belong to.

This is how Jot already models subtasks: a flat todo list where a `parentId` does the
nesting. Following it keeps the two apps' storage legible in the same way, and it makes
moving a note between sub-categories one field write instead of a splice across two
arrays. Counting everything under a category is one filter rather than a walk.

Considered and rejected: nesting `notes` inside each sub-category. It reads more
naturally on paper, but every operation that spans a category - counting, searching,
listing all notes, moving between levels - has to walk two shapes instead of one.

## 2026-08-19 - Nib uses Jot's design tokens verbatim

The first mock had its own dark palette and an indigo accent. It was replaced with the
exact tokens from Jot's `styles.css`, along with Jot's layout language: no window chrome,
no column backgrounds or dividers, row actions hidden until hover, and colour reserved
for active state.

The two apps sit side by side on the same desktop and are meant to be recognisably one
family. A second, similar-but-different dark theme would read as a near-miss rather than
a sibling. The cost is that a change to Jot's palette now has two places to land, which
is accepted: the tokens have been stable for the life of Jot.

One detail worth keeping when implementing: Jot's drag insertion marker is a glowing,
inset, rounded 3px bar rather than a hairline. Its CSS records why - a thin full-width
line read as a section divider and nobody noticed it.

## 2026-08-19 - The name is Nib

A nib is the tip of a pen.
It is short, it is unclaimed as a product name, and it sits naturally beside Jot without being derivative of it.

Considered and rejected:

- **Jot Notes.** The mock was drawn under this name, and it borrows Jot's vocabulary throughout. Rejected because the app is a separate product with its own data and its own window, and a shared name would imply a shared install and a shared store.
- **Vellum.** Suggests an archive of long documents. The app is closer to a working surface than an archive.
- **Cairn.** A trail marker. Evocative but needs explaining.
- **Margin.** The clearest meaning of the four, but too common a word to own in search results.

## 2026-08-19 - A separate app, not a tab inside Jot

Nib ships as its own application, installed alongside Jot, with its own data store.

The mock arrived titled "Jot Notes" and reused Jot's list-and-scope vocabulary, which made a Jot tab look like the natural home.
It was rejected: notes and todos have different lifetimes, different editing models and very different storage needs - a todo is a line of text, a note is a document with images embedded in it.
Folding them together would mean one store serving two shapes and one window serving two jobs.

Nothing rules out a later link between the two, such as attaching a note to a todo.
That is a bridge between two apps, not an argument for one app.

## 2026-08-19 - One file per note, not one file for everything

Notes are stored as one file per note, with an index for ordering and metadata, rather than a single JSON document like Jot's `todos.json`.

The deciding factor is images.
Requirement: images are pasted **into** the document rather than attached beside it, which means every note can carry embedded image data.
A single JSON file holding every note plus every image would grow into the tens of megabytes and be rewritten in full on each keystroke's save.

It also behaves better in a synced folder: editing one note touches one file, so two machines editing different notes do not collide over the same document the way they would with one shared file.

Considered and rejected:

- **Single JSON, as in Jot.** Simple and proven for todos, but a todo is a line of text. It does not survive embedded images.
- **A database file, such as SQLite.** Solves size and write amplification, but the notes stop being readable or recoverable without the app - a real cost for a local-first tool whose data lives in a synced folder.

Open, and deliberately not decided yet: whether image data is embedded in each note file or written to a sibling assets folder and referenced.
That is a storage-layer detail and does not change the file-per-note shape.

## 2026-08-19 - The design spec is checked in, the mock is not

The Claude Design mock was distilled into [docs/design-spec.md](docs/design-spec.md) rather than committed as a file.

The mock depends on Claude Design's own runtime to render, so a copy in this repository would not open and would not be editable.
A spec, on the other hand, states the measurements, colours and interactions in a form the implementation can be checked against, and a reviewer can read without any tooling.
