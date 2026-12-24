export const checklistPermission = 'checklist:write'
export const checklistAction = 'set-checked'

type ChecklistItem = { id: string; label: string }
type Component =
  | { type: 'text'; text: string }
  | { type: 'checklist'; label: string; action: typeof checklistAction; items: ChecklistItem[] }

export interface ModuleManifest {
  schemaVersion: 1
  id: string
  version: number
  name: string
  summary: string
  permissions: Array<typeof checklistPermission>
  components: Component[]
}

export interface ModuleInstallation {
  moduleId: string
  installationId: string
  version: number
  available: boolean
  checked: Record<string, true>
}

export function exactObject(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    Object.getPrototypeOf(value) === Object.prototype &&
    Reflect.ownKeys(value).length === keys.length &&
    keys.every((key) => Object.hasOwn(value, key))
  )
}

const slug = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(value) && value.length <= 48
const text = (value: unknown, limit: number): value is string =>
  typeof value === 'string' && !!value.trim() && value.length <= limit

export function decodeModuleManifest(value: unknown): ModuleManifest {
  const invalid = () => new Error('Unsupported declarative module manifest.')
  if (
    !exactObject(value, ['schemaVersion', 'id', 'version', 'name', 'summary', 'permissions', 'components']) ||
    value.schemaVersion !== 1 ||
    !slug(value.id) ||
    typeof value.version !== 'number' ||
    !Number.isSafeInteger(value.version) ||
    value.version < 1 ||
    !text(value.name, 80) ||
    !text(value.summary, 240) ||
    !Array.isArray(value.permissions) ||
    !Array.isArray(value.components) ||
    !value.components.length ||
    value.components.length > 12
  )
    throw invalid()

  const itemIds = new Set<string>()
  const components: Component[] = value.components.map((component: unknown) => {
    if (exactObject(component, ['type', 'text']) && component.type === 'text' && text(component.text, 500))
      return { type: 'text', text: component.text }
    if (
      !exactObject(component, ['type', 'label', 'action', 'items']) ||
      component.type !== 'checklist' ||
      component.action !== checklistAction ||
      !text(component.label, 80) ||
      !Array.isArray(component.items) ||
      !component.items.length ||
      component.items.length > 24
    )
      throw invalid()
    const items = component.items.map((item: unknown) => {
      if (
        !exactObject(item, ['id', 'label']) ||
        !slug(item.id) ||
        !text(item.label, 120) ||
        itemIds.has(item.id) ||
        itemIds.size >= 48
      )
        throw invalid()
      itemIds.add(item.id)
      return { id: item.id, label: item.label }
    })
    return { type: 'checklist', action: checklistAction, label: component.label, items }
  })
  const permissions = itemIds.size ? ([checklistPermission] as const) : []
  if (!exactPermissions(value.permissions, permissions)) throw invalid()
  return {
    schemaVersion: 1,
    id: value.id,
    version: value.version,
    name: value.name,
    summary: value.summary,
    permissions: [...permissions],
    components,
  }
}

export function exactPermissions(value: unknown, required: readonly string[]) {
  return (
    Array.isArray(value) &&
    value.length === required.length &&
    required.every((permission, index) => value[index] === permission)
  )
}

export function hasChecklistItem(manifest: ModuleManifest, id: unknown): id is string {
  return (
    slug(id) &&
    manifest.components.some(
      (component) =>
        component.type === 'checklist' &&
        component.action === checklistAction &&
        component.items.some((item) => item.id === id),
    )
  )
}
