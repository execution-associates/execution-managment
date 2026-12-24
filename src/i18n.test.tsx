import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { I18nProvider, useI18n, type Messages } from './i18n'
import { languageKey, readLocale, translate } from './i18n-core'
import { LanguagePicker } from './LanguagePicker'

afterEach(() => vi.unstubAllGlobals())

function storageFixture() {
  const entries = new Map([
    [languageKey(), 'fr'],
    [languageKey('fixture-a'), 'es'],
    [languageKey('fixture-b'), 'en'],
    [languageKey('fixture-a', true), 'en'],
    [languageKey('fixture-invalid'), 'invalid'],
  ])
  return { getItem: (key: string) => entries.get(key) ?? null }
}

describe('UI language preferences', () => {
  it('reads each member and the sample workspace independently', () => {
    const storage = storageFixture()
    expect(readLocale(storage, languageKey('fixture-a'))).toBe('es')
    expect(readLocale(storage, languageKey('fixture-b'))).toBe('en')
    expect(readLocale(storage, languageKey('fixture-a', true))).toBe('en')
    expect(readLocale(storage, languageKey())).toBe('fr')
    expect(readLocale(storage, languageKey('fixture-new'))).toBe('fr')
    expect(readLocale(storage, languageKey('fixture-invalid'))).toBe('fr')
  })

  it('defaults to English when browser storage is unavailable', () => {
    const storage = {
      getItem: () => {
        throw new Error('Blocked')
      },
    }
    expect(readLocale(storage, languageKey('fixture-a'))).toBe('en')
  })

  it('interpolates unchanged record values into translated UI copy', () => {
    const messages: Messages = ['Open {name}', 'Abrir {name}', 'Ouvrir {name}']
    const values = { name: 'Qualified {stage}' }
    expect(translate('en', messages, values)).toBe('Open Qualified {stage}')
    expect(translate('es', messages, values)).toBe('Abrir Qualified {stage}')
    expect(translate('fr', messages, values)).toBe('Ouvrir Qualified {stage}')
  })

  it('renders translated UI and stable option codes for the active member', () => {
    vi.stubGlobal('window', { localStorage: storageFixture() })
    const markup = renderToStaticMarkup(
      <I18nProvider memberId="fixture-a">
        <LanguagePicker />
        <FixtureCopy />
      </I18nProvider>,
    )
    expect(markup).toContain('Idioma')
    expect(markup).toContain('Abrir')
    expect(markup).toContain('value="es" lang="es" selected=""')
    expect(markup).toContain('value="fr" lang="fr"')
  })
})

function FixtureCopy() {
  const { t } = useI18n()
  return <span>{t(['Open', 'Abrir', 'Ouvrir'])}</span>
}
