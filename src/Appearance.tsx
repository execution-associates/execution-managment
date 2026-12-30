import { useI18n, type Messages } from './i18n'
import { LanguagePicker } from './LanguagePicker'
import { useLayoutEffect, useState, useSyncExternalStore } from 'react'
import { Monitor, Moon, PanelLeft, PanelTop, Settings2, Sun } from 'lucide-react'
import type { PagePreview } from './page-context'

const themes = [
  ['light', ['Pacific', 'Pacific', 'Pacific'], ['Light', 'Claro', 'Clair'], Sun],
  ['dark', ['After Hours', 'After Hours', 'After Hours'], ['Dark', 'Oscuro', 'Sombre'], Moon],
  ['system', ['System', 'Sistema', 'Système'], ['Device', 'Dispositivo', 'Appareil'], Monitor],
] as const
const menus = [
  ['top', ['Top', 'Arriba', 'En haut'], PanelTop],
  ['side', ['Side', 'Lateral', 'Sur le côté'], PanelLeft],
  ['auto', ['Theme default', 'Según el tema', 'Selon le thème'], Settings2],
] as const
const missingDetailsColors = [['default'], ['deep-purple']] as const
const accents = [['default'], ['blue'], ['black'], ['teal'], ['violet']] as const
const colors: Record<(typeof accents)[number][0], Messages> = {
  default: ['Theme default', 'Según el tema', 'Selon le thème'],
  blue: ['Blue', 'Azul', 'Bleu'],
  black: ['Black', 'Negro', 'Noir'],
  teal: ['Teal', 'Verde azulado', 'Bleu sarcelle'],
  violet: ['Violet', 'Violeta', 'Violet'],
}
type Appearance = ReturnType<typeof useAppearance>

export function useMedia(media: MediaQueryList) {
  return useSyncExternalStore(
    (notify) => {
      media.addEventListener('change', notify)
      return () => media.removeEventListener('change', notify)
    },
    () => media.matches,
  )
}
const systemDark = matchMedia('(prefers-color-scheme: dark)')
const keyPrefix = 'execution-managment.appearance.'
function readChoice<T extends string>(
  key: string,
  options: readonly (readonly [T, ...unknown[]])[],
  fallback: T,
  defaultKey?: string,
): T {
  try {
    const saved = localStorage.getItem(key) ?? (defaultKey && localStorage.getItem(defaultKey))
    return options.find(([value]) => value === saved)?.[0] ?? fallback
  } catch {
    return fallback
  }
}

function usePreference<T extends string>(
  key: string,
  options: readonly (readonly [T, ...unknown[]])[],
  fallback: T,
  defaultKey?: string,
) {
  const [choices, setChoices] = useState<Record<string, T>>({})
  const preference = choices[key] ?? readChoice(key, options, fallback, defaultKey)
  useLayoutEffect(() => {
    function sync(event: StorageEvent) {
      if (!event.key || event.key === key || event.key === defaultKey) {
        setChoices((previous) => ({ ...previous, [key]: readChoice(key, options, fallback, defaultKey) }))
      }
    }
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [key, options, fallback, defaultKey])
  function choose(value: T) {
    setChoices((previous) => ({ ...previous, [key]: value }))
    try {
      localStorage.setItem(key, value)
    } catch {
      // Still allow an in-memory preference when local storage is unavailable.
    }
  }
  return [preference, choose] as const
}

export function useAppearance(memberId?: string, demo = false) {
  const [pagePreview, previewPage] = useState<PagePreview>()
  const preview = pagePreview?.appearance
  const key = keyPrefix + (demo ? 'sample' : memberId ? 'member.' + memberId : 'entry')
  const [preference, choose] = usePreference(key, themes, 'system', keyPrefix + 'entry')
  const [menu, chooseMenu] = usePreference(key + '.menu', menus, 'auto')
  const [accent, chooseAccent] = usePreference(key + '.accent', accents, 'default')
  const [missingDetails, chooseMissingDetails] = usePreference(
    key + '.missing-details',
    missingDetailsColors,
    'default',
  )
  const shownMissingDetails = preview?.missingDetails ?? missingDetails
  useLayoutEffect(() => {
    document.documentElement.dataset.missingDetails = shownMissingDetails
  }, [shownMissingDetails])
  const shownAccent = preview?.accent ?? accent
  useLayoutEffect(() => {
    document.documentElement.dataset.accent = shownAccent
  }, [shownAccent])
  const dark = useMedia(systemDark)
  const shownTheme = preview?.theme ?? preference
  const shownMenu = preview?.menu ?? menu
  const theme = shownTheme === 'system' ? (dark ? 'dark' : 'light') : shownTheme
  const position = shownMenu === 'auto' ? (theme === 'dark' ? 'side' : 'top') : shownMenu
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute('content', theme === 'dark' ? '#141416' : '#fbf6ed')
  }, [theme])
  return {
    theme,
    preference,
    choose,
    menu,
    position,
    chooseMenu,
    accent,
    chooseAccent,
    missingDetails,
    chooseMissingDetails,
    pagePreview,
    previewPage,
  } as const
}

export function ThemeSwitch({ appearance }: { appearance: Appearance }) {
  const { t } = useI18n()
  const light = appearance.theme === 'light'
  const label = light
    ? t(['Switch to After Hours (dark)', 'Cambiar a After Hours (oscuro)', 'Passer à After Hours (sombre)'])
    : t(['Switch to Pacific (light)', 'Cambiar a Pacific (claro)', 'Passer à Pacific (clair)'])
  return (
    <button
      type="button"
      className="icon-btn theme-switch"
      aria-label={label}
      title={label}
      onClick={() => appearance.choose(light ? 'dark' : 'light')}
    >
      {light ? <Moon /> : <Sun />}
    </button>
  )
}

export function MenuSwitch({ appearance }: { appearance: Appearance }) {
  const { t } = useI18n()
  const top = appearance.position === 'top'
  const label = top
    ? t(['Move menu to the side', 'Mover el menú al lateral', 'Déplacer le menu sur le côté'])
    : t(['Move menu to the top', 'Mover el menú arriba', 'Déplacer le menu en haut'])
  return (
    <button
      type="button"
      className="icon-btn menu-switch"
      aria-label={label}
      title={label}
      onClick={() => appearance.chooseMenu(top ? 'side' : 'top')}
    >
      {top ? <PanelLeft /> : <PanelTop />}
    </button>
  )
}

export function AppearanceOptions({ appearance }: { appearance: Appearance }) {
  const { t } = useI18n()
  const heading = t(['Appearance', 'Apariencia', 'Apparence'])
  const menuHeading = t(['Menu position', 'Posición del menú', 'Position du menu'])
  return (
    <div className="appearance-options">
      <h3>{heading}</h3>
      <div role="group" aria-label={heading}>
        {themes.map(([key, name, description, Icon]) => (
          <button
            type="button"
            key={key}
            aria-pressed={appearance.preference === key}
            onClick={() => appearance.choose(key)}
          >
            <Icon size={18} />
            {t(name)}
            <small>{t(description)}</small>
          </button>
        ))}
      </div>
      <h3>{menuHeading}</h3>
      <div role="group" aria-label={menuHeading}>
        {menus.map(([key, name, Icon]) => (
          <button
            type="button"
            key={key}
            aria-pressed={appearance.menu === key}
            onClick={() => appearance.chooseMenu(key)}
          >
            <Icon size={18} />
            {t(name)}
          </button>
        ))}
      </div>
      <label>
        {t(['Button color', 'Color de los botones', 'Couleur des boutons'])}
        <select
          value={appearance.accent}
          onChange={(e) => appearance.chooseAccent(e.target.value as typeof appearance.accent)}
        >
          {accents.map(([color]) => (
            <option key={color} value={color}>
              {t(colors[color])}
            </option>
          ))}
        </select>
      </label>
      <LanguagePicker />
      <small>
        {t([
          'Saved for your account in this browser.',
          'Se guarda para tu cuenta en este navegador.',
          'Enregistré pour votre compte dans ce navigateur.',
        ])}
      </small>
    </div>
  )
}
