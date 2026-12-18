import { useLayoutEffect, useState, useSyncExternalStore } from 'react'
import { Monitor, Moon, PanelLeft, PanelTop, Settings2, Sun } from 'lucide-react'

const themes = [
  ['light', 'Pacific', 'Light', Sun],
  ['dark', 'After Hours', 'Dark', Moon],
  ['system', 'System', 'Device', Monitor],
] as const
const menus = [
  ['top', 'Top', PanelTop],
  ['side', 'Side', PanelLeft],
  ['auto', 'Theme default', Settings2],
] as const
const accents = [['default'], ['blue'], ['black'], ['teal'], ['violet']] as const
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
  const key = keyPrefix + (demo ? 'sample' : memberId ? 'member.' + memberId : 'entry')
  const [preference, choose] = usePreference(key, themes, 'system', keyPrefix + 'entry')
  const [menu, chooseMenu] = usePreference(key + '.menu', menus, 'auto')
  const [accent, chooseAccent] = usePreference(key + '.accent', accents, 'default')
  useLayoutEffect(() => {
    document.documentElement.dataset.accent = accent
  }, [accent])
  const dark = useMedia(systemDark)
  const theme = preference === 'system' ? (dark ? 'dark' : 'light') : preference
  const position = menu === 'auto' ? (theme === 'dark' ? 'side' : 'top') : menu
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = theme
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute('content', theme === 'dark' ? '#141416' : '#fbf6ed')
  }, [theme])
  return { theme, preference, choose, menu, position, chooseMenu, accent, chooseAccent } as const
}

export function ThemeSwitch({ appearance }: { appearance: Appearance }) {
  const light = appearance.theme === 'light'
  const label = light ? 'Switch to After Hours (dark)' : 'Switch to Pacific (light)'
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
  const top = appearance.position === 'top'
  const label = top ? 'Move menu to the side' : 'Move menu to the top'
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
  return (
    <div className="appearance-options">
      <h3>Appearance</h3>
      <div role="group" aria-label="Appearance">
        {themes.map(([key, name, description, Icon]) => (
          <button
            type="button"
            key={key}
            aria-pressed={appearance.preference === key}
            onClick={() => appearance.choose(key)}
          >
            <Icon size={18} />
            {name}
            <small>{description}</small>
          </button>
        ))}
      </div>
      <h3>Menu position</h3>
      <div role="group" aria-label="Menu position">
        {menus.map(([key, name, Icon]) => (
          <button
            type="button"
            key={key}
            aria-pressed={appearance.menu === key}
            onClick={() => appearance.chooseMenu(key)}
          >
            <Icon size={18} />
            {name}
          </button>
        ))}
      </div>
      <label>
        Button color
        <select
          value={appearance.accent}
          onChange={(e) => appearance.chooseAccent(e.target.value as typeof appearance.accent)}
        >
          {accents.map(([color]) => (
            <option key={color} value={color}>
              {color === 'default' ? 'Theme default' : color[0].toUpperCase() + color.slice(1)}
            </option>
          ))}
        </select>
      </label>
      <small>Saved for your account in this browser.</small>
    </div>
  )
}
