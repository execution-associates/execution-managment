import { LayoutGrid } from 'lucide-react'

export default function CollectionList({
  objects,
  selected,
  select,
}: {
  objects: { id: string; name: string }[]
  selected: string
  select: (id: string) => void
}) {
  return (
    <nav className="work-panel collections-sidebar" aria-label="Custom objects">
      <h2>Objects</h2>
      <ul>
        {objects.map(({ id, name }) => (
          <li key={id}>
            <button type="button" aria-current={selected === id} onClick={() => select(id)}>
              <LayoutGrid size={16} aria-hidden="true" />
              {name}
            </button>
          </li>
        ))}
      </ul>
    </nav>
  )
}
