import { useState } from 'react'
import { Plus, RefreshCw, Settings2 } from 'lucide-react'
import type { ObjectDef } from './collections-model'
import type { PageProps } from './model'
import { api, PageHeader } from './ui'
import CollectionList from './collections-ui/CollectionList'
import DefinitionEditor from './collections-ui/DefinitionEditor'
import { CollectionFeedback, EmptyCollection } from './collections-ui/Feedback'
import ManageObject from './collections-ui/ManageObject'
import ObjectRecords from './collections-ui/ObjectRecords'
import { roleChoices } from './collections-ui/PermissionEditor'
import RecordDialog from './collections-ui/RecordDialog'
import { useCollectionResource } from './collections-ui/use-collection-resource'
import './modules/work.css'
import './collections-ui/collections.css'

export default function Collections(props: PageProps) {
  if (
    props.demo ||
    (typeof location !== 'undefined' && location.hostname === 'crm-demo.execution.associates')
  ) {
    return (
      <div className="work-page">
        <PageHeader title="Custom objects" description="Track records specific to your workspace." />
        <div className="work-panel">
          <EmptyCollection
            title="Custom objects are available in your workspace"
            description="Open your own workspace to create objects, configure permissions and manage records."
          />
        </div>
      </div>
    )
  }
  return <CollectionsWorkspace key={props.me.id} {...props} />
}

function CollectionsWorkspace(props: PageProps) {
  const { data, me, go, notify } = props
  const admin = me.role === 'admin'
  const [creating, setCreating] = useState(false)
  const [selectedKey, setSelectedKey] = useState('')
  const [recordId, setRecordId] = useState('')
  const [showSettings, setShowSettings] = useState(false)
  const [showArchived, setShowArchived] = useState(false)
  const [refreshKey, setRefreshKey] = useState(0)
  const definitions = useCollectionResource<{ objects: ObjectDef[] }>(
    'collections' + (admin ? '?archived=true' : ''),
    refreshKey,
  )
  const all = definitions.data?.objects ?? []
  const visible = all.filter((object) => !object.archived || showArchived)
  const selected = visible.find(({ key }) => key === selectedKey) ?? visible[0]
  const refresh = () => setRefreshKey((key) => key + 1)
  const changed = (feedback: string) => {
    refresh()
    notify(feedback)
  }
  const canOpenLink = (target: string) =>
    target === 'contacts'
      ? admin || me.access.includes('Contacts')
      : target === 'deals'
        ? admin || me.access.includes('Pipeline')
        : all.some(({ key, archived }) => key === target && !archived)
  const openLink = (target: string, id: string) => {
    if (target === 'contacts' || target === 'deals') {
      setRecordId('')
      go(target === 'contacts' ? 'Contacts' : 'Pipeline', id)
    } else {
      setSelectedKey(target)
      setRecordId(id)
    }
  }
  const newObject = (
    <button type="button" className="btn primary" onClick={() => setCreating(true)}>
      <Plus size={16} aria-hidden="true" /> New object
    </button>
  )

  return (
    <div className="work-page">
      <PageHeader
        title="Custom objects"
        description="Track records specific to your workspace."
        actions={admin ? newObject : undefined}
      />
      <CollectionFeedback
        loading={definitions.loading}
        error={definitions.error}
        retry={definitions.reload}
      />
      {admin && all.some(({ archived }) => archived) && (
        <label className="collections-check">
          <input
            type="checkbox"
            checked={showArchived}
            onChange={(event) => {
              setShowArchived(event.target.checked)
              setRecordId('')
            }}
          />
          Show archived objects
        </label>
      )}
      {selected ? (
        <div className="collections-layout">
          <CollectionList
            objects={visible.map(({ key, plural, archived }) => ({
              id: key,
              name: plural + (archived ? ' (archived)' : ''),
            }))}
            selected={selected.key}
            select={(key) => {
              setSelectedKey(key)
              setRecordId('')
            }}
          />
          <section className="collections-content" aria-label={selected.plural}>
            <div className="work-panel">
              <div className="work-panel-head collections-wrap">
                <div>
                  <h2>{selected.plural}</h2>
                  {selected.description && <p>{selected.description}</p>}
                </div>
                <div className="work-inline work-inline-wrap">
                  <button
                    type="button"
                    className="work-button"
                    disabled={definitions.loading}
                    onClick={refresh}
                  >
                    <RefreshCw size={15} aria-hidden="true" /> Refresh
                  </button>
                  {selected.can.manage && !selected.archived && (
                    <button
                      type="button"
                      className="work-button"
                      aria-expanded={showSettings}
                      onClick={() => setShowSettings(!showSettings)}
                    >
                      <Settings2 size={15} aria-hidden="true" /> Object settings
                    </button>
                  )}
                </div>
              </div>
            </div>
            {selected.can.manage && (showSettings || selected.archived) && (
              <ManageObject
                key={selected.key}
                object={selected}
                objects={all}
                roles={roleChoices(data.customRoles)}
                changed={changed}
                loading={definitions.loading || !!definitions.error}
              />
            )}
            {!selected.archived && (
              <ObjectRecords
                key={selected.key}
                object={selected}
                props={props}
                open={setRecordId}
                refreshKey={refreshKey}
              />
            )}
          </section>
        </div>
      ) : (
        definitions.data && (
          <div className="work-panel">
            <EmptyCollection
              title="No custom objects yet"
              description={
                admin
                  ? 'Create an object to define fields and start tracking records.'
                  : 'Custom objects you can access will appear here.'
              }
            />
          </div>
        )
      )}
      {creating && (
        <DefinitionEditor
          close={() => setCreating(false)}
          save={async (definition) => {
            const { object } = await api<{ object: ObjectDef }>('collections', definition)
            setSelectedKey(object.key)
            setRecordId('')
            setShowSettings(true)
            changed('Object created')
          }}
        />
      )}
      {recordId && selected && !selected.archived && (
        <RecordDialog
          key={selected.key + ':' + recordId}
          id={recordId}
          object={selected}
          members={data.members}
          memberId={me.id}
          canOpenLink={canOpenLink}
          openLink={openLink}
          close={() => setRecordId('')}
          changed={changed}
        />
      )}
    </div>
  )
}
