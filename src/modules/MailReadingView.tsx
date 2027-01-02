import { useEffect, useState } from 'react'
import { Maximize2, Minimize2, Moon, Sun } from 'lucide-react'
import './mail-reading.css'

const preference = 'mail.reading.background'

function initialBackground() {
  try {
    const choice = localStorage.getItem(preference)
    if (choice === 'dark' || choice === 'light') return choice
  } catch {
    // Storage may be disabled.
  }
  return undefined
}

function workspaceBackground() {
  return document.documentElement.dataset.theme === 'light' ? 'light' : 'dark'
}

// The reader controls live outside the message. They never change the draft or the CRM theme.
export function useReadingView() {
  const [override, setBackground] = useState(initialBackground)
  const [theme, setTheme] = useState(workspaceBackground)
  useEffect(() => {
    if (override) return
    const root = document.documentElement
    const observer = new MutationObserver(() => setTheme(workspaceBackground()))
    observer.observe(root, { attributeFilter: ['data-theme'] })
    setTheme(workspaceBackground())
    return () => observer.disconnect()
  }, [override])
  const background = override ?? theme
  const [wide, setWide] = useState(false)
  const dark = background === 'dark'
  const lightLabel = dark ? 'Use light email background' : 'Use dark email background'
  const widthLabel = wide ? 'Show message list' : 'Expand message'
  const controls = (
    <div className="mail-view-controls">
      <button
        className="mail-tool"
        type="button"
        title={lightLabel}
        aria-label={lightLabel}
        onClick={() => {
          const next = dark ? 'light' : 'dark'
          setBackground(next)
          try {
            localStorage.setItem(preference, next)
          } catch {
            /* session only */
          }
        }}
      >
        {dark ? <Sun /> : <Moon />}
      </button>
      <button
        className="mail-tool mail-expand"
        type="button"
        title={widthLabel}
        aria-label={widthLabel}
        onClick={() => setWide(!wide)}
      >
        {wide ? <Minimize2 /> : <Maximize2 />}
      </button>
    </div>
  )
  return { background, wide, controls }
}

export function avatarTone(address: string) {
  let hash = 0
  for (const char of address.toLowerCase()) hash = (hash * 31 + char.charCodeAt(0)) | 0
  return Math.abs(hash) % 5
}
