import { useEffect, useState } from 'react'
import type { FileEntry, Snapshot } from './model'
import { Effect } from 'effect'
import { http, run } from './client'
import { FileListResult } from './contracts'

// Keep pages out of workspace saves. A snapshot identity change also clears
// results immediately on sign-out, reassignment and permission changes.
export function useFileCatalog(current: Snapshot | null | undefined, enabled: boolean) {
  const [catalog, set] = useState<{
    current: Snapshot
    files: FileEntry[]
    usedBytes?: number
    error?: boolean
  }>()
  useEffect(() => {
    if (!enabled || !current) {
      set(undefined)
      return
    }
    const snapshot = current
    const controller = new AbortController()
    const load = Effect.gen(function* () {
      const files: FileEntry[] = []
      let url = 'files',
        usedBytes: number | undefined
      do {
        const page = yield* http.get(FileListResult, url, controller.signal)
        if (controller.signal.aborted) return
        usedBytes ??= page.usedBytes
        files.push(...page.files)
        url = page.more ? 'files?before=' + encodeURIComponent(page.more) : ''
      } while (url)
      set({ current: snapshot, files, usedBytes })
    })
    void run(load).catch(() => {
      if (!controller.signal.aborted) set({ current: snapshot, files: snapshot.workspace.files, error: true })
    })
    return () => controller.abort()
  }, [current, enabled])
  return enabled && catalog?.current === current ? catalog : undefined
}
