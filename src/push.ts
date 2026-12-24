import { api } from './ui'

// Mail and Chat share this browser's single push subscription. Each has its own list on the server.
type Kind = 'mail' | 'chat'
const route = { mail: 'mail/device', chat: 'chat/device' }
export const pushSupported = () =>
  'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window
export const onApple = () =>
  /iPhone|iPad|iPod/.test(navigator.userAgent) ||
  (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)

async function manager() {
  await navigator.serviceWorker.register('/mail-sw.js')
  return (await navigator.serviceWorker.ready).pushManager
}
async function enabledFor(kind: Kind, endpoint: string) {
  return (await api<{ enabled: boolean }>(route[kind], { action: 'status', endpoint })).enabled
}
export async function pushStatus(kind: Kind) {
  const [pushes, { publicKey }] = await Promise.all([
    manager(),
    api<{ publicKey: string | null }>(route[kind]),
  ])
  const current = await pushes.getSubscription()
  return { key: publicKey ?? '', enabled: !!current && (await enabledFor(kind, current.endpoint)) }
}
const bytes = (key: string) =>
  Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))
export async function pushOn(kind: Kind, key: string) {
  if ((await Notification.requestPermission()) !== 'granted')
    throw Error('Allow notifications in your device settings first.')
  const pushes = await manager()
  const wanted = bytes(key)
  let current = await pushes.getSubscription()
  // Keep a working subscription, because replacing it would silence the other module.
  const used = current?.options.applicationServerKey
  if (current && !(used && String(new Uint8Array(used)) === String(wanted))) {
    await current.unsubscribe()
    current = null
  }
  current ??= await pushes.subscribe({ userVisibleOnly: true, applicationServerKey: wanted })
  await api(route[kind], { ...current.toJSON(), action: 'on' })
}
export async function pushOff(kind: Kind) {
  const current = await (await manager()).getSubscription()
  if (!current) return
  await api(route[kind], { action: 'off', endpoint: current.endpoint })
  const other = kind === 'mail' ? 'chat' : 'mail'
  // Without access to the other module it cannot be using this subscription.
  if (!(await enabledFor(other, current.endpoint).catch(() => false))) await current.unsubscribe()
}
