// Online only. Never cache mail, session responses or attachments.
self.addEventListener('push', (event) => {
  event.waitUntil(
    self.registration.showNotification('Execution Mail', {
      body: 'New mail in your Inbox',
      icon: '/mail-192.png',
      tag: 'mail',
    }),
  )
})
self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  event.waitUntil(self.clients.openWindow('/#Inbox'))
})
