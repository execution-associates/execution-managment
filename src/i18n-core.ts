export const locales = ['en', 'es', 'fr'] as const
export type Locale = (typeof locales)[number]
export type Messages = readonly [string, string, string]
export type MessageValues = Readonly<Record<string, string | number>>
export const languageKeyPrefix = 'execution-managment.language.'

export function isLocale(value: unknown): value is Locale {
  return locales.some((locale) => locale === value)
}

export function languageKey(memberId?: string, demo = false) {
  const scope = demo ? 'sample' : memberId ? 'member.' + memberId : 'entry'
  return languageKeyPrefix + scope
}

export function readLocale(storage: Pick<Storage, 'getItem'>, key: string): Locale {
  try {
    const saved = storage.getItem(key)
    if (isLocale(saved)) return saved
    const entry = storage.getItem(languageKey())
    return isLocale(entry) ? entry : 'en'
  } catch {
    return 'en'
  }
}

export function translate(locale: Locale, messages: Messages, values?: MessageValues) {
  const message = messages[locales.indexOf(locale)] ?? messages[0]
  return values
    ? message.replace(/\{(\w+)\}/g, (token, key: string) =>
        Object.hasOwn(values, key) ? String(values[key]) : token,
      )
    : message
}
