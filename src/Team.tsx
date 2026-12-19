import McpAccess from './McpAccess'
import { hostedDemo } from './AIConnections'
import { useEffect, useState, type FormEvent } from 'react'
import {
  Ellipsis,
  HardDrive,
  KeyRound,
  Mail,
  Pencil,
  Search,
  Shield,
  UserRoundPlus,
  Users,
} from 'lucide-react'
import { agentKeys, agentRights, hasStudio } from './agent-permissions'
import { newId, type Member, type PageProps, type Role, type Section } from './model'
import { api, Avatar, CopyButton, Modal, PageHeader, sections } from './ui'
import './modules/work.css'

interface Invitation {
  id: string
  memberId: string
  createdAt: string
  expiresAt: string
  usedAt?: string | null
  revokedAt?: string | null
}

interface InvitationResult {
  id: string
  token: string
  expiresAt: string
}

const primaryAdminId = 'administrator'
const roles: Record<Role, string> = { admin: 'Administrator', manager: 'Manager', member: 'Member' }
const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' })
const grantableSections: Section[] = sections.filter(
  (section) => section !== 'Team' && section !== 'Settings',
)
const memberSections: Section[] = ['Overview', 'Inbox', 'Calendar', 'Contacts', 'Projects', 'Files']
const managerSections: Section[] = [...memberSections, 'Pipeline', 'Social', 'Workflows', 'Payments']

function roleAccess(role: Role) {
  return role === 'admin' ? [...sections] : role === 'manager' ? [...managerSections] : [...memberSections]
}

function pending(invitation?: Invitation) {
  return (
    !!invitation &&
    !invitation.usedAt &&
    !invitation.revokedAt &&
    Date.parse(invitation.expiresAt) > Date.now()
  )
}

function inviteStatus(invitation?: Invitation) {
  if (!invitation) return ''
  if (invitation.usedAt) return 'Invite accepted'
  if (invitation.revokedAt) return 'Invite revoked'
  return pending(invitation) ? 'Invite pending' : 'Invite expired'
}

function newMember(): Member {
  return {
    id: newId(),
    name: '',
    email: '',
    role: 'member',
    access: roleAccess('member'),
    quotaGB: 5,
    active: true,
  }
}

type ConfirmAction =
  { type: 'suspend' | 'sessions'; member: Member } | { type: 'invite'; member: Member; invite: Invitation }

export default function Team({ data, me, save, notify, demo }: PageProps) {
  const [mcp, setMcp] = useState(false)
  const [query, setQuery] = useState('')
  const [draft, setDraft] = useState<Member | null>(null)
  const [invites, setInvites] = useState<Invitation[]>([])
  const [newInvite, setNewInvite] = useState<{ member: Member; url: string; expiresAt: string } | null>(null)
  const [confirm, setConfirm] = useState<ConfirmAction | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (demo || me.role !== 'admin' || busy) return
    let current = true
    void api<{ invites: Invitation[] }>('invites')
      .then((result) => {
        if (current) setInvites(result.invites)
      })
      .catch(() => {
        if (current) setError('Invite activity could not be loaded. Refresh the page to try again.')
      })
    return () => {
      current = false
    }
  }, [busy, data, demo, me.role])

  if (me.role !== 'admin') {
    return (
      <div className="work-page">
        <PageHeader title="Team" />
        <div className="work-panel work-empty">
          <Shield size={23} />
          <strong>Administrator access required</strong>
        </div>
      </div>
    )
  }

  const normalized = query.trim().toLowerCase()
  const members = data.members.filter((member) =>
    [member.name, member.email, roles[member.role]].some((value) => value.toLowerCase().includes(normalized)),
  )
  const editing = !!draft && data.members.some((member) => member.id === draft.id)

  async function issue(member: Member) {
    const now = new Date()
    const response = demo
      ? { id: newId(), token: '', expiresAt: new Date(now.getTime() + 72 * 60 * 60 * 1000).toISOString() }
      : await api<InvitationResult>('invites', { memberId: member.id })
    const created: Invitation = {
      id: response.id,
      memberId: member.id,
      createdAt: now.toISOString(),
      expiresAt: response.expiresAt,
    }
    setInvites((previous) => [
      created,
      ...previous.map((invite) =>
        invite.memberId === member.id && pending(invite)
          ? { ...invite, revokedAt: created.createdAt }
          : invite,
      ),
    ])
    const url = response.token
      ? new URL('/#invite=' + encodeURIComponent(response.token), window.location.origin).toString()
      : ''
    setNewInvite({ member, url, expiresAt: response.expiresAt })
  }

  async function issueInvite(member: Member) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await issue(member)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The invitation could not be created.')
    } finally {
      setBusy(false)
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!draft || busy) return
    const fields = new FormData(event.currentTarget)
    const name = String(fields.get('name') ?? '').trim()
    const email = String(fields.get('email') ?? '')
      .trim()
      .toLowerCase()
    const quotaGB = Number(fields.get('quotaGB'))
    if (!name || !Number.isFinite(quotaGB) || quotaGB < 0) {
      setError('Enter a name and a storage quota of zero GiB or more.')
      return
    }
    if (
      email &&
      data.members.some((member) => member.id !== draft.id && member.email.trim().toLowerCase() === email)
    ) {
      setError('A member already uses this email address.')
      return
    }
    const access =
      draft.role === 'admin'
        ? roleAccess('admin')
        : draft.access.filter((section) => grantableSections.includes(section))
    const next = {
      ...draft,
      name,
      email,
      quotaGB,
      access,
      agentAccess: draft.agentAccess?.filter(
        (key) =>
          key !== 'activate' ||
          (draft.role === 'member' && draft.agentAccess?.includes('email') && access.includes('Workflows')),
      ),
    }
    setError('')
    setBusy(true)
    try {
      const updated = editing
        ? data.members.map((member) => (member.id === next.id ? next : member))
        : [...data.members, next]
      if (await save({ members: updated }, editing ? 'Member updated' : 'Member added')) {
        setDraft(null)
        setQuery('')
        if (!editing) await issue(next)
      }
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The invitation could not be created.')
    } finally {
      setBusy(false)
    }
  }

  async function changeActive(member: Member, active: boolean) {
    return save(
      { members: data.members.map((item) => (item.id === member.id ? { ...item, active } : item)) },
      active ? 'Access restored' : 'Access suspended',
    )
  }

  async function restore(member: Member) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await changeActive(member, true)
    } finally {
      setBusy(false)
    }
  }

  async function runConfirmation() {
    if (!confirm || busy) return
    setBusy(true)
    setError('')
    try {
      if (confirm.type === 'suspend') {
        if (!(await changeActive(confirm.member, false))) return
      } else if (confirm.type === 'sessions') {
        if (!demo)
          await api('members/' + encodeURIComponent(confirm.member.id) + '/sessions', undefined, 'DELETE')
        notify(demo ? 'Session revocation simulated' : 'Sessions revoked')
      } else if (confirm.type === 'invite') {
        if (!demo) await api('invites/' + encodeURIComponent(confirm.invite.id), undefined, 'DELETE')
        setInvites((previous) =>
          previous.map((invite) =>
            invite.id === confirm.invite.id ? { ...invite, revokedAt: new Date().toISOString() } : invite,
          ),
        )
        notify('Invite revoked')
      }
      setConfirm(null)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The action could not be completed.')
    } finally {
      setBusy(false)
    }
  }

  function edit(member: Member) {
    setError('')
    setDraft(member)
  }

  function request(action: ConfirmAction) {
    setError('')
    setConfirm(action)
  }

  const confirmationTitle =
    confirm?.type === 'suspend'
      ? 'Suspend access'
      : confirm?.type === 'sessions'
        ? 'Revoke sessions'
        : 'Revoke invite'

  return (
    <div className="work-page">
      <PageHeader
        title="Team"
        description="Onboard employees and manage workspace access."
        actions={
          <div className="work-inline work-inline-wrap">
            {!demo && !hostedDemo && (
              <button className="btn" onClick={() => setMcp(true)}>
                MCP access
              </button>
            )}
            <button className="btn primary" disabled={busy} onClick={() => edit(newMember())}>
              <UserRoundPlus size={16} /> Add member
            </button>
          </div>
        }
      />
      {mcp && <McpAccess members={data.members} me={me} close={() => setMcp(false)} />}

      {error && !draft && !confirm && (
        <p className="work-error" role="alert">
          {error}
        </p>
      )}
      <div className="work-toolbar">
        <label className="work-search">
          <Search size={15} aria-hidden="true" />
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            aria-label="Search team"
            placeholder="Search team"
          />
        </label>
        <span className="work-small work-muted">
          {members.length} {members.length === 1 ? 'member' : 'members'}
        </span>
      </div>

      <section className="work-panel work-team-list" aria-label="Team members">
        {members.length ? (
          members.map((member) => {
            const primary = member.id === primaryAdminId
            const invitation = invites.find((item) => item.memberId === member.id)
            const canInvite = member.active && !!member.email && !primary
            return (
              <article className="work-team-member" key={member.id} aria-label={member.name}>
                <div className="work-team-identity">
                  <Avatar name={member.name} />
                  <div>
                    <h2>
                      {member.name}
                      {member.id === me.id && <span className="work-muted work-micro"> · You</span>}
                    </h2>
                    {member.email && <p className="work-muted work-small work-prewrap">{member.email}</p>}
                  </div>
                </div>
                <div className="work-team-access">
                  <div className="work-inline work-inline-wrap">
                    <span
                      className="work-badge"
                      data-tone={
                        member.role === 'admin' ? 'brass' : member.role === 'manager' ? 'blue' : undefined
                      }
                    >
                      {roles[member.role]}
                    </span>
                    <span className="work-badge" data-tone={member.active ? 'green' : 'red'}>
                      {member.active ? 'Active' : 'Suspended'}
                    </span>
                    {invitation && <span className="work-badge">{inviteStatus(invitation)}</span>}
                  </div>
                  <span className="work-small work-muted work-inline">
                    <HardDrive size={13} aria-hidden="true" /> {member.quotaGB.toLocaleString()} GiB ·{' '}
                    {member.role === 'admin'
                      ? 'All modules'
                      : member.access.filter((section) => grantableSections.includes(section)).length +
                        ' modules'}
                    {member.role !== 'admin' && hasStudio(member) && (
                      <span className="work-badge" data-tone="blue">
                        AI chat
                      </span>
                    )}
                  </span>
                </div>
                <div className="work-inline work-inline-wrap work-team-actions">
                  {canInvite && (
                    <button className="work-button" disabled={busy} onClick={() => void issueInvite(member)}>
                      <KeyRound size={14} /> {invitation ? 'Reissue invite' : 'Create invite'}
                    </button>
                  )}
                  <button
                    className="work-icon-button"
                    onClick={() => edit(member)}
                    disabled={busy}
                    aria-label={'Edit ' + member.name}
                  >
                    <Pencil size={15} />
                  </button>
                  <details className="work-team-options">
                    <summary
                      className="work-icon-button"
                      title="More actions"
                      aria-label={'More actions for ' + member.name}
                    >
                      <Ellipsis size={16} aria-hidden="true" />
                    </summary>
                    <div className="work-team-option-menu">
                      {member.active ? (
                        !primary && (
                          <button
                            className="work-text-button"
                            disabled={busy}
                            onClick={() => request({ type: 'suspend', member })}
                          >
                            Suspend access
                          </button>
                        )
                      ) : (
                        <button
                          className="work-text-button"
                          disabled={busy}
                          onClick={() => void restore(member)}
                        >
                          Restore access
                        </button>
                      )}
                      <button
                        className="work-text-button"
                        disabled={busy}
                        onClick={() => request({ type: 'sessions', member })}
                      >
                        Revoke sessions
                      </button>
                      {invitation && pending(invitation) && (
                        <button
                          className="work-text-button"
                          disabled={busy}
                          onClick={() => request({ type: 'invite', member, invite: invitation })}
                        >
                          Revoke invite
                        </button>
                      )}
                    </div>
                  </details>
                </div>
              </article>
            )
          })
        ) : (
          <div className="work-empty">
            <Users size={22} />
            <strong>No matching members</strong>
            <p>Try another name, email, or role.</p>
          </div>
        )}
      </section>

      <section className="work-panel">
        <div className="work-panel-head">
          <div className="work-inline">
            <Mail size={16} />
            <h2>Employee inbox routing</h2>
          </div>
        </div>
        <div className="work-panel-body">
          <p className="work-small work-muted">
            Inbound email requires Email Routing on your domain. Route each employee’s workspace address to
            the application’s email handler so incoming messages reach the matching inbox.
          </p>
        </div>
      </section>

      {draft && (
        <Modal
          title={editing ? 'Edit member' : 'Add team member'}
          onClose={() => {
            if (!busy) setDraft(null)
          }}
        >
          <form onSubmit={(event) => void submit(event)}>
            <div className="form-grid">
              <label className="field span-2">
                Full name
                <input name="name" defaultValue={draft.name} required autoFocus />
              </label>
              <label className="field span-2">
                Email
                <input
                  name="email"
                  type="email"
                  defaultValue={draft.email}
                  required={draft.id !== primaryAdminId}
                />
              </label>
              {editing && draft.id !== primaryAdminId && (
                <p className="work-small work-muted span-2">
                  {draft.id === me.id
                    ? 'Changing your email signs you out on other devices. Use the new address with your current passphrase.'
                    : 'Changing this email signs the member out and resets their login. Send a fresh invitation after saving. Their files and inbox stay with this account.'}
                </p>
              )}
              <label className="field">
                Role
                <select
                  name="role"
                  value={draft.role}
                  disabled={draft.id === primaryAdminId}
                  onChange={(event) => {
                    const role = event.target.value as Role
                    setDraft({ ...draft, role, access: roleAccess(role), agentAccess: [] })
                  }}
                >
                  {Object.entries(roles).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                Storage quota (GiB)
                <input
                  name="quotaGB"
                  type="number"
                  min="0"
                  step="any"
                  defaultValue={draft.quotaGB}
                  required
                />
              </label>
              {draft.role === 'admin' ? (
                <p className="work-small work-muted span-2">
                  Administrators have all modules and built-in AI actions. Personal MCP permissions start
                  empty. Choose Manager or Member to limit access.
                </p>
              ) : (
                <fieldset className="work-team-permissions span-2">
                  <legend>Module access</legend>
                  <div className="work-team-permission-grid">
                    {grantableSections.map((section) => (
                      <label key={section} className="work-inline work-small">
                        <input
                          type="checkbox"
                          checked={section === 'Overview' || draft.access.includes(section)}
                          disabled={section === 'Overview'}
                          onChange={(event) =>
                            setDraft({
                              ...draft,
                              access: event.target.checked
                                ? [...draft.access, section]
                                : draft.access.filter((item) => item !== section),
                            })
                          }
                        />{' '}
                        {section}
                      </label>
                    ))}
                  </div>
                  <button
                    className="work-text-button"
                    type="button"
                    onClick={() => setDraft({ ...draft, access: roleAccess(draft.role), agentAccess: [] })}
                  >
                    Use role defaults
                  </button>
                </fieldset>
              )}
              {draft.role !== 'admin' && (
                <fieldset className="work-team-permissions span-2">
                  <legend>AI access & actions</legend>
                  <p className="work-small work-muted">
                    Choose how this person can chat, then what they can do. Leave both connections off to
                    block built-in AI chat. Permission changes disconnect paired CLIs. Use Team → MCP access
                    for external agents.
                  </p>
                  {agentKeys.map((key, index) => {
                    if (key === 'activate' && draft.role !== 'member') return null
                    const rights = draft.agentAccess ?? []
                    const toggleAvailable = draft.access.includes('Workflows') && rights.includes('email')
                    const [title, help] = agentRights[key]
                    return (
                      <div key={key}>
                        {index === 2 && <strong className="work-small">Actions after review</strong>}
                        <label
                          className="work-inline work-small"
                          style={{ alignItems: 'flex-start', paddingBlock: '6px' }}
                        >
                          <input
                            type="checkbox"
                            aria-label={title}
                            checked={rights.includes(key) && (key !== 'activate' || toggleAvailable)}
                            disabled={
                              (index >= 2 && !rights.includes('api') && !rights.includes('cli')) ||
                              (key === 'activate' && !toggleAvailable)
                            }
                            onChange={(e) => {
                              const next = e.target.checked
                                ? [...rights, key]
                                : rights.filter((k) => k !== key && (key !== 'email' || k !== 'activate'))
                              setDraft({
                                ...draft,
                                agentAccess: next.includes('api') || next.includes('cli') ? next : [],
                              })
                            }}
                          />
                          <span>
                            <b>{title}</b>
                            <br />
                            <span className="work-muted">{help}</span>
                          </span>
                        </label>
                      </div>
                    )
                  })}
                  <small>
                    {draft.role === 'manager' && draft.access.includes('Workflows') && (
                      <b>
                        Managers with Workflows can already edit and activate email and SMS rules
                        manually.{' '}
                      </b>
                    )}{' '}
                    These settings apply to AI Studio. Manual module permissions are separate. Keep the host
                    MCP token private.
                  </small>
                </fieldset>
              )}
              {error && (
                <p className="work-error span-2" role="alert">
                  {error}
                </p>
              )}
            </div>
            <div className="modal-actions">
              <button className="btn" type="button" disabled={busy} onClick={() => setDraft(null)}>
                Cancel
              </button>
              <button className="btn primary" type="submit" disabled={busy}>
                {busy ? 'Saving…' : editing ? 'Save changes' : 'Add member and create invite'}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {newInvite && (
        <Modal title="Invitation created" onClose={() => setNewInvite(null)}>
          <div className="work-project-detail">
            <p className="work-small">
              {newInvite.url ? (
                <>
                  Share this one-time sign-in link privately with <strong>{newInvite.member.name}</strong>.
                </>
              ) : (
                <>
                  Invitation creation was simulated for <strong>{newInvite.member.name}</strong>.
                </>
              )}
            </p>
            {newInvite.url && (
              <label className="field">
                Invite link
                <input readOnly value={newInvite.url} onFocus={(event) => event.currentTarget.select()} />
              </label>
            )}
            <p className="work-small work-muted">
              Expires {dateFormat.format(new Date(newInvite.expiresAt))}. Accepting this invitation sets a new
              passphrase and signs this member out of any previous sessions.
            </p>
          </div>
          <div className="modal-actions">
            {newInvite.url && <CopyButton value={newInvite.url} label="Copy invite link" />}
            <button className="btn primary" onClick={() => setNewInvite(null)}>
              Done
            </button>
          </div>
        </Modal>
      )}

      {confirm && (
        <Modal
          title={confirmationTitle}
          onClose={() => {
            if (!busy) setConfirm(null)
          }}
        >
          <p className="work-small">
            {confirm.type === 'suspend' ? (
              <>
                Suspend workspace access for <strong>{confirm.member.name}</strong>?
              </>
            ) : confirm.type === 'sessions' ? (
              <>
                Sign <strong>{confirm.member.name}</strong> out of all active sessions?
              </>
            ) : (
              <>
                Invalidate the unused invitation for <strong>{confirm.member.name}</strong>?
              </>
            )}
          </p>
          {error && (
            <p className="work-error" role="alert">
              {error}
            </p>
          )}
          <div className="modal-actions">
            <button className="btn" disabled={busy} onClick={() => setConfirm(null)}>
              Cancel
            </button>
            <button className="btn primary" disabled={busy} onClick={() => void runConfirmation()}>
              {busy ? 'Working…' : confirmationTitle}
            </button>
          </div>
        </Modal>
      )}
    </div>
  )
}
