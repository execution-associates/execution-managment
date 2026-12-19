import { useEffect, useState } from 'react'
import { Mic, Phone, Sparkles } from 'lucide-react'
import { http, run } from './client'
import { VoiceCheckResult, VoiceInfo as VoiceInfoSchema } from './contracts'
import { Field, CopyButton } from './ui'
import { hostedDemo } from './AIConnections'
import { voiceNames, voiceGuide, voiceOptions, type VoiceInfo, type VoiceOption } from './voice'

type Props = {
  demo: boolean
  ask: (prompt: string) => void
  webEnabled: boolean
  chatbot: (speech: boolean) => void
}
export default function VoiceSetup({ demo, ask, webEnabled, chatbot }: Props) {
  const [info, show] = useState<VoiceInfo>()
  const [choice, select] = useState<VoiceOption>('browser')
  const [busy, wait] = useState(false)
  const [note, report] = useState('')
  const [error, fail] = useState('')
  const [secret, setSecret] = useState('')
  const [number, setNumber] = useState('')
  const [account, setAccount] = useState('')
  const [transfer, setTransfer] = useState('')
  const [contactActivity, setContactActivity] = useState(false)
  const [daily, setDaily] = useState('20')
  const [confirm, confirmChange] = useState(false)
  const disabled = demo || hostedDemo
  const saved = info?.saved
  const active = saved?.provider === choice ? saved : undefined
  const guide = voiceGuide(choice, info?.origin || location.origin)
  function pick(p: VoiceOption, source?: VoiceInfo['saved']) {
    const data = source?.provider === p ? source : undefined
    select(p)
    setSecret('')
    setNumber(data?.number || '')
    setAccount(data?.account || '')
    setTransfer(data?.transfer || '')
    setContactActivity(!!data?.contactActivity)
    setDaily(String(data?.daily ?? 20))
    fail('')
    report('')
    confirmChange(false)
  }
  useEffect(() => {
    if (disabled) return
    let current = true
    void run(http.get(VoiceInfoSchema, 'voice'))
      .then((value) => {
        if (current) {
          show(value)
          pick(value.saved?.provider || 'browser', value.saved)
        }
      })
      .catch((e) => {
        if (current) fail(e.message)
      })
    return () => {
      current = false
    }
  }, [disabled])
  const modified =
    !!secret ||
    active?.number !== number ||
    active?.account !== account ||
    active?.transfer !== transfer ||
    !!active?.contactActivity !== contactActivity ||
    active?.daily !== Number(daily)
  async function act(action: 'save' | 'enable' | 'pause' | 'disconnect' | 'check') {
    if (busy || disabled) return
    wait(true)
    report('')
    fail('')
    try {
      if (action === 'check') {
        report((await run(http.post(VoiceCheckResult, 'voice', { action }))).report)
        return
      }
      const result = await run(
        http.post(VoiceInfoSchema, 'voice', {
          action,
          ...(action === 'save'
            ? { number, account, secret, transfer, daily: Number(daily), contactActivity, provider: choice }
            : action === 'enable'
              ? { provider: choice, number, transfer, daily: Number(daily), contactActivity }
              : {}),
        }),
      )
      show(result)
      pick(choice, result.saved)
      report(
        {
          save: 'Saved and paused. Check routing before enabling calls.',
          pause: 'Calls paused. Your provider routing is unchanged.',
          enable: 'Voice enabled. Test one inbound call and the handoff.',
          disconnect: 'Credentials removed. Check routing at your phone provider.',
        }[action],
      )
    } catch (e) {
      fail((e as Error).message)
    } finally {
      wait(false)
    }
  }
  const phone = choice !== 'browser'
  const twilio = choice === 'twilio'
  return (
    <section className="sd-section voice-setup">
      <h3>How should customers reach you?</h3>
      <div className="voice-options">
        {voiceOptions.map((p) => (
          <button
            key={p}
            type="button"
            disabled={busy}
            className="sd-channel"
            aria-pressed={choice === p}
            onClick={() => pick(p, saved)}
          >
            {p === 'browser' ? <Mic size={18} /> : <Phone size={18} />}
            <strong>{p === 'browser' ? 'Website voice' : voiceNames[p]}</strong>
            <small>
              {p === 'browser'
                ? webEnabled
                  ? 'On · In chat'
                  : 'No phone number needed'
                : saved?.provider === p
                  ? saved.enabled
                    ? 'Enabled'
                    : 'Saved · Paused'
                  : 'Inbound calls'}
            </small>
          </button>
        ))}
      </div>
      <div className="sd-row">
        <button className="btn small" onClick={() => ask(guide.instructions)}>
          <Sparkles size={15} />
          Guide me with AI
        </button>
        <CopyButton label="Copy setup for Claude or Codex" value={guide.instructions} />
      </div>
      {!phone ? (
        <div className="sd-section sd-hint">
          <h3>Start with your existing chat</h3>
          <p>
            Visitors can dictate a message, edit it and hear your reply. Works with your team, CLI or API
            chatbot. Their browser may process audio through a speech service.
          </p>
          <div className="sd-row">
            <button className="btn primary" onClick={() => chatbot(!webEnabled)}>
              {webEnabled ? 'Edit chat settings' : 'Set up voice in chat'}
            </button>
            {webEnabled && (
              <a href="/support" target="_blank" rel="noreferrer">
                Try voice chat ↗
              </a>
            )}
          </div>
          {!webEnabled && <small>Review the selected chat settings, then save them to turn this on.</small>}
        </div>
      ) : (
        <>
          <div className="sd-hint sd-section">
            <h3>1. Train your receptionist</h3>
            <p>
              Callers hear an AI greeting, then speak and listen in turns. They can say “human” or press 0 to
              transfer. Phone calls require a fast API model and a separate handoff number.
            </p>
            <div className="sd-row">
              <button className="btn small" onClick={() => chatbot(false)}>
                Open chatbot setup
              </button>
              <span>
                {info?.prepared
                  ? 'Saved guidance and API settings found'
                  : 'Save an API model and business facts or an approved answer.'}
              </span>
            </div>
          </div>
          <form
            className="sd-section sd-hint"
            onSubmit={(e) => {
              e.preventDefault()
              void act('save')
            }}
          >
            <h3>2. Connect {guide.name}</h3>
            <p>
              {twilio
                ? 'Choose a voice number in Twilio Console. Use the Account SID and Auth Token from Account Info. SMS API keys are separate.'
                : 'Create a Voice application with signed webhooks, link your number and use the API key and signature secret from your account settings.'}{' '}
              <a className="link" href={guide.url} target="_blank" rel="noreferrer">
                Open {guide.name} ↗
              </a>
            </p>
            {disabled ? (
              <p>Live phone connections are disabled in the demo.</p>
            ) : (
              info &&
              !info.editable && (
                <p>Ask your host to configure CREDENTIALS_KEY to store this connection securely.</p>
              )
            )}
            {saved && !active && (
              <p>
                Saving replaces your {voiceNames[saved.provider]} connection. Only one phone provider can be
                active. Update your provider’s routing first.
              </p>
            )}
            <fieldset disabled={busy || disabled || !info?.editable || saved?.enabled}>
              <div className="form-grid">
                <Field label={twilio ? 'Account SID' : 'API key'}>
                  <input
                    autoComplete="off"
                    value={account}
                    onChange={(e) => setAccount(e.target.value.trim())}
                    placeholder={twilio ? 'AC…' : 'Vonage API key'}
                    required
                  />
                </Field>
                <Field label={twilio ? 'Auth Token' : 'Signature secret'}>
                  <input
                    type="password"
                    autoComplete="new-password"
                    placeholder={active ? 'Saved · leave blank to keep' : 'Enter privately'}
                    required={!active || active.account !== account}
                    value={secret}
                    onChange={(e) => setSecret(e.target.value.trim())}
                  />
                </Field>
                <Field label="Incoming number">
                  <input
                    type="tel"
                    required
                    value={number}
                    placeholder="+12025550121"
                    onChange={(e) => setNumber(e.target.value.replace(/[ ()-]/g, ''))}
                  />
                </Field>
                <Field label="Transfer to a person">
                  <input
                    type="tel"
                    required
                    value={transfer}
                    placeholder="+12025550122"
                    onChange={(e) => setTransfer(e.target.value.replace(/[ ()-]/g, ''))}
                  />
                </Field>
                <Field label="Calls per day (UTC)">
                  <input
                    type="number"
                    required
                    min={1}
                    max={500}
                    value={daily}
                    onChange={(e) => setDaily(e.target.value)}
                  />
                </Field>
              </div>
              <small>
                Use a trusted number you control. Carrier, speech, model and transfer charges may apply. The
                daily limit counts accepted calls, not minutes or charges.
              </small>
              <label className="check">
                <input
                  type="checkbox"
                  checked={contactActivity}
                  onChange={(e) => setContactActivity(e.target.checked)}
                />
                Show incoming calls on matching contacts for 30 days. Admins see the time and provider only.
              </label>
              {saved && !active && (
                <label>
                  <input required type="checkbox" /> Replace the existing phone connection
                </label>
              )}
              <div>
                <button className="btn" disabled={!modified} type="submit">
                  Save paused
                </button>
              </div>
            </fieldset>
            {saved?.enabled && (
              <div className="sd-row">
                <button className="btn" type="button" disabled={busy} onClick={() => void act('pause')}>
                  Pause {voiceNames[saved.provider]} calls
                </button>
                <small>Pause before changing settings. Your carrier route stays in place.</small>
              </div>
            )}
          </form>
          <div className="sd-section sd-hint">
            <h3>3. Route a test call</h3>
            <p>
              {twilio
                ? 'Under “A call comes in”, select Webhook and HTTP POST.'
                : 'Set the application’s answer URL to use HTTP POST with JSON.'}{' '}
              Keep a copy of your previous route. A paused connection cannot answer calls.
            </p>
            <div className="sd-row">
              <code>{guide.callback}</code>
              <CopyButton label="Copy answer URL" value={guide.callback} />
            </div>
            {!guide.callback.startsWith('https://') && (
              <p>A public HTTPS address is required for phone calls.</p>
            )}
            {active && !modified && (
              <div className="sd-row">
                {twilio && (
                  <button className="btn small" disabled={busy} onClick={() => void act('check')}>
                    Check Twilio number
                  </button>
                )}
                {!active.enabled && (
                  <button
                    className="btn primary"
                    disabled={busy || !info?.prepared || !guide.callback.startsWith('https://')}
                    onClick={() => void act('enable')}
                  >
                    Enable inbound calls
                  </button>
                )}
                {!active.enabled && (
                  <button
                    className="btn small"
                    disabled={busy}
                    onClick={() => (confirm ? void act('disconnect') : confirmChange(true))}
                  >
                    {confirm ? 'Confirm disconnect' : 'Disconnect'}
                  </button>
                )}
              </div>
            )}
            {info && (
              <small>
                Today across providers · {info.calls} accepted calls · {info.transfers} transfer requests
              </small>
            )}
          </div>
        </>
      )}
      {note && <p role="status">{note}</p>}
      {error && <p role="alert">{error}</p>}
    </section>
  )
}
