// Online only. Never cache mail, chat, session responses or attachments.
self.addEventListener('push', (event) => {
  let chat
  try {
    chat = event.data?.json()
  } catch {}
  event.waitUntil(chat?.type === 'chat' ? showChat(chat) : showMail())
})
const showMail = () =>
  self.registration.showNotification('Execution Mail', {
    body: 'New mail in your Inbox',
    icon: '/mail-192.png',
    tag: 'mail',
  })
async function showChat({ title, body, url, tag }) {
  // Safari requires a notification for every push. Other browsers may skip one while the CRM is in use.
  if (/Chrome|Firefox/.test(navigator.userAgent)) {
    const open = await self.clients.matchAll({ type: 'window' })
    if (open.some((client) => client.focused)) return
  }
  await self.registration.showNotification(String(title), {
    body: String(body),
    icon: '/mail-192.png',
    tag: String(tag),
    renotify: true,
    data: { url: String(url) },
  })
}
self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  const url = event.notification.data?.url
  event.waitUntil(open(/^\/#Chat\/[\w/-]+$/.test(url) ? url : '/#Inbox'))
})
async function open(url) {
  if (url === '/#Inbox') return self.clients.openWindow(url)
  const [client] = await self.clients.matchAll({ type: 'window' })
  if (!client) return self.clients.openWindow(url)
  await client.focus()
  client.postMessage({ open: url })
}
