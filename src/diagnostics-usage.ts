import { useEffect } from 'react'

// Sends two kinds of event, each carrying only a module name: a module was opened, or an
// unhandled error happened while it was open. Error messages, stacks and URLs are never read.

const viewInterval = 30 * 60_000
const errorLimit = 5
const viewed = new Map<string, number>()
let errors = 0
let stopped = false

/** Lets recording start again after an administrator turns it back on. */
export function resumeDiagnostics() {
  stopped = false
}

function record(kind: 'view' | 'error', section: string) {
  if (stopped) return
  fetch('/api/diagnostics/event', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ kind, section }),
    credentials: 'same-origin',
    keepalive: true,
  })
    .then(async (response) => {
      // Stop for this page when recording is off, unavailable or the session has ended.
      if (!response.ok || ((await response.json()) as { enabled?: boolean }).enabled === false) stopped = true
    })
    .catch(() => {})
}

/** Counts module usage for a signed-in member. Pass `active: false` in the sample workspace. */
export function useDiagnostics(section: string, active: boolean) {
  useEffect(() => {
    if (!active) return
    const now = Date.now()
    if (now - (viewed.get(section) ?? -viewInterval) >= viewInterval) {
      viewed.set(section, now)
      record('view', section)
    }
    function failed() {
      if (errors >= errorLimit) return
      errors += 1
      record('error', section)
    }
    window.addEventListener('error', failed)
    window.addEventListener('unhandledrejection', failed)
    return () => {
      window.removeEventListener('error', failed)
      window.removeEventListener('unhandledrejection', failed)
    }
  }, [section, active])
}
