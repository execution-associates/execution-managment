import McpAccess, { ToolGrid } from './McpAccess'
import { assignRole, roleNames as roles, roleTools, eligible, type CustomRole } from './mcp-policy'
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
import { canGrant, agentKeys, agentRights, hasStudio } from './agent-permissions'
import { newId, type Member, type PageProps, type Role, type Section } from './model'
import { api, Avatar, CopyButton, Modal, PageHeader, sections } from './ui'
import './modules/work.css'

interface Invitation {
  delivery?: Delivery
  id: string
  memberId: string
  createdAt: string
  expiresAt: string
  usedAt?: string | null
  revokedAt?: string | null
}

const deliveryMessages = {
  accepted: 'Cloudflare accepted the invitation for sending. Inbox delivery is not confirmed.',
  failed: 'Cloudflare rejected the invitation. Check your sender and sending limits.',
  unknown: 'Email handoff is unconfirmed. The message may still arrive.',
  configuration: 'Email was not sent. Configure Cloudflare Email and a verified sender.',
  origin: 'Email was not sent. Set PUBLIC_URL to the HTTPS address of this CRM.',
  address: 'Email was not sent. Check the work and personal addresses in Sign-in and recovery.',
  manual: 'Private link created. No email was sent.',
  simulated: 'Demo only. No email was sent.',
}
type Delivery = keyof typeof deliveryMessages
interface InvitationResult {
  id: string
  token?: string
  origin?: string
  delivery: Delivery
  destination: string
  expiresAt: string
}

const primaryAdminId = 'administrator'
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
  const [manageRoles, showRoles] = useState(false)
  const roleLabel = (m: Member) =>
    data.customRoles?.find((r) => r.id === m.customRoleId)?.name ?? roles[m.role]
  const [query, setQuery] = useState('')
  const [draft, setDraft] = useState<Member | null>(null)
  const [invites, setInvites] = useState<Invitation[]>([])
  const [addresses, setAddresses] = useState<{ id: string; work: string; personal: string }[]>([])
  const [newInvite, setNewInvite] = useState<{
    member: Member
    url: string
    expiresAt: string
    delivery: Delivery
    destination: string
  } | null>(null)
  const [confirm, setConfirm] = useState<ConfirmAction | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (demo || me.role !== 'admin' || busy) return
    let current = true
    void api<{ invites: Invitation[]; addresses?: typeof addresses }>('invites')
      .then((result) => {
        if (current) {
          setInvites(result.invites)
          setAddresses(result.addresses ?? [])
        }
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
    [member.name, member.email, roleLabel(member)].some((value) => value.toLowerCase().includes(normalized)),
  )
  const editing = !!draft && data.members.some((member) => member.id === draft.id)

  function destinationFor(member: Member) {
    const work = member.email.trim().toLowerCase()
    return addresses.find((a) => a.id === member.id && a.work === work)?.personal || work
  }

  async function issue(member: Member, manual = false, destination = destinationFor(member)) {
    const now = new Date()
    const response: InvitationResult = demo
      ? {
          id: newId(),
          destination,
          delivery: 'simulated',
          expiresAt: new Date(now.getTime() + 72 * 60 * 60 * 1000).toISOString(),
        }
      : await api<InvitationResult>('invites', {
          memberId: member.id,
          work: member.email.trim().toLowerCase(),
          destination,
          manual,
        })
    const delivery = response.delivery ?? 'manual'
    const created: Invitation = {
      delivery,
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
      ? new URL(
          '/#invite=' + encodeURIComponent(response.token),
          response.origin || window.location.origin,
        ).toString()
      : ''
    setNewInvite({
      member,
      url,
      expiresAt: response.expiresAt,
      delivery,
      destination: response.destination ?? destination,
    })
  }

  async function issueInvite(member: Member, manual = false) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await issue(member, manual)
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
    const personal = String(fields.get('personal') ?? '')
      .trim()
      .toLowerCase()
    if (
      personal &&
      (personal.split('@')[1] === email.split('@')[1] ||
        data.members.some((m) => m.email.trim().toLowerCase() === personal) ||
        addresses.some((a) => a.personal === personal))
    ) {
      setError('Use a unique personal email outside the work domain.')
      return
    }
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
      agentAccess: draft.agentAccess
        ?.filter((k) => canGrant({ ...draft, access }, k))
        .filter(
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
        if (!editing) {
          if (personal && !demo) {
            try {
              await api('mail/recovery', { action: 'address', id: next.id, work: email, personal })
            } catch (failure) {
              setError(
                'Member added. No invitation sent. ' +
                  (failure instanceof Error ? failure.message : 'Personal email could not be saved.') +
                  ' Check Settings → Mail → Sign-in and recovery before sending.',
              )
              return
            }
          }
          await issue(next, false, personal || email)
        }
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
            <button className="btn" onClick={() => showRoles(true)}>
              <Shield size={15} /> Roles
            </button>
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
      {manageRoles && <RoleManager data={data} save={save} close={() => showRoles(false)} />}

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
                    {canInvite && destinationFor(member) !== member.email && (
                      <p className="work-small work-prewrap">Invites go to {destinationFor(member)}</p>
                    )}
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
                      {roleLabel(member)}
                    </span>
                    <span className="work-badge" data-tone={member.active ? 'green' : 'red'}>
                      {member.active ? 'Active' : 'Suspended'}
                    </span>
                    {invitation && <span className="work-badge">{inviteStatus(invitation)}</span>}
                    {pending(invitation) && invitation?.delivery && (
                      <span className="work-badge" title={deliveryMessages[invitation.delivery]}>
                        {invitation.delivery === 'accepted'
                          ? 'Email accepted by Cloudflare'
                          : invitation.delivery === 'unknown'
                            ? 'Handoff unconfirmed'
                            : 'Email not sent'}
                      </span>
                    )}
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
                      <Mail size={14} /> {invitation ? 'Resend invite' : 'Send invite'}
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
                  <details className="work-team-options" name="team-member-actions">
                    <summary
                      className="work-icon-button"
                      title="More actions"
                      aria-label={'More actions for ' + member.name}
                    >
                      <Ellipsis size={16} aria-hidden="true" />
                    </summary>
                    <div
                      className="work-team-option-menu"
                      onClick={(e) => {
                        if ((e.target as Element).closest('button'))
                          e.currentTarget.closest('details')?.removeAttribute('open')
                      }}
                    >
                      {canInvite && (
                        <button
                          className="work-text-button"
                          disabled={busy}
                          onClick={() => {
                            if (
                              !pending(invitation) ||
                              window.confirm(
                                'Replace the pending invitation with a private link? The old link will stop working.',
                              )
                            )
                              void issueInvite(member, true)
                          }}
                        >
                          <KeyRound size={14} /> Create private invite link
                        </button>
                      )}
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
              {!editing && draft.role !== 'admin' && !demo && (
                <div className="span-2">
                  <label className="field">
                    Personal email for invitations and recovery (optional)
                    <input
                      name="personal"
                      type="email"
                      autoComplete="off"
                      placeholder="An inbox they can already open"
                    />
                  </label>
                  <p className="work-small work-muted">
                    Verify this address with the member. It receives sign-in and reset links. Leave it blank
                    to invite them at their work email.
                  </p>
                </div>
              )}
              {!editing && draft.role === 'admin' && (
                <p className="work-small work-muted span-2">
                  The invitation goes to the work email. Administrators set their own recovery address.
                </p>
              )}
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
                  aria-label="Role"
                  value={draft.customRoleId ?? draft.role}
                  disabled={draft.id === primaryAdminId}
                  onChange={(event) => {
                    const custom = data.customRoles?.find((r) => r.id === event.target.value)
                    if (custom) return setDraft(assignRole(draft, custom))
                    const role = event.target.value as Role
                    setDraft({
                      ...draft,
                      customRoleId: undefined,
                      role,
                      access: roleAccess(role),
                      agentAccess: [],
                    })
                  }}
                >
                  {Object.entries(roles).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                  {!!data.customRoles?.length && (
                    <optgroup label="Custom roles">
                      {data.customRoles.map((r) => (
                        <option key={r.id} value={r.id}>
                          {r.name}
                        </option>
                      ))}
                    </optgroup>
                  )}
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
              {draft.customRoleId ? (
                <p className="work-small span-2">
                  Modules and AI actions follow <strong>{roleLabel(draft)}</strong>. Edit this role in Team /
                  Roles to change all assignments.
                </p>
              ) : (
                <MemberPermissions draft={draft} setDraft={setDraft} />
              )}
              <p className="work-small work-muted span-2">
                Personal MCP · {roleTools({ ...draft, active: true }, data.customRoles).length} tools by
                default. Individual overrides take priority. Role changes disconnect existing keys.
              </p>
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
                {busy ? 'Saving…' : editing ? 'Save changes' : 'Add member and send invite'}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {newInvite && (
        <Modal
          title={
            newInvite.delivery === 'accepted'
              ? 'Invitation submitted'
              : newInvite.delivery === 'unknown'
                ? 'Check invitation delivery'
                : 'Invitation created'
          }
          onClose={() => setNewInvite(null)}
        >
          <div className="work-project-detail">
            <p className="work-small work-prewrap">
              {newInvite.member.name} · <strong>{newInvite.destination}</strong>
            </p>
            <p role="status">{deliveryMessages[newInvite.delivery]}</p>
            {newInvite.url && (
              <p className="work-small">
                Share this one-time link privately with the member. It is shown only here.
              </p>
            )}
            {newInvite.delivery === 'accepted' && (
              <p className="work-small">
                If they cannot open that inbox, use More actions → Create private invite link. This replaces
                the emailed link.
              </p>
            )}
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

function RoleManager({ data, save, close }: Pick<PageProps, 'data' | 'save'> & { close: () => void }) {
  const catalog = data.customRoles ?? []
  const [draft, edit] = useState<CustomRole>()
  const [busy, wait] = useState(false)
  const count = (id: string) => data.members.filter((m) => m.customRoleId === id).length
  async function commit(next: CustomRole[], message: string) {
    if (busy) return
    wait(true)
    try {
      const members = data.members.map((m) => {
        const role = next.find((r) => r.id === m.customRoleId)
        return role ? assignRole(m, role) : m
      })
      if (await save({ customRoles: next, members }, message)) edit(undefined)
    } finally {
      wait(false)
    }
  }
  if (!draft)
    return (
      <Modal title="Roles" onClose={close}>
        <div className="stack mcp-access">
          <p>
            Choose a role when adding or editing a teammate. Personal MCP follows the role unless you save an
            individual override.
          </p>
          <div className="mcp-status">
            <strong>Built-in roles</strong>
            <p>
              Members can read their modules. Managers can also make changes within their modules.
              Administrators have all personal tools.
            </p>
          </div>
          <div className="work-inline work-inline-wrap">
            <strong>Custom roles</strong>
            <button
              className="btn primary"
              disabled={busy}
              onClick={() => {
                const m = newMember()
                edit({
                  id: m.id,
                  name: '',
                  base: 'member',
                  access: m.access,
                  agentAccess: [],
                  tools: roleTools(m),
                })
              }}
            >
              New role
            </button>
          </div>
          {!catalog.length && (
            <p className="work-muted">Create a reusable role for a team such as Sales or Customer Support.</p>
          )}
          {catalog.map((r) => (
            <div key={r.id} className="mcp-status">
              <strong>{r.name}</strong>
              <small>
                {roles[r.base]} · {count(r.id)} assigned · {r.tools.length} MCP tools
              </small>
              <button className="btn small" disabled={busy} onClick={() => edit(r)}>
                Edit role
              </button>
              <button
                className="btn small"
                disabled={busy || !!count(r.id)}
                onClick={() => {
                  if (confirm('Delete ' + r.name + '?'))
                    void commit(
                      catalog.filter((x) => x.id !== r.id),
                      'Role deleted',
                    )
                }}
              >
                Delete role
              </button>
              {!!count(r.id) && <small>Reassign members before deleting this role.</small>}
            </div>
          ))}
        </div>
      </Modal>
    )
  const subject = assignRole({ ...newMember(), id: draft.id }, draft)
  const baseTools = roleTools({ ...subject, customRoleId: undefined })
  const assigned = count(draft.id)
  function update(m: Member) {
    if (!draft || m.role === 'admin') return
    const agentAccess = (m.agentAccess ?? [])
      .filter((k) => canGrant(m, k))
      .filter(
        (k) =>
          k !== 'activate' ||
          (m.role === 'member' && m.access.includes('Workflows') && m.agentAccess?.includes('email')),
      )
    edit({
      ...draft,
      base: m.role,
      agentAccess,
      access: m.access,
      tools: draft.tools.filter((t) => eligible(m, t)),
    })
  }
  return (
    <Modal
      key={draft.id}
      title={catalog.some((r) => r.id === draft.id) ? 'Edit role' : 'New role'}
      wide
      onClose={() => edit(undefined)}
    >
      <form
        className="stack mcp-access"
        onSubmit={(e) => {
          e.preventDefault()
          const role = { ...draft, name: draft.name.trim().replace(/\s+/g, ' ') }
          if (
            assigned &&
            !confirm(
              'Update this role for ' +
                assigned +
                ' assigned teammates? Changes to their tool access disconnect personal keys.',
            )
          )
            return
          void commit([...catalog.filter((r) => r.id !== draft.id), role], 'Role saved')
        }}
      >
        <label className="field">
          Role name
          <input
            value={draft.name}
            maxLength={60}
            required
            placeholder="Sales coordinator"
            onChange={(e) => edit({ ...draft, name: e.target.value })}
          />
        </label>
        <label className="field">
          Base role
          <select
            value={draft.base}
            onChange={(e) => {
              const base = e.target.value as CustomRole['base']
              const access = roleAccess(base)
              edit({
                ...draft,
                base,
                access,
                agentAccess: [],
                tools: roleTools({ ...subject, customRoleId: undefined, access, role: base }),
              })
            }}
          >
            <option value="member">Member</option>
            <option value="manager">Manager</option>
          </select>
        </label>
        <small>
          Changing the base resets selections. Managers can see team-wide deals and projects in enabled
          modules. Team and Settings stay admin-only.
        </small>
        <MemberPermissions draft={subject} setDraft={update} />
        <strong>Personal MCP tools</strong>
        <p>
          These tools set the maximum for this role. Website and team tools are separate delegations. Review
          actions require personal confirmation.
        </p>
        <div className="mcp-control">
          <strong>{draft.tools.length} selected</strong>
          <button type="button" className="btn small" onClick={() => edit({ ...draft, tools: baseTools })}>
            Use base tools
          </button>
          <button type="button" className="btn small" onClick={() => edit({ ...draft, tools: [] })}>
            Clear tools
          </button>
          <button className="btn primary" disabled={busy || !draft.name.trim()}>
            Save role
          </button>
        </div>
        <ToolGrid
          member={subject}
          selected={draft.tools}
          busy={busy}
          pick={(tools) => edit({ ...draft, tools })}
        />
        <div className="work-inline">
          <button type="button" className="btn" onClick={() => edit(undefined)}>
            Cancel
          </button>
          <button className="btn primary" disabled={busy || !draft.name.trim()}>
            Save changes
          </button>
        </div>
      </form>
    </Modal>
  )
}

function MemberPermissions({ draft, setDraft }: { draft: Member; setDraft: (next: Member) => void }) {
  return (
    <>
      {draft.role === 'admin' ? (
        <p className="work-small work-muted span-2">
          Administrators have all modules and built-in AI actions. Their personal MCP defaults include all
          tools. Choose Manager or Member to limit access.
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
            Choose how this person can chat, then what they can do. Leave both connections off to block
            built-in AI chat. Enable the matching CRM section and read permissions first. File search only
            uses files already visible to the person. Permission changes disconnect paired CLIs. Use Team →
            MCP access for external agents.
          </p>
          {agentKeys.map((key, index) => {
            if (key === 'activate' && draft.role !== 'member') return null
            const rights = draft.agentAccess ?? []
            const toggleAvailable = draft.access.includes('Workflows') && rights.includes('email')
            const [title, help] = agentRights[key]
            return (
              <div key={key}>
                {index === 2 && <strong className="work-small">Data access and actions</strong>}
                <label
                  className="work-inline work-small"
                  style={{ alignItems: 'flex-start', paddingBlock: '6px' }}
                >
                  <input
                    type="checkbox"
                    aria-label={title}
                    checked={
                      canGrant(draft, key) && rights.includes(key) && (key !== 'activate' || toggleAvailable)
                    }
                    disabled={
                      !canGrant(draft, key) ||
                      (index >= 2 && !rights.includes('api') && !rights.includes('cli')) ||
                      (key === 'activate' && !toggleAvailable)
                    }
                    onChange={(e) => {
                      const next = e.target.checked
                        ? [...rights, key]
                        : rights.filter((k) => k !== key && (key !== 'email' || k !== 'activate'))
                      setDraft({
                        ...draft,
                        agentAccess:
                          next.includes('api') || next.includes('cli')
                            ? next.filter((k) => canGrant({ ...draft, agentAccess: next }, k))
                            : [],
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
              <b>Managers with Workflows can already edit and activate email and SMS rules manually. </b>
            )}{' '}
            These settings apply to AI Studio. Manual module permissions are separate. Keep the host MCP token
            private.
          </small>
        </fieldset>
      )}
    </>
  )
}
