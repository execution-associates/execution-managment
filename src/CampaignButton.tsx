import { lazy, Suspense, useState } from 'react'
import { createPortal } from 'react-dom'
import { Megaphone } from 'lucide-react'
import type { Member } from './model'
import type { Criteria } from './contact-filters'
import { campaignAccess } from './campaigns'
import { Modal } from './ui'

const Campaigns = lazy(() => import('./CampaignsPanel'))

export default function CampaignButton({
  me,
  demo,
  filters,
  disabled,
}: {
  me: Member
  demo?: boolean
  filters?: Criteria
  disabled?: boolean
}) {
  const [open, set] = useState(false)
  if (!campaignAccess(me) || demo) return null
  const close = () => set(false)
  return (
    <>
      <button
        type="button"
        className={'btn' + (filters ? ' small' : '')}
        disabled={disabled}
        onClick={() => set(true)}
      >
        <Megaphone size={16} />
        {filters?.list ? 'Start campaign' : 'Email campaigns'}
      </button>
      {open &&
        createPortal(
          <Suspense
            fallback={
              <Modal title="Email campaigns" onClose={close}>
                Loading…
              </Modal>
            }
          >
            <Campaigns filters={filters} close={close} />
          </Suspense>,
          document.body,
        )}
    </>
  )
}
