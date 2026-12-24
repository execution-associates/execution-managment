import { requireAdmin, checkAttempts, passphraseHash, sessionResponse } from './auth'
import { mailAddress } from '../src/mail-compose'
import { externalAddress as external } from './mail-routes'
import { readWorkspace, type AuthContext, type Env } from './platform'
import { HttpError, digest, json, newToken, readJsonObject } from './http'
import { sendMessage } from './providers'

const clean = (s: unknown) => (typeof s === 'string' ? s.trim().toLowerCase() : '')
const configured = (env: Env) =>
  Boolean(
    env.PUBLIC_URL?.startsWith('https://') &&
    env.RECOVERY_FROM &&
    mailAddress(env.RECOVERY_FROM) &&
    (env.EMAIL || (env.CLOUDFLARE_ACCOUNT_ID && env.CLOUDFLARE_EMAIL_API_TOKEN)),
  )
const credential = "coalesce((SELECT salt FROM member_credentials WHERE member_id=?),'')"

export async function recoveryAdmin(req: Request, env: Env, auth: AuthContext) {
  requireAdmin(auth)
  if (req.method === 'GET') {
    const { results } = await env.DB.prepare('SELECT member_id AS id,personal FROM recovery_addresses').all()
    return json({ addresses: results, configured: configured(env) })
  }
  if (req.method !== 'POST') throw new HttpError(405, 'Use POST.')
  const input = await readJsonObject(req, 2048)
  const m = auth.state.workspace.members.find((x) => x.id === input.id && x.active)
  if (!m || !m.email) throw new HttpError(404, 'Choose an active team member.')
  if (m.role === 'admin' && m.id !== auth.member.id)
    throw new HttpError(403, 'Administrators manage their own recovery address.')
  const work = clean(m.email)
  if (input.work !== undefined && input.work !== work)
    throw new HttpError(409, 'The work address changed. Check the member before saving.')
  const guard =
    'EXISTS(SELECT 1 FROM workspace_state WHERE revision=? AND id=1) AND EXISTS(SELECT 1 FROM member_sessions WHERE token_hash=? AND revoked_at IS NULL AND expires_at>?)'
  const args = [auth.state.revision, auth.sessionHash, new Date().toISOString()]
  if (input.action === 'temporary') {
    if (m.role === 'admin') throw new HttpError(403, 'Use recovery for administrators.')
    const code = newToken().slice(0, 8),
      salt = newToken()
    const hash = await passphraseHash(code, salt)
    const res = await env.DB.prepare(
      "INSERT OR REPLACE INTO recovery_grants(member_id,work,kind,verifier,salt,expires,credential) SELECT ?,?,'temporary',?,?,?,'' WHERE " +
        guard +
        ' AND NOT EXISTS(SELECT 1 FROM member_credentials WHERE member_id=?)',
    )
      .bind(m.id, work, hash, salt, Date.now() + 86400000, ...args, m.id)
      .run()
    if (!res.meta.changes)
      throw new HttpError(
        409,
        'Only new members without a password can receive a starter password. Refresh and check the account.',
      )
    return json({ code })
  }
  if (input.action !== 'address' || typeof input.personal !== 'string')
    throw new HttpError(400, 'Choose a recovery action.')
  const personal = clean(input.personal)
  if (
    personal &&
    (!(await external(env, personal, work)) ||
      auth.state.workspace.members.some((x) => clean(x.email) === personal))
  )
    throw new HttpError(400, 'Use a personal email outside the work mail domains.')
  if (
    personal &&
    (await env.DB.prepare('SELECT 1 FROM recovery_addresses WHERE personal=? AND member_id<>?')
      .bind(personal, m.id)
      .first())
  )
    throw new HttpError(409, 'This address is already linked.')
  const results = await env.DB.batch([
    env.DB.prepare(
      `UPDATE member_invites SET revoked_at=? WHERE member_id=? AND used_at IS NULL AND revoked_at IS NULL
       AND coalesce((SELECT personal FROM recovery_addresses WHERE member_id=?),'')<>? AND ` + guard,
    ).bind(new Date().toISOString(), m.id, m.id, personal, ...args),
    env.DB.prepare('DELETE FROM recovery_grants WHERE member_id=? AND ' + guard).bind(m.id, ...args),
    env.DB.prepare('DELETE FROM recovery_addresses WHERE member_id=? AND ' + guard).bind(m.id, ...args),
    ...(personal
      ? [
          env.DB.prepare(
            'INSERT INTO recovery_addresses(member_id,work,personal) SELECT ?,?,? WHERE ' + guard,
          ).bind(m.id, work, personal, ...args),
        ]
      : []),
  ])
  if (personal && !results[3]?.meta.changes)
    throw new HttpError(409, 'Reload and try saving the recovery address again.')
  return json({ ok: true })
}

async function issue(env: Env, work: string, kind: string) {
  const state = await readWorkspace(env)
  const member = state?.workspace.members.find((m) => m.active && clean(m.email) === work)
  if (!state || !member) return
  const row = await env.DB.prepare('SELECT personal FROM recovery_addresses WHERE member_id=? AND work=?')
    .bind(member.id, work)
    .first<{ personal: string }>()
  if (
    !row ||
    !(await external(env, row.personal, work)) ||
    state.workspace.members.some((m) => clean(m.email) === row.personal)
  )
    return
  const token = newToken()
  const now = Date.now()
  const result = await env.DB.prepare(
    "INSERT INTO recovery_grants(member_id,work,kind,verifier,salt,expires,credential) SELECT ?,?,?,?,'',?," +
      credential +
      ' WHERE EXISTS(SELECT 1 FROM recovery_addresses WHERE member_id=? AND personal=? AND work=?) ON CONFLICT(member_id,kind) DO UPDATE SET verifier=excluded.verifier,expires=excluded.expires,credential=excluded.credential,claim=NULL,work=excluded.work WHERE recovery_grants.expires<=? OR recovery_grants.claim IS NOT NULL',
  )
    .bind(
      member.id,
      work,
      kind,
      await digest(token),
      now + 900000,
      member.id,
      member.id,
      row.personal,
      work,
      now + 840000,
    )
    .run()
  if (!result.meta.changes) return
  const url = new URL(env.PUBLIC_URL!).origin + '/#access=' + kind + '.' + token
  const title = kind === 'reset' ? 'Reset your workspace password' : 'Sign in to your workspace'
  await sendMessage({ ...env, EMAIL_FROM: env.RECOVERY_FROM }, 'cloudflare', {
    id: crypto.randomUUID(),
    to: row.personal,
    subject: title,
    body:
      title +
      ' using this one-time link within 15 minutes.\n\n' +
      url +
      '\n\nIf you did not request this, ignore this email.',
  })
}

export async function recovery(req: Request, env: Env, ctx?: ExecutionContext) {
  if (req.method !== 'POST') throw new HttpError(405, 'Use POST.')
  const input = await readJsonObject(req, 2048)
  const { kind, action } = input
  const email = clean(input.email)
  if (kind !== 'signin' && kind !== 'reset' && kind !== 'temporary')
    throw new HttpError(400, 'Unknown action.')
  const invalid = () =>
    new HttpError(400, 'The link or starter password is invalid or expired. Request a new one.')
  if (
    kind !== 'temporary' &&
    (!env.PUBLIC_URL?.startsWith('https://') || new URL(env.PUBLIC_URL).origin !== new URL(req.url).origin)
  )
    throw new HttpError(503, 'Recovery requires the configured HTTPS address.')
  if (action === 'request' && kind !== 'temporary') {
    if (!configured(env)) throw new HttpError(503, 'Ask an administrator to configure recovery email.')
    if (!mailAddress(email)) throw new HttpError(400, 'Enter your work email.')
    await checkAttempts(env, req, 'recovery-request')
    const task = issue(env, email, kind).catch(() => console.warn('Recovery delivery unavailable'))
    if (ctx?.waitUntil) ctx.waitUntil(task)
    else await task
    return json({ ok: true })
  }
  const code = input.code
  if (
    action !== 'use' ||
    typeof code !== 'string' ||
    !(kind === 'temporary' ? /^[\w-]{8}$/ : /^[\w-]{43}$/).test(code)
  )
    throw invalid()
  await checkAttempts(env, req, 'recovery-' + kind)
  const state = await readWorkspace(env)
  if (!state) throw invalid()
  const temp = kind === 'temporary'
  const grant = await env.DB.prepare(
    'SELECT member_id,work,salt,verifier FROM recovery_grants WHERE kind=? AND ' +
      (temp ? 'work=?' : 'verifier=?') +
      ' AND claim IS NULL AND expires>?',
  )
    .bind(kind, temp ? email : await digest(code), Date.now())
    .first<{ member_id: string; work: string; salt: string; verifier: string }>()
  const verifier = temp ? await passphraseHash(code, grant?.salt ?? 'unknown') : await digest(code)
  const member = state.workspace.members.find(
    (m) => m.id === grant?.member_id && m.active && clean(m.email) === grant.work,
  )
  if (!grant || !member || grant.verifier !== verifier || (temp && member.role === 'admin')) throw invalid()
  const pass = input.passphrase
  if (
    kind !== 'signin' &&
    (typeof pass !== 'string' || pass.trim().length < 16 || pass.length > 512 || pass === code)
  )
    throw new HttpError(400, 'Choose a new password of 16 to 512 characters.')
  const token = newToken(),
    claim = await digest(token),
    salt = newToken()
  const hash = kind === 'signin' ? '' : await passphraseHash(pass as string, salt)
  const now = new Date().toISOString()
  const guard = 'EXISTS(SELECT 1 FROM recovery_grants WHERE member_id=? AND claim=?)'
  const id = member.id,
    work = grant.work
  const steps = [
    env.DB.prepare(
      'UPDATE recovery_grants SET claim=? WHERE member_id=? AND kind=? AND verifier=? AND work=? AND expires>? AND claim IS NULL AND credential=' +
        credential +
        ' AND EXISTS(SELECT 1 FROM workspace_state WHERE id=1 AND revision=?)',
    ).bind(claim, id, kind, verifier, work, Date.now(), id, state.revision),
    env.DB.prepare(
      'UPDATE member_invites SET revoked_at=? WHERE member_id=? AND used_at IS NULL AND ' + guard,
    ).bind(now, id, id, claim),
  ]
  if (kind !== 'signin')
    steps.push(
      env.DB.prepare(
        'INSERT OR REPLACE INTO member_credentials(member_id,member_email,salt,passphrase_hash) SELECT ?,?,?,? WHERE ' +
          guard,
      ).bind(id, work, salt, hash, id, claim),
      env.DB.prepare(
        'UPDATE member_sessions SET revoked_at=? WHERE member_id=? AND revoked_at IS NULL AND ' + guard,
      ).bind(now, id, id, claim),
      env.DB.prepare(
        'UPDATE member_mcp SET token_hash=NULL,issued_at=NULL,pending=NULL,version=? WHERE member_id=? AND ' +
          guard,
      ).bind(crypto.randomUUID(), id, id, claim),
      env.DB.prepare('UPDATE chat_bots SET token_hash=NULL WHERE owner_id=? AND ' + guard).bind(id, id, claim),
      env.DB.prepare('DELETE FROM recovery_grants WHERE member_id=? AND kind<>? AND ' + guard).bind(
        id,
        kind,
        id,
        claim,
      ),
    )
  steps.push(
    env.DB.prepare(
      'INSERT INTO member_sessions(token_hash,member_id,member_email,created_at,expires_at) SELECT ?,?,?,?,? WHERE ' +
        guard,
    ).bind(claim, id, work, now, new Date(Date.now() + 7 * 86400000).toISOString(), id, claim),
  )
  const [result] = await env.DB.batch(steps)
  if (!result.meta.changes) throw invalid()
  return sessionResponse(req, env, state, member, token)
}
