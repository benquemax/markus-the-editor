import ReactDOM from 'react-dom/client'
import { ensurePlatformBridge } from './lib/platform'
import App from './App'
import './index.css'

// Install the browser compatibility bridge when running outside Electron
ensurePlatformBridge()

ReactDOM.createRoot(document.getElementById('root')!).render(
  <App />
)
