import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { installMonitorShim, loadSettings } from './monitor/client'
import { readBackboneColorMode, setBackboneDefaultColorMode } from './backbone/backbone-i18n'
import { applyAppearance, ProbeProvider } from './use-probe'
import { installFlagFont } from './flag-font'
import { BackboneRoot } from './BackboneRoot'
import './styles.css'
import './server-capabilities.css'
import './connection-colors.css'

// Before anything renders or fetches: the UI's /api/probe, /api/series and
// /api/visitor requests are answered from monitor's API by ./monitor/client.
installMonitorShim()
installFlagFont()

// After the operator updates the theme, a page that was already open still asks
// for the old build's lazily loaded pieces (detail page, globe), which are gone.
// Reload once onto the new build instead of failing; the flag stops a loop.
window.addEventListener('vite:preloadError', (event) => {
  if (sessionStorage.getItem('mt-reloaded-for-update')) return
  sessionStorage.setItem('mt-reloaded-for-update', '1')
  event.preventDefault()
  location.reload()
})
window.addEventListener('load', () => setTimeout(() => sessionStorage.removeItem('mt-reloaded-for-update'), 10_000))

// First paint in the visitor's choice, else the operator's default as last seen
// on this browser, before the settings request returns.
document.documentElement.classList.toggle('dark', readBackboneColorMode() !== 'light')

// This build only ever shows the Backbone theme; drop any theme choice a visitor
// carried over from the original multi-theme frontend on the same origin.
try { localStorage.removeItem('mmwx-probe-theme-override') } catch { /* private mode */ }

// The operator's default colour scheme decides the first paint, so wait briefly
// (at most 1.5 s) for the theme settings before rendering.
const settingsReady = loadSettings().then((settings) => setBackboneDefaultColorMode(settings.color_mode))
const timeout = new Promise<void>((resolve) => setTimeout(resolve, 1500))

void Promise.race([settingsReady, timeout]).then(() => {
  applyAppearance()
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <ProbeProvider>
        <BackboneRoot />
      </ProbeProvider>
    </StrictMode>,
  )
})
