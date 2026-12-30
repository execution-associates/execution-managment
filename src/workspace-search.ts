import { checkoutLinkUsable, type Section, type Workspace } from './model'

type Shortcut =
  | 'operations'
  | 'reports'
  | 'import'
  | 'csv'
  | 'contact'
  | 'deal'
  | 'support'
  | 'marketplace'
  | 'website'
  | 'assistant'
  | 'voice'
type Result = { label: string; detail: string } & ({ section: Section; id?: string } | { overlay: Shortcut })

// Called with the server-scoped workspace. Do not request or cache a separate search index.
export function workspaceSearch(
  data: Workspace,
  query: string,
  can: (section: Section) => boolean,
  pages: { section: Section; label: string }[],
  reportsEnabled = false,
  operationsEnabled = false,
  financeEnabled = false,
) {
  const term = query.trim().toLowerCase()
  const matches = (...fields: string[]) => fields.some((value) => value.toLowerCase().includes(term))
  const results: Result[] = []
  function shortcut(result: Result, aliases: string) {
    if (matches(result.label, result.detail, aliases)) results.push(result)
  }
  if (term && can('Contacts'))
    shortcut(
      {
        section: 'Contacts',
        id: 'collections',
        label: 'Custom objects',
        detail: 'Records and relationships',
      },
      'collections fields schema',
    )
  if (term && can('Contacts'))
    shortcut({ overlay: 'contact', label: 'New contact', detail: 'Create a record' }, 'add person')
  if (term && can('Pipeline'))
    shortcut({ overlay: 'deal', label: 'New deal', detail: 'Create a deal' }, 'add opportunity')
  if (financeEnabled && term && can('Payments')) {
    for (const [id, label, aliases] of [
      ['home', 'Finance', 'accounting'],
      ['invoices', 'Invoices', 'receivables'],
      ['expenses', 'Expenses', 'receipts'],
      ['banking', 'Banking', 'reconcile csv'],
      ['journal', 'Journal', 'ledger accounts'],
      ['reports', 'Financial reports', 'profit loss balance sheet cash flow'],
    ])
      shortcut({ section: 'Payments', id: 'finance:' + id, label, detail: 'Books' }, aliases)
  }
  if (can('Settings')) {
    if (term)
      shortcut(
        {
          section: 'Settings',
          id: 'updates',
          label: 'Software updates',
          detail: 'GitHub setup, version and record counts',
        },
        'update upgrade release check compare backup github repository source code',
      )
    shortcut(
      { overlay: 'csv', label: 'Upload CSV', detail: 'Import a contact spreadsheet' },
      'upload csv tsv',
    )
    shortcut(
      { overlay: 'import', label: 'Import from CRM', detail: 'Plan a transfer with AI' },
      'migrate api import',
    )
    shortcut(
      { overlay: 'voice', label: 'Voice setup', detail: 'Phone and speech' },
      'voice agents twilio vonage',
    )
    shortcut({ overlay: 'support', label: 'Customer support', detail: 'Chatbot' }, 'chat bots')
    shortcut(
      { overlay: 'marketplace', label: 'Module marketplace', detail: 'Starter kits' },
      'modules industry kits' + (financeEnabled ? '' : ' accounting finance invoices'),
    )
    if (operationsEnabled)
      shortcut(
        { overlay: 'operations', label: 'Operations center', detail: 'Payment changes and quiet deals' },
        'pipeline bottlenecks operations center',
      )
    if (reportsEnabled)
      shortcut(
        { overlay: 'reports', label: 'Reporting studio', detail: 'Charts and calculations' },
        'dashboards reports tableau power bi looker',
      )
    shortcut(
      { overlay: 'website', label: 'Website', detail: 'Pages and visual editor' },
      'website builder edit pages design',
    )
    shortcut(
      { section: 'Settings', id: 'ai', label: 'Connect AI', detail: 'API keys and CLI' },
      'refuseless deepseek openrouter cheaperinference claude code codex sign in chatgpt',
    )
    shortcut({ overlay: 'assistant', label: 'AI studio', detail: 'Assistant' }, 'ai chat')
  }
  if (term && can('Files')) {
    shortcut({ section: 'Files', id: 'docx', label: 'New document', detail: 'Word · .docx' }, 'word document')
    shortcut(
      { section: 'Files', id: 'xlsx', label: 'New spreadsheet', detail: 'Excel · .xlsx' },
      'excel spreadsheet',
    )
  }
  for (const page of pages) {
    if (can(page.section) && matches(page.label)) results.push({ ...page, detail: 'Page' })
  }
  if (!term) return results

  if (can('Contacts')) {
    const digits = /^[+\d\s().-]+$/.test(term) ? term.replace(/\D/g, '') : ''
    for (const c of data.contacts) {
      const phone = matches(c.phone) || (digits && c.phone.replace(/\D/g, '').includes(digits))
      if (phone || matches(c.name, c.company, c.email, c.tags || ''))
        results.push({
          section: 'Contacts',
          id: c.id,
          label: c.name,
          detail: phone ? c.phone : matches(c.email) ? c.email : c.company || c.email || 'Contact',
        })
    }
  }
  if (can('Pipeline')) {
    for (const d of data.deals) {
      if (matches(d.title)) results.push({ section: 'Pipeline', id: d.id, label: d.title, detail: 'Deal' })
    }
  }
  if (can('Projects')) {
    const projects = new Map(data.projects.map((project) => [project.id, project.name]))
    for (const project of data.projects) {
      if (matches(project.name, project.description))
        results.push({
          section: 'Projects',
          id: project.id,
          label: project.name,
          detail: 'Project',
        })
    }
    for (const task of data.tasks) {
      const project = projects.get(task.projectId)
      if (project && matches(task.title))
        results.push({
          section: 'Projects',
          id: 'task:' + task.id,
          label: task.title,
          detail: (task.milestone ? 'Milestone' : 'Task') + ' · ' + project,
        })
    }
  }
  if (can('Files')) {
    for (const file of data.files) {
      if (matches(file.name))
        results.push({
          section: 'Files',
          id: file.id,
          label: file.name,
          detail: file.shared ? 'Shared file' : 'Private file',
        })
    }
  }
  if (can('Calendar')) {
    for (const event of data.events) {
      if (matches(event.title))
        results.push({ section: 'Calendar', id: event.id, label: event.title, detail: 'Event' })
    }
  }
  if (can('Payments')) {
    const deals = new Map(can('Pipeline') ? data.deals.map((d) => [d.id, d.title]) : [])
    for (const payment of data.payments) {
      const title = deals.get(payment.dealId) ?? ''
      const status =
        payment.status === 'pending' && payment.url && !checkoutLinkUsable(payment)
          ? 'expired'
          : payment.status
      const amount = '$' + payment.amount.toFixed(2)
      if (matches(title, status, payment.id, amount))
        results.push({
          section: 'Payments',
          id: payment.id,
          label: title || 'Payment',
          detail: [amount, status, payment.createdAt.slice(0, 10)].join(' · '),
        })
    }
  }
  return results
}

// go() remounts the screen for each visit, so this ref runs only on arrival.
export function searchDestination(active: boolean) {
  return active ? { tabIndex: -1, ref: focusResult, 'data-search-destination': true } : {}
}

function focusResult(node: HTMLElement | null) {
  if (!node) return
  node.focus({ preventScroll: true })
  node.scrollIntoView({ block: 'center', inline: 'nearest' })
}
