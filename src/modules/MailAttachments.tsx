import { useRef } from 'react'
import { Paperclip, X } from 'lucide-react'
import { attachmentLimit, maxMailBytes, maxMailFiles } from '../mail-attachments'
import type { FileEntry } from '../model'
import { sessionFetch } from '../ui'

export type MailFile = FileEntry | File

export function attachmentError(files: MailFile[]) {
  if (files.length > maxMailFiles || files.reduce((sum, value) => sum + value.size, 0) > maxMailBytes)
    return attachmentLimit
  return ''
}

export async function storeMailFiles(files: MailFile[], uploaded: WeakMap<File, string>) {
  const ids: string[] = []
  for (const file of files) {
    if ('id' in file) {
      ids.push(file.id)
      continue
    }
    let id = uploaded.get(file)
    if (!id) {
      const form = new FormData()
      form.append('file', file)
      form.append('shared', 'false')
      const response = await sessionFetch('/api/files', { method: 'POST', body: form })
      const result = (await response.json().catch(() => ({}))) as { file?: FileEntry; error?: string }
      if (!response.ok || !result.file?.id)
        throw new Error(result.error || 'Upload failed. Check Files before retrying.')
      id = result.file.id
      uploaded.set(file, id)
    }
    ids.push(id)
  }
  return ids
}

export function MailAttachments({
  files,
  originals,
  chosen,
  onChange,
  disabled,
  demo,
}: {
  files: FileEntry[]
  originals: File[]
  chosen: MailFile[]
  onChange: (files: MailFile[]) => void
  disabled: boolean
  demo: boolean
}) {
  const picker = useRef<HTMLInputElement>(null)
  const options = [...originals, ...files].filter(
    (file) => !chosen.some((item) => file === item || ('id' in item && 'id' in file && item.id === file.id)),
  )
  return (
    <div className="mail-attachments">
      <div className="work-inline work-inline-wrap">
        {!demo && (
          <>
            <input
              hidden
              ref={picker}
              type="file"
              multiple
              disabled={disabled}
              aria-label="Attach from device"
              onChange={(event) => {
                onChange([...chosen, ...Array.from(event.target.files ?? [])])
                event.target.value = ''
              }}
            />
            <button
              type="button"
              className="work-button"
              disabled={disabled}
              onClick={() => picker.current?.click()}
            >
              <Paperclip size={14} /> Attach files
            </button>
          </>
        )}
        {!!options.length && (
          <label className="field" style={{ flex: '1 1 180px', minWidth: 0 }}>
            <select
              value=""
              aria-label="Attach an existing file"
              disabled={disabled}
              onChange={(event) => onChange([...chosen, options[Number(event.target.value)]])}
            >
              <option value="" disabled>
                {originals.length ? 'Add original or saved file…' : 'Choose from Files…'}
              </option>
              {options.map((file, i) => (
                <option value={i} key={i}>
                  {'id' in file ? (file.shared ? 'Shared' : 'Files') : 'Original'} · {file.name}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      {chosen.length > 0 && (
        <div className="work-inline work-inline-wrap">
          {chosen.map((file, i) => (
            <button
              key={i}
              type="button"
              className="work-button"
              aria-label={'Remove ' + file.name}
              disabled={disabled}
              onClick={() => onChange(chosen.filter((_, j) => i !== j))}
            >
              {file.name} · {Math.ceil(file.size / 1024)} KiB <X size={14} />
            </button>
          ))}
        </div>
      )}
      <p className="work-small work-muted">
        {attachmentLimit}{' '}
        {demo
          ? 'Add sample files in Files first.'
          : 'New attachments are saved privately in Files when you press Send, even if delivery fails.'}
      </p>
    </div>
  )
}
