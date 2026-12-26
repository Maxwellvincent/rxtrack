import { startWorkspace } from './shell/startWorkspace.js'
import {AppErrorBoundary} from './shell/AppErrorBoundary.jsx'
import { StrictMode, lazy, Suspense, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { installChunkLoadRecovery } from './shell/chunkLoadRecovery.js'

// An already-open tab can outlive a deployment and request a lazy chunk that
// is no longer on the active alias. Reload once to pick up the current index;
// a session-storage guard prevents a reload loop if the asset is still absent.
installChunkLoadRecovery()

// One shell. The boot-time selector (ShellRoot + shell/shellSelection.js) existed
// to keep App.jsx reachable behind ?shell=old during SP1 T6.1. App.jsx is gone,
// so there is nothing left to select between.
const Shell = lazy(() => import('./shell/Shell.jsx'))

function Opening() {
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), 8000)
    return () => clearTimeout(timer)
  }, [])
  return <main role="status" style={{display:'grid',placeContent:'center',height:'100dvh',background:'#f1f5fa',color:'#12294a',textAlign:'center',fontFamily:'system-ui'}}>
    <strong style={{fontSize:24,color:'#1352bc'}}>RXTrack</strong>
    <p>Loading RXTrack…</p>
    {slow && <button onClick={() => window.location.reload()}>Reload workspace</button>}
  </main>
}

startWorkspace(() => createRoot(document.getElementById('root')).render(
  <StrictMode>
    <AppErrorBoundary>
    <Suspense fallback={<Opening />}>
      <Shell />
    </Suspense>
    </AppErrorBoundary>
  </StrictMode>
))
