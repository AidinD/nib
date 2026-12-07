import { leadChoices } from '../lib/replay-store'

/*
 * Where a recording starts, when the listening buffer is running: now, or some
 * minutes back. The buffer's minutes become the start of the recording, so a
 * press made five minutes into the meeting loses nothing (DECISIONS 2026-12-07).
 *
 * Shown only while listening, and "now" is the default: reaching back is a
 * choice, because the buffer may also hold the conversation before this one.
 */
export function LeadChoice({
  seconds,
  value,
  onChange
}: {
  /** How much the buffer holds. */
  seconds: number
  value: number
  onChange: (seconds: number) => void
}): React.JSX.Element {
  const choices = leadChoices(seconds)
  return (
    <div className="lead-choice" role="radiogroup" aria-label="Start the recording from">
      <span className="lead-choice-label">Start from</span>
      {choices.map((choice) => (
        <button
          key={choice.label}
          type="button"
          role="radio"
          aria-checked={value === choice.seconds}
          className={`lead-chip${value === choice.seconds ? ' is-selected' : ''}`}
          onClick={() => onChange(choice.seconds)}
        >
          {choice.label}
        </button>
      ))}
    </div>
  )
}
