import { createRoot } from 'react-dom/client'
import App from './App'
import './styles.css'

// No StrictMode: its double-mount would subscribe to the same realtime channel twice.
createRoot(document.getElementById('root')!).render(<App />)
