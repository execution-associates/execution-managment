import { useRef, useState, type ReactNode } from 'react'
import { FormActions, Modal } from '../ui'
import { collectionError } from './use-collection-resource'

export default function Editor({
  title,
  submit,
  close,
  save,
  children,
}: {
  title: string
  submit: string
  close: () => void
  save: () => Promise<void>
  children: ReactNode
}) {
  const pending = useRef(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const closeWhenIdle = () => {
    if (!pending.current) close()
  }

  return (
    <Modal title={title} onClose={closeWhenIdle} wide>
      <form
        className="collections-form"
        aria-busy={busy}
        onSubmit={async (event) => {
          event.preventDefault()
          if (pending.current) return
          pending.current = true
          setBusy(true)
          setError('')
          try {
            await save()
            close()
          } catch (failure) {
            setError(collectionError(failure))
          } finally {
            pending.current = false
            setBusy(false)
          }
        }}
      >
        {children}
        {error && <p role="alert">{error}</p>}
        <FormActions close={closeWhenIdle} submit={busy ? 'Saving…' : submit} disabled={busy} />
      </form>
    </Modal>
  )
}
