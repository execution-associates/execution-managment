import { useState, useEffect } from 'react'
import type { PageProps } from './model'
import { api, Field } from './ui'
import type { MailRoutes } from '../worker/mail-routes'
type Recovery = { configured: boolean; addresses: { id: string; personal: string }[] }
export default function MailSettings({
  data,
  me,
  notify,
  refresh,
}: Pick<PageProps, 'data' | 'me' | 'notify' | 'refresh'>) {
  const [config, set] = useState<MailRoutes>(),
    [access, load] = useState<Recovery>(),
    [id, choose] = useState(me.id)
  const [code, display] = useState(''),
    [error, fail] = useState(''),
    [busy, wait] = useState(false)
  const members = data.members.filter((m) => m.active && m.email)
  const selected = members.find((m) => m.id === id)
  const inbox = members.filter((m) => m.role === 'admin' || m.access.includes('Inbox'))
  async function run(task: () => Promise<void>) {
    wait(true)
    fail('')
    try {
      await task()
    } catch (e) {
      fail((e as Error).message)
    } finally {
      wait(false)
    }
  }
  useEffect(() => {
    void run(async () => {
      set(await api<MailRoutes>('mail/routes'))
      load(await api<Recovery>('mail/recovery'))
    })
  }, [])
  return (
    <div className="settings-stack">
      {error && <p role="alert">{error}</p>}
      {config && (
        <form
          className="card inset stack"
          onSubmit={(e) => {
            e.preventDefault()
            void run(async () => {
              set(await api<MailRoutes>('mail/routes', config))
              await refresh()
              notify('Mail routing saved')
            })
          }}
        >
          <h2>Mail routing</h2>
          <p>
            Active Inbox members already receive their work address. Add a single recipient for an alias or
            several for a shared address. Each gets a private copy.
          </p>
          <Field label="Primary domain">
            <input
              required
              placeholder="example.org"
              value={config.domain}
              onChange={(e) => set({ ...config, domain: e.target.value })}
            />
          </Field>
          <Field label="Alias domains, separated by commas">
            <input
              placeholder="example.com"
              value={config.aliases.join(',')}
              onChange={(e) => set({ ...config, aliases: e.target.value ? e.target.value.split(',') : [] })}
            />
          </Field>
          <small>
            Configure inbound routing separately for every domain. Sending requires a verified sender on each
            domain, including mirrored addresses.
          </small>
          {config.routes.map((r, i) => {
            const update = (patch: Partial<typeof r>) =>
              set({ ...config, routes: config.routes.map((x, j) => (i === j ? { ...x, ...patch } : x)) })
            return (
              <fieldset
                key={i}
                className="stack"
                style={{ minWidth: 0, border: '1px solid var(--line)', borderRadius: 12, padding: 16 }}
              >
                <legend>Address {i + 1}</legend>
                <Field label="Alias or group address">
                  <input
                    type="email"
                    required
                    placeholder={'info@' + config.domain}
                    value={r.address}
                    onChange={(e) => update({ address: e.target.value })}
                  />
                </Field>
                {inbox.map((m) => (
                  <div className="actions" key={m.id}>
                    <strong>{m.name}</strong>
                    <label>
                      <input
                        type="checkbox"
                        checked={r.receive.includes(m.id)}
                        onChange={(e) =>
                          update(
                            e.target.checked
                              ? { receive: [...r.receive, m.id] }
                              : {
                                  receive: r.receive.filter((x) => x !== m.id),
                                  send: r.send.filter((x) => x !== m.id),
                                },
                          )
                        }
                      />{' '}
                      Receive
                    </label>
                    <label>
                      <input
                        type="checkbox"
                        disabled={!r.receive.includes(m.id)}
                        checked={r.send.includes(m.id)}
                        onChange={(e) =>
                          update({
                            send: e.target.checked ? [...r.send, m.id] : r.send.filter((x) => x !== m.id),
                          })
                        }
                      />{' '}
                      Send as
                    </label>
                  </div>
                ))}
                <button
                  type="button"
                  className="btn small"
                  onClick={() =>
                    set({
                      ...config,
                      routes: config.routes.filter((x) => x !== r),
                      catchAll: r.address === config.catchAll ? '' : config.catchAll,
                    })
                  }
                >
                  Remove address
                </button>
              </fieldset>
            )
          })}
          <button
            type="button"
            className="btn"
            onClick={() =>
              set({ ...config, routes: [...config.routes, { address: '', receive: [], send: [] }] })
            }
          >
            Add alias or group
          </button>
          <Field label="Catch-all for unknown recipients">
            <select value={config.catchAll} onChange={(e) => set({ ...config, catchAll: e.target.value })}>
              <option value="">Reject unknown addresses</option>
              {[...inbox.map((m) => m.email), ...config.routes.map((r) => r.address)]
                .filter((a) => a.endsWith('@' + config.domain))
                .map((a, i) => (
                  <option key={i}>{a}</option>
                ))}
            </select>
          </Field>
          <button className="btn primary" disabled={busy}>
            Save mail routing
          </button>
        </form>
      )}
      {access && (
        <section className="card inset stack">
          <h2>Sign-in and recovery</h2>
          <p>
            Confirm each personal address with its owner before saving. Anyone receiving a link can access the
            account. Administrators manage their own recovery.
          </p>
          {!access.configured && (
            <p role="status">
              To deliver links, configure PUBLIC_URL, RECOVERY_FROM and Cloudflare Email on the server.
            </p>
          )}
          <Field label="Team member">
            <select
              disabled={busy}
              value={id}
              onChange={(e) => {
                choose(e.target.value)
                display('')
              }}
            >
              {members
                .filter((m) => m.role !== 'admin' || m.id === me.id)
                .map((m) => (
                  <option value={m.id} key={m.id}>
                    {m.name} · {m.email}
                  </option>
                ))}
            </select>
          </Field>
          {selected && (
            <form
              className="stack"
              key={id}
              onSubmit={(e) => {
                e.preventDefault()
                const personal = new FormData(e.currentTarget).get('personal')
                void run(async () => {
                  await api('mail/recovery', { action: 'address', id, personal })
                  display('')
                  load(await api<Recovery>('mail/recovery'))
                  notify('Recovery address updated')
                })
              }}
            >
              <Field label="Personal recovery email">
                <input
                  type="email"
                  name="personal"
                  defaultValue={access.addresses.find((a) => a.id === id)?.personal || ''}
                />
              </Field>
              <small>Leave blank to disable. Saving cancels outstanding links and starter passwords.</small>
              <div className="actions">
                <button className="btn primary" disabled={busy}>
                  Save recovery address
                </button>
                {selected.role !== 'admin' && (
                  <button
                    className="btn"
                    disabled={busy}
                    type="button"
                    onClick={() =>
                      void run(async () => {
                        display(
                          (await api<{ code: string }>('mail/recovery', { action: 'temporary', id })).code,
                        )
                      })
                    }
                  >
                    Issue starter password
                  </button>
                )}
              </div>
              {code && (
                <div role="status">
                  Share privately with {selected.name}. Choose “Use a starter password” within 24 hours.{' '}
                  <strong>{code}</strong>{' '}
                  <button className="btn small" type="button" onClick={() => display('')}>
                    Hide
                  </button>
                </div>
              )}
            </form>
          )}
        </section>
      )}
    </div>
  )
}
