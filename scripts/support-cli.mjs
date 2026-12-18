import { setTimeout as sleep } from 'node:timers/promises'
import { generate, workerUrl, options } from '../public/crm-chat.mjs'
export { generate, workerUrl, options }
async function main() {
  const client = process.argv[2]
  options(client)
  const endpoint = workerUrl(process.env.CRM_URL)
  const token = process.env.SUPPORT_TOKEN
  if (!token || token.length < 32) throw Error('Set a dedicated SUPPORT_TOKEN on the host and runner.')
  async function request(body) {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
      body: JSON.stringify(body),
    })
    if (!response.ok)
      throw Error('Support service returned ' + response.status + '. Check connection, token and engine.')
    return response.json()
  }
  const once = process.argv.includes('--once')
  do {
    const { job } = await request({ action: 'next' })
    if (job) {
      const text = await generate(client, job.messages).catch(() => {
        console.error('CLI failed. Check client flags and sign-in. Routing to human review.')
        return '[HANDOFF]'
      })
      const result = await request({ action: 'complete', claim: job.claim, text })
      console.log(result.accepted ? 'Response processed.' : 'Conversation changed. Discarded response.')
    } else if (!once) await sleep(10000)
  } while (!once)
}
if (import.meta.main)
  main().catch((e) => {
    console.error(e.message)
    process.exitCode = 1
  })
