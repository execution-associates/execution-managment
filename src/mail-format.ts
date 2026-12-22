// Compose supports a small, escaped subset. Never pass user HTML to the renderer.
export function formatMail(body: string) {
  const safe = body
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
  return (
    '<div>' +
    safe
      .split(/\r?\n/)
      .map((line) => {
        const formatted = line
          .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
          .replace(/__([^_]+)__/g, '<em>$1</em>')
        return formatted.startsWith('# ')
          ? '<strong style="font-size:1.35em">' + formatted.slice(2) + '</strong>'
          : formatted.replace(/^- /, '• ')
      })
      .join('<br>') +
    '</div>'
  )
}
