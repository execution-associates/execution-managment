import type { CrmAction } from '../src/assistant-crm'
import { emptyFilters } from '../src/contact-filters'
import { reviewScheduledCampaign } from './campaigns'
import { createContactList } from './contact-lists'
import { HttpError, json } from './http'
import { saveMailDraft } from './mail-drafts'
import { sessionWriteCondition, type AuthContext, type Env } from './platform'

export async function applyCrmAction(
  env: Env,
  auth: AuthContext,
  action: CrmAction,
  confirmationId: unknown,
) {
  const guard = sessionWriteCondition(auth)
  if (action.type === 'contactList') {
    const filters = action.kind === 'empty' ? emptyFilters : { ...action.filters, list: '' }
    const id = await createContactList(env, auth, { name: action.name, kind: action.kind, filters }, guard)
    return json({ id })
  }
  if (
    typeof confirmationId !== 'string' ||
    !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(confirmationId)
  )
    throw new HttpError(400, 'Review the proposal again before saving.')
  if (action.type === 'mailDraft') {
    await saveMailDraft(
      env,
      auth,
      confirmationId,
      { to: action.to ?? '', subject: action.subject, body: action.body },
      guard,
    )
    return json({ id: confirmationId })
  }
  const list = await env.DB.prepare('SELECT id FROM crm_contact_lists WHERE name=?')
    .bind(action.listName)
    .first<{ id: string }>()
  if (!list) throw new HttpError(404, 'Choose an existing saved contact list by its exact name.')
  return reviewScheduledCampaign(
    env,
    auth,
    {
      name: action.name,
      filters: { ...emptyFilters, list: list.id },
      start: Date.parse(action.start),
      provider: action.provider,
      steps: action.steps,
    },
    confirmationId,
  )
}
