import { CopyButton } from './ui'
import { sourceGuide, sourcePrompt } from './update-check'

export default function SourceGuide() {
  return (
    <details className="source-guide">
      <summary>Keep your CRM code on GitHub (recommended)</summary>
      <div className="stack">
        <p>
          A private repository gives your company a history of code changes you can review or undo. Keep
          separate backups of your records, files and settings.
        </p>
        <p>
          Paste this into Codex or Claude Code on the computer you use to maintain the CRM. Your agent can
          check for an existing repository and help you set one up.
        </p>
        <div className="actions">
          <CopyButton label="Copy GitHub setup prompt" value={sourcePrompt} />
          <a href="https://github.com/signup" target="_blank" rel="noreferrer">
            Create GitHub account ↗
          </a>
          <a href={sourceGuide} target="_blank" rel="noreferrer">
            Setup guide ↗
          </a>
        </div>
        <details>
          <summary>Read the prompt</summary>
          <p>{sourcePrompt}</p>
        </details>
      </div>
    </details>
  )
}
