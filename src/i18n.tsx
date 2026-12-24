import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import {
  languageKey,
  languageKeyPrefix,
  readLocale,
  translate,
  type Locale,
  type Messages,
  type MessageValues,
} from './i18n-core'

export type { Locale, Messages, MessageValues } from './i18n-core'

type I18n = {
  locale: Locale
  setLocale: (locale: Locale) => void
  t: (messages: Messages, values?: MessageValues) => string
}

const I18nContext = createContext<I18n>({
  locale: 'en',
  setLocale: () => {},
  t: (messages, values) => translate('en', messages, values),
})

export function I18nProvider({
  memberId,
  demo = false,
  children,
}: {
  memberId?: string
  demo?: boolean
  children: ReactNode
}) {
  const key = languageKey(memberId, demo)
  const [preferences, setPreferences] = useState<Partial<Record<string, Locale>>>({})
  const locale =
    preferences[key] ??
    readLocale(
      {
        getItem: (storageKey) => window.localStorage.getItem(storageKey),
      },
      key,
    )

  useEffect(() => {
    function sync(event: StorageEvent) {
      const changedKey = event.key
      if (changedKey !== null && !changedKey.startsWith(languageKeyPrefix)) return
      setPreferences((previous) => {
        if (changedKey === null) return {}
        const next = { ...previous }
        delete next[changedKey]
        return next
      })
    }
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [])

  useEffect(() => {
    document.documentElement.lang = locale
  }, [locale])

  function setLocale(value: Locale) {
    setPreferences((previous) => ({ ...previous, [key]: value }))
    try {
      window.localStorage.setItem(key, value)
    } catch {
      // Keep the selection usable for this session when browser storage is blocked.
    }
  }

  return (
    <I18nContext.Provider
      value={{ locale, setLocale, t: (messages, values) => translate(locale, messages, values) }}
    >
      {children}
    </I18nContext.Provider>
  )
}

export function useI18n() {
  return useContext(I18nContext)
}
