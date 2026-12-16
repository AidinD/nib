import { useEffect } from 'react'

/*
 * The line that offers to take a delete back: "Deleted <title>", an Undo
 * button, and Ctrl+Z - for UNDO_SECONDS, then it is gone and so is the thing.
 *
 * This exists so that a delete clicked by mistake is one click from reversed.
 * See src/renderer/src/lib/undo.ts for why an undo rather than another
 * confirmation, and src/main/storage.ts for how the note's file is kept until
 * then.
 *
 * Ctrl+Z only when the keyboard is not in something editable: in the editor it
 * is the editor's own undo, and taking it from a sentence being typed would be
 * the wrong surprise. The button is the way from there.
 */

export const UNDO_SECONDS = 8

interface UndoToastProps {
  label: string
  onUndo: () => void
}

function typingInto(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false
  }
  return target.isContentEditable || target.tagName === 'INPUT' || target.tagName === 'TEXTAREA'
}

export function UndoToast({ label, onUndo }: UndoToastProps): React.JSX.Element {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if ((event.ctrlKey || event.metaKey) && !event.shiftKey && event.key.toLowerCase() === 'z' && !typingInto(event.target)) {
        event.preventDefault()
        onUndo()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [onUndo])

  return (
    <div className="undo-toast" role="status">
      <span className="undo-label">{label}</span>
      <button type="button" className="undo-button" onClick={onUndo} title="Ctrl+Z">
        Undo
      </button>
      <span className="undo-bar" style={{ animationDuration: `${UNDO_SECONDS}s` }} />
    </div>
  )
}
