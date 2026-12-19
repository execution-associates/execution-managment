import { useEffect, useState } from 'react'
import { Download } from 'lucide-react'
import type { FileEntry, PageProps } from '../model'
import { api, sessionFetch } from '../ui'
import Office, { type Session } from './Office'
import { officeLimit, reopenOffice, type OfficeKind } from './office-format'
import './office.css'

type Props = PageProps & { kind: OfficeKind; fileId?: string; folderId?: string; revision: number }
type Version = { file?: FileEntry; revision: number; fileVersion?: string }

function blank(kind: OfficeKind): Session {
  return kind === 'docx'
    ? { name: 'Untitled document', data: { kind, paragraphs: [{ style: 'p', runs: [] }] }, existing: false }
    : { name: 'Untitled spreadsheet', data: { kind, cells: {} }, existing: false }
}

async function checkResponse(response: Response, fallback: string) {
  if (response.ok) return
  const body = (await response.json().catch(() => null)) as { error?: string } | null
  throw Error(typeof body?.error === 'string' ? body.error : fallback)
}

// The shell keys this component by route. Keep the revision that we opened or
// saved here even if an unrelated refresh brings newer metadata into the shell.
export default function OfficePage({
  kind,
  fileId,
  folderId,
  data,
  me,
  revision,
  go,
  demo,
  refresh,
  notify,
}: Props) {
  const [initial] = useState(() => data.files.find((entry) => entry.id === fileId))
  const [version, setVersion] = useState<Version>({ file: initial, revision })
  const [session, setSession] = useState<Session | undefined>(() => (fileId ? undefined : blank(kind)))
  const [error, fail] = useState('')
  const url = fileId && '/api/files/' + encodeURIComponent(fileId)
  const owner = version.file?.ownerId === me.id
  const close = () => go('Files')

  useEffect(() => {
    if (!fileId) return
    const controller = new AbortController()
    async function load() {
      if (demo) throw Error('Open sample files from the Files tab where you created them.')
      const metadata =
        initial ??
        (
          await api<{ file: FileEntry }>(
            'files?id=' + encodeURIComponent(fileId!),
            undefined,
            'GET',
            controller.signal,
          )
        ).file
      if (!metadata || !url)
        throw Error('This file is unavailable. It may have moved or you may need access.')
      if (!metadata.name.toLowerCase().endsWith('.' + kind))
        throw Error('Open this file from Files to use the right editor.')
      if (metadata.size > officeLimit)
        throw Error('This editor supports files up to 2 MB. Download to open in another application.')
      const response = await sessionFetch(url, { signal: controller.signal })
      await checkResponse(response, 'Could not open this file.')
      const content = reopenOffice(await response.arrayBuffer(), kind)
      if (!controller.signal.aborted) {
        const fileVersion = response.headers.get('X-File-Version')
        setVersion((current) => ({ ...current, file: metadata, fileVersion: fileVersion ?? undefined }))
        setSession({ name: metadata.name.slice(0, -5).slice(0, 150), data: content, existing: true })
      }
    }
    void load().catch((reason) => {
      if (!controller.signal.aborted)
        fail(reason instanceof Error ? reason.message : 'Could not open this file.')
    })
    return () => controller.abort()
  }, [fileId, initial, kind, demo, url])

  async function save(file: File, shared: boolean, copy = false) {
    if (demo) throw Error('Download to keep a copy in the sample workspace.')
    const replace = !copy && owner ? version.file : undefined
    const form = new FormData()
    form.append('file', file)
    if (replace) {
      form.append('expectedRevision', String(version.revision))
      if (version.fileVersion) form.append('expectedVersion', version.fileVersion)
    } else form.append('shared', String(!version.file && !copy && shared))
    const path = replace ? '/api/files/' + encodeURIComponent(replace.id) + '/replace' : '/api/files'
    const response = await sessionFetch(path, { method: 'POST', body: form })
    await checkResponse(response, 'Could not save. Download a copy before closing.')
    const result: { file: FileEntry; revision: number; fileVersion?: string } = await response.json()
    if (
      !result.file?.id ||
      result.file.ownerId !== me.id ||
      !Number.isSafeInteger(result.revision) ||
      (replace && replace.id !== result.file.id)
    )
      throw Error('Could not verify the save. Download your work and check Files before trying again.')
    setVersion({ file: result.file, revision: result.revision, fileVersion: result.fileVersion })
    history.replaceState(null, '', '#office/' + kind + '/' + encodeURIComponent(result.file.id))
    if (!version.file && folderId) {
      try {
        await api('drive', { action: 'file', fileId: result.file.id, folderId, starred: false })
      } catch {
        notify('Your file was saved. Check My Drive before moving it into the folder.')
      }
    }
    void refresh()
    return result.file.name
  }

  if (!session)
    return (
      <main className="office-loading">
        {error ? <p role="alert">{error}</p> : <p role="status">Opening file…</p>}
        <div className="actions">
          <button className="btn" onClick={close}>
            Back to Files
          </button>
          {error && url && !demo && (
            <a className="btn primary" download href={url}>
              <Download />
              Download original
            </a>
          )}
        </div>
      </main>
    )
  return <Office session={session} onSave={save} onClose={close} page={{ file: version.file, owner, demo }} />
}
