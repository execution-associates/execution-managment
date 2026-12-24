import { useCallback, useEffect, useState } from 'react'
import { api } from '../ui'

export function collectionError(error: unknown) {
  return error instanceof Error ? error.message : 'The request could not be completed.'
}

export function useCollectionResource<T>(path: string | null, refreshKey = 0) {
  const [revision, setRevision] = useState(0)
  const [result, setResult] = useState<{ path: string; version: string; data?: T; error?: string }>()
  const reload = useCallback(() => setRevision((current) => current + 1), [])
  const version = refreshKey + ':' + revision

  useEffect(() => {
    if (!path) return
    const controller = new AbortController()
    api<T>(path, undefined, 'GET', controller.signal).then(
      (data) => {
        if (!controller.signal.aborted) setResult({ path, version, data })
      },
      (error: unknown) => {
        if (!controller.signal.aborted) setResult({ path, version, error: collectionError(error) })
      },
    )
    return () => controller.abort()
  }, [path, version])

  const current = path && result?.path === path ? result : undefined
  return {
    data: current?.data,
    error: current?.version === version ? current?.error : undefined,
    loading: !!path && current?.version !== version,
    reload,
  }
}
