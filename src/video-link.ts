export function videoHref(raw: unknown): string {
  if (
    typeof raw !== 'string' ||
    raw.length > 4096 ||
    !/^https:\/\//i.test(raw.trim()) ||
    /[\s\\<>"\u0000-\u001f]/.test(raw.trim())
  )
    return ''
  try {
    const url = new URL(raw.trim())
    if (
      url.username ||
      url.password ||
      !url.hostname.includes('.') ||
      url.hostname.endsWith('.') ||
      url.hostname.endsWith('.local') ||
      url.hostname.endsWith('.localhost') ||
      /^\d+\.\d+\.\d+\.\d+$/.test(url.hostname)
    )
      return ''
    return url.href
  } catch {
    return ''
  }
}
