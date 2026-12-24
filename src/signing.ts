// Shared by the server, the team pages and the public signing page.
export type FieldKind = 'signature' | 'name' | 'title' | 'date'
export type SignStatus = 'draft' | 'sent' | 'finishing' | 'completed' | 'declined' | 'cancelled' | 'expired'
export interface SignField {
  id: string
  signerId: string
  kind: FieldKind
  page: number
  x: number
  y: number
  w: number
  h: number
}
export interface PageSize {
  w: number
  h: number
}
// Drawn signatures travel as pen strokes, never as an image file.
export type Mark = { kind: 'typed'; text: string } | { kind: 'drawn'; strokes: number[][] }
export interface FilledField extends Omit<SignField, 'signerId'> {
  text?: string
  mark?: Mark
}
export interface SignEvent {
  id: number
  signerId: string | null
  kind: string
  at: number
  ip: string
  agent: string
  detail: string
}
export interface TeamSigner {
  id: string
  name: string
  email: string
  viewedAt: number | null
  consentedAt: number | null
  signedAt: number | null
  declinedAt: number | null
  mail: '' | 'queued' | 'sending' | 'accepted' | 'failed' | 'uncertain' | 'skipped'
}
export interface SignSummary {
  id: string
  title: string
  status: SignStatus
  own: boolean
  shared: boolean
  createdAt: number
  sentAt: number | null
  expiresAt: number | null
  closedAt: number | null
  finalFileId: string | null
  signers: { name: string; signedAt: number | null }[]
}
export interface SignDetail extends Omit<SignSummary, 'signers'> {
  revision: string
  message: string
  ordered: boolean
  days: number
  contactId: string
  dealId: string
  sourceName: string
  sourceHash: string
  hash: string
  finalHash: string | null
  pages: PageSize[]
  notes: string[]
  signers: TeamSigner[]
  fields: SignField[]
  events: SignEvent[]
  blocker: string
}
export interface SignerView {
  state: 'sign' | 'waiting' | 'signed' | 'completed' | 'declined' | 'cancelled' | 'expired'
  title: string
  message: string
  company: string
  sender: { name: string; email: string }
  me: { name: string; email: string; consented: boolean }
  people: { name: string; signed: boolean }[]
  hash: string
  pages: PageSize[]
  fields: SignField[]
  filled: FilledField[]
  expiresAt: number | null
}

export const maxSigners = 10
export const maxFields = 200
export const maxPoints = 6000
export const fieldLabel: Record<FieldKind, string> = {
  signature: 'Signature',
  name: 'Name',
  title: 'Title',
  date: 'Date signed',
}
// Points on the printed page.
export const fieldSize: Record<FieldKind, PageSize> = {
  signature: { w: 160, h: 30 },
  name: { w: 150, h: 18 },
  title: { w: 150, h: 18 },
  date: { w: 110, h: 18 },
}
export const statusLabel: Record<SignStatus, string> = {
  draft: 'Draft',
  sent: 'Out for signature',
  finishing: 'Preparing final copy',
  completed: 'Completed',
  declined: 'Declined',
  cancelled: 'Cancelled',
  expired: 'Expired',
}
export const eventLabel: Record<string, string> = {
  created: 'Document prepared',
  sent: 'Sent for signature',
  emailed: 'Link emailed',
  reminded: 'Reminder emailed',
  opened: 'Opened the document',
  consented: 'Agreed to sign electronically',
  signed: 'Signed',
  declined: 'Declined to sign',
  cancelled: 'Cancelled by the sender',
  expired: 'Expired before everyone signed',
  completed: 'Completed',
}

export const consentVersion = '2026-12'
export const consentStatement =
  'I agree to use electronic records and signatures for this document, and I can open and save it on this device.'
export const signStatement =
  'By choosing Sign document, I adopt this signature and intend it to be my legally binding signature on this document.'
export const disclosure = (company: string, email: string) => [
  `${company} is asking you to receive and sign this document electronically instead of on paper. Your agreement covers this document and notices about it only.`,
  `You do not have to sign electronically. You can choose Decline, or ask ${email} for a paper copy at no charge and sign that instead.`,
  `You can withdraw your agreement at any time before you sign by choosing Decline or writing to ${email}. Withdrawing does not undo a signature you have already given.`,
  `You need a current web browser, a way to open PDF files and an email address you can use. If your email address changes, write to ${email}.`,
  'Download or print the document now if you want to keep it. Everyone who signs is emailed the completed copy.',
]

export function formatSignDate(at: number, timeZone: string) {
  const options = { year: 'numeric', month: 'long', day: 'numeric' } as const
  try {
    return new Intl.DateTimeFormat('en-US', { ...options, timeZone }).format(at)
  } catch {
    return new Intl.DateTimeFormat('en-US', { ...options, timeZone: 'UTC' }).format(at)
  }
}

export function validMark(value: unknown): Mark | null {
  if (!value || typeof value !== 'object') return null
  const mark = value as Record<string, unknown>
  if (mark.kind === 'typed') {
    const text = typeof mark.text === 'string' ? mark.text.trim() : ''
    return text && text.length <= 120 && !/[\u0000-\u001f\u007f]/.test(text) ? { kind: 'typed', text } : null
  }
  if (mark.kind !== 'drawn' || !Array.isArray(mark.strokes) || mark.strokes.length > 300) return null
  let points = 0
  for (const stroke of mark.strokes) {
    if (!Array.isArray(stroke) || stroke.length < 2 || stroke.length % 2) return null
    points += stroke.length / 2
    if (stroke.some((n) => typeof n !== 'number' || !Number.isFinite(n) || n < 0 || n > 2000)) return null
  }
  const strokes = mark.strokes as number[][]
  const [w, h] = bounds(strokes).slice(2)
  // A stray tap is not a signature.
  return points >= 4 && points <= maxPoints && Math.max(w, h) >= 20 ? { kind: 'drawn', strokes } : null
}
function bounds(strokes: number[][]) {
  let [x1, y1, x2, y2] = [Infinity, Infinity, -Infinity, -Infinity]
  for (const stroke of strokes)
    for (let i = 0; i < stroke.length; i += 2) {
      x1 = Math.min(x1, stroke[i])
      x2 = Math.max(x2, stroke[i])
      y1 = Math.min(y1, stroke[i + 1])
      y2 = Math.max(y2, stroke[i + 1])
    }
  return [x1, y1, x2 - x1, y2 - y1]
}
// Fits the ink inside a box and returns an SVG path with y pointing down.
export function markPath(strokes: number[][], width: number, height: number) {
  const pen = Math.max(0.8, height * 0.045)
  const [x, y, w, h] = bounds(strokes)
  const scale = Math.min((width - pen * 2) / Math.max(w, 1), (height - pen * 2) / Math.max(h, 1))
  const top = (height - h * scale) / 2
  const at = (stroke: number[], i: number) =>
    `${(pen + (stroke[i] - x) * scale).toFixed(2)} ${(top + (stroke[i + 1] - y) * scale).toFixed(2)}`
  const path = strokes
    .map((stroke) => {
      let d = 'M' + at(stroke, 0)
      if (stroke.length === 2) return d + 'L' + at([stroke[0] + 1, stroke[1]], 0)
      // Curves through the midpoints keep a quick signature from looking angular.
      for (let i = 2; i < stroke.length - 2; i += 2) {
        const middle = [(stroke[i] + stroke[i + 2]) / 2, (stroke[i + 1] + stroke[i + 3]) / 2]
        d += `Q${at(stroke, i)} ${at(middle, 0)}`
      }
      return d + 'L' + at(stroke, stroke.length - 2)
    })
    .join('')
  return { path, pen }
}
