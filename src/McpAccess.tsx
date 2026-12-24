import { useEffect, useState } from 'react'
import type { Member } from './model'
import { AgentConnections } from './AgentConnections'
import { eligible, permissions, personalTools, type AccessInfo, type PersonalTool } from './mcp-policy'
import { api, CopyButton, Modal } from './ui'
import './mcp-access.css'
import { PersonalConnection } from './PersonalConnection'

const groups = [...new Set(personalTools.map((k) => permissions[k].group))]
export default function McpAccess({
  members,
  me,
  close,
  refresh,
}: {
  members?: Member[]
  me: Member
  close: () => void
  refresh?: () => Promise<void>
}) {
  const [id, select] = useState(me.id)
  const member = members?.find((m) => m.id === id) ?? me
  return (
    <Modal title={members ? 'MCP access' : 'Personal MCP'} wide={!!members} onClose={close}>
      <div className="stack mcp-access">
        {members && (
          <label>
            Team member
            <select value={member.id} onChange={(e) => select(e.target.value)}>
              {members.map((m) => (
                <option value={m.id} key={m.id}>
                  {m.name} · {m.email} {!m.active && ' (suspended)'}
                </option>
              ))}
            </select>
          </label>
        )}
        <Controls key={member.id} member={member} manage={!!members} refresh={refresh} />
      </div>
    </Modal>
  )
}

function Controls({
  member,
  manage,
  refresh,
}: {
  member: Member
  manage: boolean
  refresh?: () => Promise<void>
}) {
  const [info, set] = useState<AccessInfo>()
  const [selected, pick] = useState<PersonalTool[]>([])
  const [error, fail] = useState('')
  const [busy, wait] = useState(false)
  const [notice, say] = useState('')
  const [key, show] = useState('')
  const [invite, setInvite] = useState('')
  const path = 'mcp-access' + (manage ? '?member=' + encodeURIComponent(member.id) : '')
  const endpoint = location.origin + '/mcp'
  function accept(data: AccessInfo) {
    set(data)
    pick(data.grants)
  }
  useEffect(() => {
    const controller = new AbortController()
    api<AccessInfo>(path, undefined, 'GET', controller.signal)
      .then(accept)
      .catch((e) => {
        if (!controller.signal.aborted) fail(e.message)
      })
    return () => controller.abort()
  }, [path])
  async function act(action: string, extra: Record<string, unknown> = {}, question?: string) {
    if (!info || busy || (question && !window.confirm(question))) return
    wait(true)
    fail('')
    say('')
    try {
      const result = await api<{ token?: string; invitation?: { token: string } }>(path, {
        action,
        version: info.version,
        ...extra,
      })
      if (action === 'issue' || action === 'revoke') show(result.token ?? '')
      if (result.invitation)
        setInvite(location.origin + '/#invite=' + encodeURIComponent(result.invitation.token))
      say(
        action === 'grant' || action === 'inherit'
          ? 'Permissions saved. Changes apply on the next request.'
          : action === 'revoke'
            ? 'Key revoked.'
            : action === 'approve'
              ? 'Team change confirmed.'
              : action === 'reject'
                ? 'Request dismissed.'
                : 'Updated.',
      )
      accept(await api<AccessInfo>(path))
      if (action === 'approve') await refresh?.()
    } catch (e) {
      fail(e instanceof Error ? e.message : 'Could not save access.')
    } finally {
      wait(false)
    }
  }
  const dirty = personalTools.some((k) => selected.includes(k) !== info?.grants.includes(k))
  const pending = info?.pending
  return (
    <>
      {error && (
        <p className="work-error" role="alert">
          {error}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      {info ? (
        <>
          <div className="mcp-status">
            <strong>{info.connected ? 'Active key' : 'No active key'}</strong> · {info.grants.length}{' '}
            permissions
            <small>
              {info.roleName} · {info.inherited ? 'Following role' : 'Individual override'} ·{' '}
              {info.defaults.length} role {info.defaults.length === 1 ? 'tool' : 'tools'}
            </small>
            {info.lastUsed && (
              <small>
                Last request · {info.lastTool} · {new Date(info.lastUsed).toLocaleString()}
              </small>
            )}
            {info.connected && (
              <button
                className="btn small"
                disabled={busy || dirty}
                onClick={() =>
                  act(
                    'revoke',
                    {},
                    'Disconnect this key? Permissions stay in place so the member can create another key.',
                  )
                }
              >
                Revoke key
              </button>
            )}
          </div>
          {manage ? (
            <>
              <p>
                Saving sets an individual override for {member.name}. Locked tools require the matching
                module, custom role or admin access. Team requests require personal confirmation.
              </p>
              <div className="mcp-control">
                <strong>{selected.length} selected</strong>
                {!info.inherited && (
                  <button
                    className="btn small"
                    disabled={busy}
                    onClick={() =>
                      act(
                        'inherit',
                        {},
                        'Replace this override with ' +
                          info.roleName +
                          ' permissions? Adding tools disconnects the current key. Future role updates will apply automatically.',
                      )
                    }
                  >
                    Follow role
                  </button>
                )}
                <button className="btn small" disabled={busy || !selected.length} onClick={() => pick([])}>
                  Clear all
                </button>
                <button
                  className="btn primary"
                  disabled={!dirty || busy}
                  onClick={() => act('grant', { grants: selected })}
                >
                  Save permissions
                </button>
              </div>
              {!selected.length && info.connected && <p>Saving revokes this key and prevents new keys.</p>}
              {info.connected && selected.some((k) => !info.grants.includes(k)) && (
                <p>
                  Adding tools disconnects the current key. The member can create a replacement in Profile.
                </p>
              )}
              <ToolGrid
                selected={selected}
                pick={pick}
                busy={busy}
                member={member}
                ceiling={member.customRoleId ? info.defaults : undefined}
              />
              <p>
                Members connect from Profile → Personal MCP. Role changes disconnect existing keys. API chat
                and CLI pairing are managed separately from personal MCP.
              </p>
              {info.sharedConfigured && (
                <div className="mcp-status">
                  <strong>Workspace-wide shared token · {info.shared ? 'Enabled' : 'Disabled'}</strong>
                  <p>
                    Everyone with the shared token can use its host permissions independently of the choices
                    above. Disable it for personal keys only. Existing shared integrations and shared Studio
                    pairing will stop.
                  </p>
                  <button
                    className="btn"
                    disabled={busy || dirty}
                    onClick={() =>
                      act(
                        'shared',
                        { enabled: !info.shared },
                        info.shared
                          ? 'Disable the shared MCP token for everyone?'
                          : 'Allow the shared token to use its workspace permissions again?',
                      )
                    }
                  >
                    {info.shared ? 'Disable shared token' : 'Enable shared token'}
                  </button>
                </div>
              )}
            </>
          ) : (
            <>
              <AgentConnections endpoint={endpoint} />
              <h3>Or use a personal key</h3>
              <p>A key is for apps that cannot sign in. It has only the limited tools listed below.</p>
              <p>
                <strong>Want chat inside this CRM?</strong> Open AI studio → Connect AI and choose Codex or
                Claude Code for a one-time pairing code. If unavailable, ask your admin for “Pair a personal
                CLI”.
              </p>
              {pending && (
                <section className="mcp-status">
                  <strong>Review team request</strong>
                  <p>
                    {pending.team.type === 'onboard'
                      ? 'Invite ' +
                        pending.team.name +
                        ' (' +
                        pending.team.email +
                        ') with Overview and Calendar access?'
                      : 'Suspend ' + pending.team.name + ' and disconnect their sessions and keys?'}
                  </p>
                  <button
                    className="btn primary"
                    disabled={busy}
                    onClick={() => act('approve', { id: pending.id })}
                  >
                    {pending.team.type === 'onboard' ? 'Create member and invite' : 'Confirm suspension'}
                  </button>{' '}
                  <button className="btn" disabled={busy} onClick={() => act('reject', { id: pending.id })}>
                    Dismiss
                  </button>
                </section>
              )}
              {invite && (
                <div>
                  <p>Share this private invitation directly with the new member.</p>
                  <CopyButton value={invite} label="Copy private invite" />
                </div>
              )}
              {info.grants.length ? (
                <>
                  <p>
                    Personal MCP lets your external assistant use only the tools granted to you here. Keep
                    your key out of chat.
                  </p>
                  <div className="mcp-status">
                    <code>{endpoint}</code> <CopyButton value={endpoint} label="Copy URL" />
                  </div>
                  {key ? (
                    <section className="mcp-status">
                      <strong>Copy now. You won’t see this key again.</strong>
                      <input
                        type="password"
                        readOnly
                        autoComplete="off"
                        aria-label="Personal bearer token"
                        value={key}
                      />
                      <CopyButton value={key} label="Copy key" />
                    </section>
                  ) : (
                    <button
                      className="btn primary"
                      disabled={busy}
                      onClick={() =>
                        act(
                          'issue',
                          {},
                          info.connected
                            ? 'Replace your key and disconnect any clients using it?'
                            : undefined,
                        )
                      }
                    >
                      {info.connected ? 'Replace key' : 'Create personal key'}
                    </button>
                  )}
                  <PersonalConnection
                    key={info.version}
                    endpoint={endpoint}
                    issued={key}
                    version={info.version}
                    active={info.connected}
                  />
                  <h3>What your AI can do</h3>
                  {info.grants.map((k) => (
                    <div key={k}>
                      <strong>
                        {permissions[k].group} · {permissions[k].mode}
                      </strong>{' '}
                      — {permissions[k].label}
                    </div>
                  ))}
                  <button className="btn" disabled={busy} onClick={() => actRefresh()}>
                    Check for team requests
                  </button>
                </>
              ) : (
                <p>
                  {member.role === 'admin'
                    ? 'Open Team → MCP access and select your name to choose permissions.'
                    : 'Ask your administrator to grant permissions in Team → MCP access.'}{' '}
                  A key can only use explicitly granted tools.
                </p>
              )}
            </>
          )}
        </>
      ) : (
        !error && <p>Loading access…</p>
      )}
    </>
  )
  async function actRefresh() {
    wait(true)
    try {
      const data = await api<AccessInfo>(path)
      if (data.version !== info?.version) show('')
      accept(data)
      say(data.pending ? 'Review the request below.' : 'No pending requests.')
    } catch (e) {
      fail(e instanceof Error ? e.message : 'Could not check requests.')
    } finally {
      wait(false)
    }
  }
}

export function ToolGrid({
  selected,
  pick,
  busy,
  member,
  ceiling,
}: {
  selected: PersonalTool[]
  pick: (next: PersonalTool[]) => void
  busy: boolean
  member: Member
  ceiling?: PersonalTool[]
}) {
  return (
    <div className="mcp-grid">
      {groups.map((group) => (
        <fieldset key={group}>
          <legend>{group}</legend>
          {personalTools
            .filter((k) => permissions[k].group === group)
            .map((k) => (
              <label key={k} title={k}>
                <input
                  type="checkbox"
                  checked={selected.includes(k)}
                  disabled={busy || !eligible(member, k) || (!!ceiling && !ceiling.includes(k))}
                  onChange={(e) =>
                    pick(e.target.checked ? [...selected, k] : selected.filter((x) => x !== k))
                  }
                />
                <b>{permissions[k].mode}</b>
                <span>{permissions[k].label}</span>
              </label>
            ))}
        </fieldset>
      ))}
    </div>
  )
}
