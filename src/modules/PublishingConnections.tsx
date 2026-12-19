import { useState } from 'react'
import { ArrowUpRight, ChevronRight, Sparkles } from 'lucide-react'
import { hostedDemo } from '../AIConnections'
import {
  directKeys,
  names,
  publisherDetails,
  publisherNetworks,
  publisherPrices,
  publishers,
  publishingPrompt,
  type Provider,
  type Status,
} from '../providers'
import { CopyButton, Modal } from '../ui'
import './publishing.css'

const formats = { instagram: 'JPEG & Reels', facebook: 'Text & photos', linkedin: 'Text', x: 'Text' }

export default function PublishingConnections({
  status,
  choose,
  close,
  ask,
  demo,
}: {
  status?: Status | null
  choose: (key: Provider) => void
  close: () => void
  ask?: (text: string) => void
  demo: boolean
}) {
  const [show, expand] = useState(false)
  const prompt = publishingPrompt(publishers.filter((k) => status?.configured[k]))
  const chat = ask && !demo && !hostedDemo
  return (
    <Modal wide title="Publishing connections" onClose={close}>
      <div className="publish-options stack">
        <div className="publish-assist">
          <div>
            <strong>Which service fits your team?</strong>
            <small>Compare plans by network, profiles and posting volume.</small>
          </div>
          <div className="publish-actions">
            <button
              type="button"
              className="btn primary small"
              aria-expanded={chat ? undefined : show}
              onClick={() => {
                if (chat) {
                  close()
                  ask(prompt)
                } else expand(!show)
              }}
            >
              <Sparkles size={15} />
              Help me decide
            </button>
            <CopyButton label="Copy AI prompt" value={prompt} />
          </div>
          {!chat && show && (
            <label className="field">
              Paste this prompt into Claude, ChatGPT or your preferred AI.
              <textarea rows={6} readOnly value={prompt} onFocus={(e) => e.target.select()} />
            </label>
          )}
        </div>
        <section>
          <h3>Publishing services</h3>
          <p>
            AdaptlyPost, RobinReach and Zernio all publish to {publisherNetworks} here. Choose the account on
            each post.
          </p>
          <details>
            <summary>Compare supported post formats</summary>
            <ul>
              <li>
                Facebook Pages, LinkedIn and X take text, a photo or a video. Check X fees and publishing
                limits.
              </li>
              <li>
                Google Business Profile takes standard text updates with one optional photo. Check the
                location before scheduling.
              </li>
              <li>Instagram requires a photo or video.</li>
              <li>
                All three support TikTok video. AdaptlyPost supports commercial disclosures. RobinReach uses
                profile defaults for noncommercial videos only. Zernio also supports photos and checks creator
                settings.
              </li>
            </ul>
          </details>
          {publishers.map((key) => (
            <div className="publish-service" key={key}>
              <button type="button" aria-label={names[key]} onClick={() => choose(key)}>
                <span>
                  <strong>{names[key]}</strong>
                  {status?.configured[key] && <em>Manage</em>}
                  <ChevronRight size={15} />
                </span>
                <small>{publisherDetails[key]}</small>
              </button>
              <a
                className="link"
                aria-label={names[key] + ' pricing'}
                target="_blank"
                rel="noreferrer"
                href={publisherPrices[key]}
              >
                Pricing <ArrowUpRight size={14} />
              </a>
            </div>
          ))}
        </section>
        <section>
          <h3>Connect directly</h3>
          <p>Use your own developer credentials for one account per network.</p>
          <div className="publish-direct">
            {directKeys.map((key) => (
              <button type="button" key={key} aria-label={names[key]} onClick={() => choose(key)}>
                <span>
                  {names[key]}
                  <ChevronRight size={15} />
                </span>
                <small>
                  {status?.configured[key] ? 'Manage · ' : ''}
                  {formats[key]}
                </small>
              </button>
            ))}
          </div>
        </section>
      </div>
    </Modal>
  )
}
