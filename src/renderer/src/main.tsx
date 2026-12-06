import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { ScreenshotOverlay } from './features/screenshot/ScreenshotOverlay'
import './styles.css'

const shotMode = new URLSearchParams(window.location.search).get('shot') === '1'

createRoot(document.getElementById('root')!).render(
  <StrictMode>{shotMode ? <ScreenshotOverlay /> : <App />}</StrictMode>,
)