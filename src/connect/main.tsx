import { createRoot } from 'react-dom/client'
import '@fontsource-variable/geist/index.css'
import '@fontsource-variable/newsreader/index.css'
import '../app.css'
import '../sign/sign.css'
import ConnectPage from './ConnectPage'

// Signing in clears the address bar, so keep the app's request from the first load.
createRoot(document.getElementById('root')!).render(<ConnectPage search={location.search} />)
