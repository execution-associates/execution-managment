export const maxMailFiles = 8
export const maxMailBytes = 10 * 1024 * 1024
export const attachmentLimit = 'Up to 8 files, 10 MiB total.'

export function attachmentName(value: string) {
  return (
    Array.from(value.replace(/[\\/":*?<>|\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '_').trim())
      .slice(0, 200)
      .join('')
      .replace(/^[. ]+|[. ]+$/g, '') || 'attachment'
  )
}
