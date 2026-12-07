import React from 'react'
import ReactDOM from 'react-dom/client'
import { App } from './app/App'
import { StickyWindow } from './sticky/StickyWindow'
import { QuickRecord } from './quick/QuickRecord'
import { CornerBox } from './corner/CornerBox'
import './styles.css'

/**
 * One renderer bundle, four window types. The hash is what tells them apart:
 * `#sticky/<noteId>` is a sticky, `#quick` the Ctrl+Alt+, prompt, `#corner`
 * the box shown while listening or recording, anything else is the main window.
 */
function Root(): React.JSX.Element {
  if (window.location.hash === '#quick') {
    document.body.classList.add('is-quick-window')
    return <QuickRecord />
  }
  if (window.location.hash === '#corner') {
    document.body.classList.add('is-corner-window')
    return <CornerBox />
  }
  const match = /^#sticky\/([A-Za-z0-9_-]+)$/.exec(window.location.hash)
  if (match !== null) {
    document.body.classList.add('is-sticky-window')
    return <StickyWindow noteId={match[1]} />
  }
  return <App />
}

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <Root />
  </React.StrictMode>
)
