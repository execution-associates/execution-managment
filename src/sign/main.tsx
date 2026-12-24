import { createRoot } from 'react-dom/client'
import '@fontsource-variable/geist/index.css'
import '@fontsource-variable/newsreader/index.css'
import '../app.css'
import './sign.css'
import SignPage from './SignPage'

createRoot(document.getElementById('root')!).render(<SignPage token={location.hash.slice(1)} />)
