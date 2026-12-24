import { useI18n } from './i18n'
import { isLocale, locales, type Locale } from './i18n-core'

const names: Record<Locale, string> = { en: 'English', es: 'Español', fr: 'Français' }

export function LanguagePicker() {
  const { locale, setLocale, t } = useI18n()
  return (
    <label>
      {t(['Language', 'Idioma', 'Langue'])}{' '}
      <select
        value={locale}
        onChange={(event) => {
          const value = event.currentTarget.value
          if (isLocale(value)) setLocale(value)
        }}
      >
        {locales.map((value) => (
          <option key={value} value={value} lang={value}>
            {names[value]}
          </option>
        ))}
      </select>
    </label>
  )
}
