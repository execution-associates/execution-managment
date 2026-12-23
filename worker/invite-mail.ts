import { mailAddress } from '../src/mail-compose'
import { withCredentials } from './credentials'
import type { Env } from './platform'
import { getProviderStatus, ProviderError, sendMessage } from './providers'

// Only the configured CRM origin may appear in outgoing sign-in links.
export function inviteOrigin(env: Env) {
  const url = URL.parse(env.PUBLIC_URL || '')
  return url?.protocol === 'https:' && url.href === url.origin + '/' ? url.origin : null
}

export async function sendInvitation(env: Env, id: string, token: string, destination: string, work: string) {
  const origin = inviteOrigin(env)
  if (!origin) return 'origin'
  if (!mailAddress(destination) || !mailAddress(work)) return 'address'
  let mail: Env
  try {
    mail = await withCredentials(env)
  } catch {
    return 'configuration'
  }
  const sender = mailAddress(mail.RECOVERY_FROM || mail.EMAIL_FROM || '')
  if (!sender || !getProviderStatus({ ...mail, EMAIL_FROM: sender }).cloudflare) return 'configuration'
  try {
    await sendMessage({ ...mail, EMAIL_FROM: sender }, 'cloudflare', {
      id,
      to: destination,
      subject: 'Your invitation to ' + new URL(origin).hostname,
      body: [
        'You’ve been invited to join the workspace at ' + origin + '.',
        'Open this one-time link within 72 hours to set your password for ' + work + '.',
        origin + '/#invite=' + encodeURIComponent(token),
        'Accepting replaces your previous password and signs you out on other devices. Keep the link private. If this invitation was unexpected, ignore it.',
      ].join('\n\n'),
    })
    return 'accepted'
  } catch (error) {
    return error instanceof ProviderError && error.kind !== 'uncertain' ? 'failed' : 'unknown'
  }
}
