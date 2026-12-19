import { Effect } from 'effect'
import { mailboxMessage } from './mailbox'
import * as Fx from './effects'
import {
  ContactWrite,
  DealWrite,
  type ContactDetail,
  type DealDetail,
  type DealPage,
  type ContactPage,
  type DealSaved,
  type ContactSaved,
} from '../src/protocol'
import type { Message, Contact, Deal } from '../src/model'
import { canAccess, mergeScopedWorkspace, scopeWorkspace, validateWorkspace } from './access'
import { HttpError, isObject, json } from './http'
import { writeWorkspaceEffect, type AuthContext, type Env } from './platform'
import { addRecords, contactForEmail, contactPage, dealPage, lookup, phoneKey } from './records'

function requireItem<T>(row: T | undefined) {
  if (!row) throw new HttpError(404, 'Record unavailable.')
  return row
}
const invalid = () => new HttpError(400, 'Check the record and try again.')
const stale = () => new HttpError(409, 'This record changed. Reload before saving your edits.')
const owns = (auth: AuthContext, deal: Deal) =>
  auth.member.role !== 'member' || deal.ownerId === auth.member.id

function timeline(env: Env, auth: AuthContext, contact: Contact) {
  return Effect.gen(function* () {
    const { member, state } = auth
    const can = (area: Parameters<typeof canAccess>[1]) => canAccess(member, area)
    const deals =
      can('Pipeline') || can('Payments')
        ? (yield* dealPage(env, member, '', '', 0, 100, contact.id)).deals
        : []
    const payments = can('Payments')
      ? state.workspace.payments.filter(
          (payment) =>
            (member.role !== 'member' && payment.contactId === contact.id) ||
            deals.some((d) => d.id === payment.dealId),
        )
      : []
    const messages: Message[] = []
    if (can('Inbox') && (contact.email || contact.phone)) {
      const phone = phoneKey(contact.phone),
        email = contact.email.toLowerCase().trim()
      const other =
        "CASE WHEN sent=1 THEN json_extract(message,'$.to') ELSE json_extract(message,'$.from') END"
      const list = yield* Fx.query(() =>
        env.DB.prepare(
          "SELECT message,is_read FROM mailbox WHERE member_id=? AND ((?<>'' AND lower(" +
            other +
            ")=?) OR (?<>'' AND replace(" +
            other +
            ",'+','')=?)) ORDER BY position DESC LIMIT 50",
        )
          .bind(member.id, email, email, phone, phone)
          .all<{ message: string; is_read: number }>(),
      )
      for (const row of list.results) messages.push(yield* Fx.validate(mailboxMessage, row))
    }
    const activity: { at: string; kind: string; text: string }[] = []
    if (member.role === 'admin') {
      const events = yield* Fx.query(() =>
        env.DB.prepare(
          "SELECT at,kind,text FROM crm_activity WHERE contact_id=? UNION ALL SELECT created_at,'website',substr(notes,1,1200) FROM website_submissions WHERE contact_id=? ORDER BY 1 DESC LIMIT 100",
        )
          .bind(contact.id, contact.id)
          .all<{ at: string; kind: string; text: string }>(),
      )
      activity.push(...events.results)
    }
    return {
      contact,
      deals: can('Pipeline') ? deals : [],
      payments,
      messages,
      activity,
    } satisfies typeof ContactDetail.Type
  })
}
export function crmRoute(
  request: Request,
  env: Env,
  auth: AuthContext,
  kind: 'contacts' | 'deals',
  id?: string,
) {
  return Effect.gen(function* () {
    const { member, state } = auth
    const contacts = kind === 'contacts'
    if (!canAccess(member, contacts ? 'Contacts' : 'Pipeline'))
      return yield* new HttpError(403, 'Missing module access.')
    const ws = state.workspace
    if (request.method === 'GET') {
      if (id) {
        if (contacts) {
          yield* addRecords(env, ws, [id])
          return json(
            yield* timeline(
              env,
              auth,
              yield* Fx.validate(
                requireItem,
                ws.contacts.find((c) => c.id === id),
              ),
            ),
          )
        }
        yield* addRecords(env, ws, [], [id])
        const deal = yield* Fx.validate(
          requireItem,
          ws.deals.find((d) => d.id === id && owns(auth, d)),
        )
        return json({
          deal,
          contact: canAccess(member, 'Contacts')
            ? (yield* lookup(env, 'contacts', [deal.contactId]))[0]
            : undefined,
        } satisfies typeof DealDetail.Type)
      }
      const params = new URL(request.url).searchParams
      const q = (params.get('q') || '').trim().slice(0, 200)
      const offset = Math.max(0, Math.min(10000000, Math.floor(Number(params.get('offset')) || 0)))
      const limit = Math.max(1, Math.min(100, Math.floor(Number(params.get('limit')) || 50)))
      if (contacts) return json((yield* contactPage(env, q, offset, limit)) satisfies typeof ContactPage.Type)
      const page = yield* dealPage(
        env,
        member,
        params.get('stageId') || '',
        q,
        offset,
        limit,
        params.get('contactId') || '',
      )
      return json({
        ...page,
        contacts: canAccess(member, 'Contacts')
          ? yield* lookup(
              env,
              'contacts',
              page.deals.map((d) => d.contactId),
            )
          : [],
      } satisfies typeof DealPage.Type)
    }
    if (request.method !== 'POST' || id) return yield* new HttpError(405, 'Use GET or POST.')
    const input = contacts
      ? yield* Fx.body(ContactWrite, request, 300000)
      : yield* Fx.body(DealWrite, request, 300000)
    const row = 'contact' in input ? input.contact : input.deal
    yield* addRecords(
      env,
      ws,
      'contact' in input ? [row.id] : [input.deal.contactId],
      contacts ? [] : [row.id],
    )
    const original = ws[kind].find((item) => item.id === row.id)
    if (original && 'ownerId' in original && !owns(auth, original))
      return yield* new HttpError(404, 'Record unavailable.')
    if (original ? !same(original, input.original) : input.original != null) return yield* stale()
    const visible = scopeWorkspace(ws, member)
    const incoming = yield* Fx.validate(validateWorkspace, {
      ...visible,
      [kind]: [...visible[kind].filter((item) => item.id !== row.id), row],
    })
    if ('contact' in input) {
      const c = input.contact
      if (!c.name.trim()) return yield* invalid()
      if (
        c.email &&
        c.email.trim().toLowerCase() !==
          (original && 'email' in original ? original.email.trim().toLowerCase() : undefined)
      ) {
        const existing = yield* contactForEmail(env, c.email)
        if (existing && existing.id !== c.id)
          return yield* new HttpError(409, 'A contact already uses this email. Open that contact to edit it.')
      }
    } else {
      const d = input.deal
      if (!d.title.trim() || !ws.members.some((m) => m.id === d.ownerId && m.active)) return yield* invalid()
    }
    const next = yield* Fx.validate(mergeScopedWorkspace, ws, incoming, member)
    if (
      !(yield* writeWorkspaceEffect(state, next, { sessionHash: auth.sessionHash }).pipe(
        Effect.provideService(Fx.Bindings, env),
      ))
    )
      return yield* stale()
    return json(
      'contact' in input
        ? ({ contact: input.contact } satisfies typeof ContactSaved.Type)
        : ({ deal: input.deal } satisfies typeof DealSaved.Type),
    )
  })
}
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (!isObject(a) || !isObject(b)) return false
  return (
    Object.keys(a).length === Object.keys(b).length &&
    Object.keys(a).every((k) => Object.hasOwn(b, k) && same(a[k], b[k]))
  )
}
