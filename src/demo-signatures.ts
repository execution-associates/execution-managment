import type { SignDetail, SignEvent, SignSummary, TeamSigner } from './signing'

// Made-up records for the browser-only sample. Nothing here is sent or stored.
const day = 86400_000
export function demoSignatures(now = Date.now()): SignDetail[] {
  const hash = (seed: string) =>
    Array.from({ length: 64 }, (_, i) => ((i * 7 + seed.charCodeAt(i % seed.length)) % 16).toString(16)).join(
      '',
    )
  const person = (
    id: string,
    name: string,
    email: string,
    sent: number,
    signed: number | null,
  ): TeamSigner => ({
    id,
    name,
    email,
    viewedAt: signed ? signed - 600_000 : null,
    consentedAt: signed ? signed - 540_000 : null,
    signedAt: signed,
    declinedAt: null,
    mail: sent ? 'accepted' : '',
  })
  const build = (id: string, title: string, sentAt: number, signers: TeamSigner[]): SignDetail => {
    const complete = signers.every((s) => s.signedAt)
    const events: Omit<SignEvent, 'id'>[] = [
      {
        signerId: null,
        kind: 'created',
        at: sentAt - 900_000,
        ip: '',
        agent: '',
        detail: 'From ' + title + '.docx',
      },
      { signerId: null, kind: 'sent', at: sentAt, ip: '', agent: '', detail: 'By Alex Morgan' },
      ...signers.flatMap((s) => [
        { signerId: s.id, kind: 'emailed', at: sentAt + 2000, ip: '', agent: '', detail: '' },
        ...(s.signedAt
          ? (['opened', 'consented', 'signed'] as const).map((kind, i) => ({
              signerId: s.id,
              kind,
              at: [s.viewedAt, s.consentedAt, s.signedAt][i]!,
              ip: '203.0.113.' + (20 + s.name.length),
              agent: 'Sample browser',
              detail: '',
            }))
          : []),
      ]),
    ]
    const closedAt = complete ? Math.max(...signers.map((s) => s.signedAt!)) : null
    if (closedAt)
      events.push({ signerId: null, kind: 'completed', at: closedAt + 3000, ip: '', agent: '', detail: '' })
    return {
      id,
      title,
      status: complete ? 'completed' : 'sent',
      own: true,
      shared: true,
      createdAt: sentAt - 900_000,
      sentAt,
      expiresAt: sentAt + 14 * day,
      closedAt,
      finalFileId: null,
      revision: '',
      message: '',
      ordered: false,
      days: 14,
      contactId: '',
      dealId: '',
      sourceName: title + '.docx',
      sourceHash: hash('source' + id),
      hash: hash(id),
      finalHash: complete ? hash('final' + id) : null,
      pages: [],
      notes: [],
      signers,
      fields: [],
      blocker: 'Sending is switched off in the sample workspace.',
      events: events.sort((a, b) => a.at - b.at).map((e, i) => ({ ...e, id: i + 1 })),
    }
  }
  return [
    build('sample-sign-1', 'Northline Studio services agreement', now - day, [
      person('s1', 'Maya Brooks', 'maya@northline.example', 1, null),
      person('s2', 'Alex Morgan', 'alex@example.com', 1, now - day / 2),
    ]),
    build('sample-sign-2', 'Meridian Labs mutual NDA', now - 6 * day, [
      person('s3', 'Julian Park', 'julian@meridian.example', 1, now - 5 * day),
      person('s4', 'Alex Morgan', 'alex@example.com', 1, now - 5.5 * day),
    ]),
  ]
}
export const demoSummaries = (): SignSummary[] => demoSignatures()
