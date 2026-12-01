import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@fontsource-variable/nunito'
import './index.css'
import { z } from 'zod'
import App from './app/App'

// Los mensajes de validación que no tienen texto propio salen en castellano (no «Too big…»).
z.config(z.locales.es())

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
