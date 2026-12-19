import { useEffect, useRef, useState } from 'react'
import { Plus, Play } from 'lucide-react'
import { http, run } from './client'
import { SupportPracticeResult } from './contracts'
import { Field } from './ui'
import { supportLimits as limits, type SupportSettings } from './support-policy'

const starters = {
  'Answer questions':
    'Answer questions briefly from our approved information. Ask one clarifying question if needed.',
  'Book consultations':
    'Help visitors choose a service and share our booking link. Never promise a time slot.',
  'Triage requests':
    'Identify the issue and ask what the customer already tried. Hand off anything that requires account access.',
}

type Props = {
  settings: SupportSettings
  edit: (patch: Partial<SupportSettings>) => void
  demo: boolean
  ready: boolean
}
function Practice({ settings, demo, ready }: Omit<Props, 'edit'>) {
  const [question, ask] = useState('')
  const [result, show] = useState<SupportPracticeResult>()
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  const input = JSON.stringify([settings, question])
  const currentInput = useRef(input)
  useEffect(() => {
    currentInput.current = input
    show(undefined)
    fail('')
  }, [input])
  useEffect(() => {
    const id = result?.id
    if (!id) return
    let active = true
    let timer: number
    async function poll() {
      try {
        const next = await run(
          http.post(SupportPracticeResult, 'support', { action: 'practice-result', id }),
        )
        if (!active) return
        if (next.pending) timer = window.setTimeout(poll, 3000)
        else show(next)
      } catch (error) {
        if (!active) return
        show(undefined)
        fail(error instanceof Error ? error.message : 'Could not check the test.')
      }
    }
    timer = window.setTimeout(poll, 3000)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [result?.id])

  async function test() {
    wait(true)
    show(undefined)
    fail('')
    try {
      const answer = await run(
        http.post(SupportPracticeResult, 'support', { action: 'practice', settings, question }),
      )
      if (input === currentInput.current) show(answer)
    } catch (error) {
      if (input === currentInput.current)
        fail(error instanceof Error ? error.message : 'Could not test this question.')
    } finally {
      wait(false)
    }
  }

  return (
    <div className="sd-hint sd-section">
      <strong>Practice privately</strong>
      <small>
        {demo
          ? 'Practice is available on your own connected installation.'
          : !ready
            ? settings.engine === 'cli'
              ? 'Connect the support runner and save Local CLI as your reply engine first. You can leave every channel off.'
              : 'Connect your API key in AI studio to try a question.'
            : 'The selected engine gets this example and the training above, including unsaved edits. No conversation is created and no customer receives a message. Model charges may apply.'}
      </small>
      <textarea
        rows={2}
        maxLength={limits.practice}
        aria-label="Practice question"
        placeholder="What happens if I need to reschedule?"
        disabled={busy || demo}
        value={question}
        onChange={(e) => ask(e.target.value)}
      />
      <div className="sd-row">
        <button
          type="button"
          className="btn small"
          disabled={busy || demo || !ready || !!result?.id || !question.trim()}
          onClick={() => void test()}
        >
          <Play size={14} /> Test reply
        </button>
        {busy && <span role="status">Asking your model…</span>}
        {result?.id && <span role="status">Waiting for your CLI. Keep the support runner running.</span>}
      </div>
      {error && <div role="alert">{error}</div>}
      {result?.handoff && (
        <div role="status">
          A team member would take over this question. Check your CLI runner if this was unexpected.
        </div>
      )}
      {result?.reply && (
        <div role="status" className="sd-test-reply">
          {result.reply}
        </div>
      )}
    </div>
  )
}

export default function SupportTraining({ settings, edit, demo, ready }: Props) {
  const faqs = settings.faqs
  function update(index: number, change: Partial<SupportSettings['faqs'][number]>) {
    edit({ faqs: faqs.map((pair, i) => (i === index ? { ...pair, ...change } : pair)) })
  }
  return (
    <>
      <div className="sd-section">
        <h3>Train your assistant</h3>
        <small>
          Use public facts and approved answers. Leave out credentials and customer details. Your model reads
          this guidance with each question.
        </small>
      </div>
      <div className="sd-section">
        <Field label="Goal">
          <textarea
            rows={2}
            maxLength={limits.goal}
            value={settings.goal}
            placeholder="What should a good conversation accomplish?"
            onChange={(e) => edit({ goal: e.target.value })}
          />
        </Field>
        {!settings.goal.trim() && (
          <div className="sd-row">
            {Object.entries(starters).map(([name, goal]) => (
              <button key={name} className="btn small" type="button" onClick={() => edit({ goal })}>
                {name}
              </button>
            ))}
          </div>
        )}
      </div>
      <div className="form-grid">
        <Field label="Business information and instructions">
          <textarea
            rows={4}
            required={settings.automatic && !faqs.length}
            value={settings.instructions}
            maxLength={limits.instructions}
            placeholder="Opening hours, services, prices, tone and approved links."
            onChange={(e) => edit({ instructions: e.target.value })}
          />
        </Field>
        <Field label="When should a person take over?">
          <textarea
            rows={4}
            value={settings.handoff}
            maxLength={limits.handoff}
            placeholder="For example, pass refunds, urgent complaints and custom quotes to our team."
            onChange={(e) => edit({ handoff: e.target.value })}
          />
        </Field>
      </div>
      <div className="sd-section">
        <div className="sd-row">
          <strong>Approved answers</strong>
          <small>
            {faqs.length} / {limits.faqs}
          </small>
          <button
            className="btn small"
            type="button"
            disabled={faqs.length >= limits.faqs}
            onClick={() => edit({ faqs: [...faqs, { question: '', answer: '' }] })}
          >
            <Plus size={14} /> Add question
          </button>
        </div>
        {faqs.map(({ question, answer }, i) => (
          <div className="sd-hint sd-section" key={i}>
            <Field label={'Question ' + (i + 1)}>
              <input
                required
                maxLength={limits.question}
                value={question}
                placeholder="Do you take walk-ins?"
                onChange={(e) => update(i, { question: e.target.value })}
              />
            </Field>
            <Field label={'Approved answer ' + (i + 1)}>
              <textarea
                rows={2}
                required
                maxLength={limits.answer}
                value={answer}
                placeholder="Appointments are required. Use our booking page to choose a time."
                onChange={(e) => update(i, { answer: e.target.value })}
              />
            </Field>
            <div className="sd-row">
              <button
                type="button"
                className="btn small"
                onClick={() => edit({ faqs: faqs.filter((_, index) => index !== i) })}
              >
                Remove question {i + 1}
              </button>
            </div>
          </div>
        ))}
      </div>
      <div className="sd-section">
        <Field label="Conversation access">
          <select
            value={settings.context}
            onChange={(e) => edit({ context: e.target.value as SupportSettings['context'] })}
          >
            <option value="latest">Latest customer message only</option>
            <option value="recent">Up to 8 recent customer and AI messages</option>
          </select>
        </Field>
        <small>
          Only messages on AI-enabled channels are shared. No access to CRM records, account changes, tools or
          team replies. The customer can type “human” to pause AI.
        </small>
      </div>
      <Practice settings={settings} demo={demo} ready={ready} />
    </>
  )
}
