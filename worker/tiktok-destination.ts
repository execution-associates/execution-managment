import type { ProviderEnv } from './providers'
import { HttpError } from './http'
import { listAccounts as adaptly } from './adaptlypost'
import { listAccounts as robin } from './robinreach'
import { listZernioAccounts } from './social-provider'

// The draft permission allows checking a chosen destination, without listing unrelated profiles.
export async function draftDestination(env: ProviderEnv, args: Record<string, unknown>) {
  if (args.platform !== 'TikTok') return {}
  const provider = args.provider
  if (provider !== 'adaptlypost' && provider !== 'robinreach' && provider !== 'zernio')
    throw new HttpError(400, 'Choose a connected TikTok publisher first: AdaptlyPost, RobinReach or Zernio.')
  const accounts = await (
    provider === 'adaptlypost' && env.ADAPTLYPOST_API_KEY
      ? adaptly(env.ADAPTLYPOST_API_KEY)
      : provider === 'robinreach' && env.ROBINREACH_API_KEY
        ? robin(env.ROBINREACH_API_KEY)
        : provider === 'zernio' && env.ZERNIO_API_KEY
          ? listZernioAccounts(env)
          : Promise.resolve([])
  ).catch(() => [])
  const selected = accounts.filter(
    (a) => a.platform === 'TikTok' && (args.accountId === undefined || a.id === args.accountId),
  )
  if (selected.length !== 1)
    throw new HttpError(
      400,
      'Choose one connected TikTok account in Social calendar. Supply its accountId if the service has multiple profiles.',
    )
  return { provider, accountId: selected[0].id } as const
}
