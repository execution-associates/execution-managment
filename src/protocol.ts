import { Schema as S } from 'effect'
import { Contact, Deal, Message, Payment, Revision, Workspace } from './model'

export const Failure = S.Struct({ error: S.String })
export const AuthProviders = S.Struct({ cloudflare: S.Boolean })
export const Login = S.Struct({
  token: S.optional(S.String),
  setupPassword: S.optional(S.String),
  email: S.optional(S.String),
  passphrase: S.optional(S.String),
})
export const WorkspaceUpdate = S.Struct({ revision: Revision, workspace: Workspace })
export const ContactSaved = S.Struct({ contact: Contact })
export const DealSaved = S.Struct({ deal: Deal })
export const ContactWrite = S.Struct({ ...ContactSaved.fields, original: S.optional(S.NullOr(Contact)) })
export const DealWrite = S.Struct({ ...DealSaved.fields, original: S.optional(S.NullOr(Deal)) })
export const ContactPage = S.Struct({ contacts: S.mutable(S.Array(Contact)), total: S.Int })
export const DealPage = S.Struct({
  ...ContactPage.fields,
  deals: S.mutable(S.Array(Deal)),
  value: S.Finite,
})
export const DealDetail = S.Struct({ deal: Deal, contact: S.optional(Contact) })
export const ContactDetail = S.Struct({
  contact: Contact,
  deals: S.mutable(S.Array(Deal)),
  payments: S.mutable(S.Array(Payment)),
  messages: S.mutable(S.Array(Message)),
  activity: S.mutable(S.Array(S.Struct({ at: S.String, kind: S.String, text: S.String }))),
})
