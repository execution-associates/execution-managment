// Shared chat types and text rules. Nothing here may depend on a host, the DOM or React.
export type ConversationKind = 'channel' | 'private' | 'dm' | 'record'
export type NotifyLevel = 'default' | 'all' | 'mentions' | 'none'
export const recordKinds = ['contact', 'deal', 'project', 'task', 'file'] as const
export type RecordKind = (typeof recordKinds)[number]
export interface Card {
  title: string
  detail: string
}
export interface Conversation {
  record?: { kind: RecordKind; id: string }
  id: string
  kind: ConversationKind
  name: string
  topic: string
  everyone: boolean
  archived: boolean
  joined: boolean
  notify: NotifyLevel
  createdBy: string
  members: string[]
  unread: number
  mentions: number
  readSeq: number
  lastSeq: number
}
export interface ChatFile {
  id: string
  name: string
  type: string
  size: number
}
export interface ChatMessage {
  id: string
  seq: number
  conversationId: string
  parentId?: string
  inChannel: boolean
  author: { kind: 'member' | 'bot'; id: string; name: string }
  viaAi?: true
  body: string
  createdAt: number
  editedAt?: number
  deleted?: true
  reactions: { emoji: string; members: string[] }[]
  files: ChatFile[]
  thread?: { replies: number; lastAt: number; people: string[] }
}
export interface ThreadSummary {
  root: ChatMessage
  unread: number
}
export interface ChatSync {
  // The workspace revision. A browser with an older copy reloads names, projects and tasks.
  revision: number
  bots: { id: string; name: string; ownerId: string }[]
  cursor: number
  conversations: Conversation[]
  threadUnread: number
  changed: ChatMessage[]
  // Too much happened, or the change list no longer reaches back that far. Reload open conversations.
  reset: boolean
}
// What can be switched off for one bot. The names match the groups of the CRM's AI tools.
export const botGroups = [
  'Contacts',
  'Sales',
  'Projects',
  'Calendar',
  'Files',
  'Inbox',
  'Finance',
  'Payments',
  'Automations',
  'Social',
  'Integrations',
  'Website',
  'Team',
  'Analytics',
]
export const limits = {
  body: 12_000,
  files: 10,
  fileBytes: 20 * 1024 * 1024,
  name: 60,
  topic: 250,
  people: 20,
  page: 50,
} as const
export const quickEmoji = [
  '👍',
  '✅',
  '🎉',
  '❤️',
  '😂',
  '👀',
  '🙏',
  '🚀',
  '🔥',
  '👏',
  '😮',
  '😢',
  '🤔',
  '💯',
  '➕',
  '👋',
]

const mention = /<(?:@([\w.-]{1,100})|(!channel))>/g
export function mentionsIn(body: string) {
  const people = new Set<string>()
  let everyone = false
  for (const [, id, all] of withoutCode(body).matchAll(mention)) {
    if (all) everyone = true
    else people.add(id)
  }
  return { people: [...people], everyone }
}
// Mentions inside code are shown as typed and never notify anyone.
function withoutCode(body: string) {
  return body.replace(/```[\s\S]*?(?:```|$)|`[^`\n]+`/g, ' ')
}

// Messages carry only a record's kind and ID, so quoting one never reveals its name to someone without access.
const reference = /<((?:contact|deal|project|task|file):[\w.-]{1,100})>/g
export function parseRef(ref: string) {
  const match = /^(contact|deal|project|task|file):([\w.-]{1,100})$/.exec(ref)
  return match ? { kind: match[1] as RecordKind, id: match[2] } : null
}
export function splitRefs(body: string) {
  const refs = [...body.matchAll(reference)].map((m) => m[1])
  return { text: body.replace(reference, '').trim(), refs }
}
export const joinRefs = (text: string, refs: string[]) =>
  [text, refs.map((ref) => '<' + ref + '>').join(' ')].filter(Boolean).join('\n')

type Person = { id: string; name: string }
const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
// People type names. Messages store IDs, so renaming a person never breaks an old mention.
export function encodeMentions(text: string, people: Person[]) {
  const named = people.filter((p) => p.name.trim()).sort((a, b) => b.name.length - a.name.length)
  const byName = new Map<string, string>()
  for (const p of named) if (!byName.has(p.name.toLowerCase())) byName.set(p.name.toLowerCase(), p.id)
  const names = ['channel', ...named.map((p) => escaped(p.name))]
  const pattern = new RegExp('(^|[^\\w@])@(' + names.join('|') + ')(?![\\w])', 'gi')
  return text
    .split(/(```[\s\S]*?(?:```|$)|`[^`\n]+`)/)
    .map((part, i) =>
      i % 2
        ? part
        : part.replace(pattern, (whole, before: string, name: string) => {
            const id = byName.get(name.toLowerCase())
            if (id) return before + '<@' + id + '>'
            return name.toLowerCase() === 'channel' ? before + '<!channel>' : whole
          }),
    )
    .join('')
}
export function decodeMentions(body: string, name: (id: string) => string) {
  return body.replace(mention, (_, id?: string) => '@' + (id ? name(id) : 'channel'))
}

export type Inline =
  | { type: 'text' | 'code' | 'bold' | 'italic' | 'strike'; text: string }
  | { type: 'link'; text: string; href: string }
  | { type: 'mention'; id: string }
  | { type: 'everyone' }
  | { type: 'record'; ref: string }
export type Block =
  | { type: 'code'; text: string }
  | { type: 'quote' | 'text'; lines: Inline[][] }
  | { type: 'list'; ordered: boolean; items: Inline[][] }

const inline =
  /`([^`\n]+)`|<@([\w.-]{1,100})>|(<!channel>)|<((?:contact|deal|project|task|file):[\w.-]{1,100})>|(https?:\/\/[^\s<>"`]+)|\*\*([^*\n]+)\*\*|(?<![\w*])\*([^\s*](?:[^*\n]*[^\s*])?)\*(?![\w*])|(?<!\w)_([^\s_](?:[^_\n]*[^\s_])?)_(?!\w)|~~?([^~\n]+)~~?/g
export function parseInline(text: string): Inline[] {
  const out: Inline[] = []
  const plain = (value: string) => {
    const last = out.at(-1)
    if (last?.type === 'text') last.text += value
    else if (value) out.push({ type: 'text', text: value })
  }
  let at = 0
  for (const match of text.matchAll(inline)) {
    plain(text.slice(at, match.index))
    at = match.index + match[0].length
    const [, code, person, everyone, record, url, bold, single, italic, strike] = match
    if (code) out.push({ type: 'code', text: code })
    else if (person) out.push({ type: 'mention', id: person })
    else if (everyone) out.push({ type: 'everyone' })
    else if (record) out.push({ type: 'record', ref: record })
    else if (url) {
      // Leave punctuation that ends the sentence outside the link.
      let href = url.replace(/[.,!?;:'")\]]+$/, '')
      if (href.includes('(') && url[href.length] === ')') href += ')'
      if (URL.canParse(href)) out.push({ type: 'link', text: href, href })
      else plain(href)
      plain(url.slice(href.length))
    } else if (bold || single) out.push({ type: 'bold', text: bold || single })
    else if (italic) out.push({ type: 'italic', text: italic })
    else if (strike) out.push({ type: 'strike', text: strike })
  }
  plain(text.slice(at))
  return out
}
export function parseBody(body: string): Block[] {
  const blocks: Block[] = []
  body.split(/```(?:[\w+-]*\n)?([\s\S]*?)(?:```|$)/).forEach((part, i) => {
    if (i % 2) {
      if (part.trim()) blocks.push({ type: 'code', text: part.replace(/\n$/, '') })
      return
    }
    const text = part.replace(/^\n+|\n+$/g, '')
    if (!text) return
    for (const line of text.split('\n')) {
      const last = blocks.at(-1)
      const item = /^\s*(?:([-•*])|\d{1,3}[.)])\s+(.*)$/.exec(line)
      const quote = /^>\s?(.*)$/.exec(line)
      if (item) {
        const ordered = !item[1]
        if (last?.type === 'list' && last.ordered === ordered) last.items.push(parseInline(item[2]))
        else blocks.push({ type: 'list', ordered, items: [parseInline(item[2])] })
      } else {
        const type = quote ? 'quote' : 'text'
        const content = parseInline(quote ? quote[1] : line)
        if (last?.type === type) last.lines.push(content)
        else blocks.push({ type, lines: [content] })
      }
    }
  })
  return blocks
}
export function channelName(value: string) {
  return value
    .trim()
    .replace(/^#+/, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}_-]+/gu, '-')
    .replace(/^-+|-+$/g, '')
}
