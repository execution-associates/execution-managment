import { CutoverPlan, PlanReview, TransitionNotice } from './CutoverPlan'
import { blankPlan, chatBrief, hasAnswers, holdDeals, planBrief, preferences, type Plan } from './cutover'
import type { Schema } from 'effect'
import { useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  CircleCheck,
  Download,
  FileSpreadsheet,
  Info,
  LoaderCircle,
  Pause,
  Play,
  Plug,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  TriangleAlert,
  Unplug,
  Upload,
} from 'lucide-react'
import { http, run } from './client'
import {
  ImportBatchResult,
  ImportPipelines,
  ImportSourcePage,
  ImportSourceStatus,
} from './contracts'
import { CopyButton, Modal } from './ui'
import {
  analyzeCsv,
  apiSystems,
  assignTarget,
  Batcher,
  buildGuidePrompt,
  buildRow,
  byteSize,
  checkMapping,
  clearCheckpoint,
  columnFor,
  defaultMapping,
  entityTargets,
  exportInstructions,
  fileMeta,
  fromApiRow,
  isKeepableExtra,
  loadCheckpoint,
  MAX_BATCH_BYTES,
  pipelinesFromStages,
  sameFile,
  saveCheckpoint,
  sourceIdentity,
  streamCsv,
  systemLabels,
  systemName,
  targetLabels,
  type Checkpoint,
  type CrmSystem,
  type CsvAnalysis,
  type Entity,
  type EntityProgress,
  type ImportRow,
  type Mapping,
  type PipelinePlan,
  type Target,
} from './import-csv'
import './import-module.css'

type Props = {
  onClose: () => void
  refresh: () => Promise<void>
  ask: (prompt: string) => void
  demo: boolean
}
type Step = 'source' | 'plan' | 'data' | 'map' | 'review' | 'run'
type Method = 'csv' | 'api'
type ApiSource = 'highlevel' | 'hubspot'
type CsvSlot = { file: File; analysis: CsvAnalysis; mapping: Mapping; stageCols: string }
type BatchResult = {
  imported: number
  skipped: number
  invalid: number
  issues: { row: number; reason: string }[]
  replayed: boolean
}
type Issue = { entity: Entity; where: string; reason: string }
type RunStatus = 'idle' | 'running' | 'paused' | 'error' | 'done'

const steps: { id: Step; label: string }[] = [
  { id: 'source', label: 'Source' },
  { id: 'plan', label: 'Plan' },
  { id: 'data', label: 'Data' },
  { id: 'map', label: 'Map' },
  { id: 'review', label: 'Review' },
  { id: 'run', label: 'Import' },
]
const systemBlurb: Record<CrmSystem, string> = {
  highlevel: 'CSV export or API connection',
  hubspot: 'CSV export or private app connection',
  salesforce: 'Report or data export CSV files',
  other: 'Any CRM that exports CSV',
}
const entityLabel: Record<Entity, string> = { contacts: 'Contacts', deals: 'Deals' }
const MAX_ISSUES = 1000
const RETRIES = [1000, 3000, 8000]

const keySteps: Record<ApiSource, string[]> = {
  highlevel: [
    'Open the sub-account to import from, then Settings > Private Integrations (enable it in Labs if it is missing).',
    'Create an integration with only the contacts.readonly and opportunities.readonly scopes. Nothing here writes back to GoHighLevel.',
    'Copy the token (it is shown once) and the Location ID, the value after /location/ in the sub-account address bar.',
  ],
  hubspot: [
    'Open Development > Keys > Service keys and create a key. An existing legacy private app token also works.',
    'Add only the read scopes crm.objects.contacts.read, crm.objects.deals.read and crm.schemas.deals.read.',
    'Copy the key (it starts with pat-). HubSpot menu names can vary by account.',
  ],
}

function wait(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) return reject(new DOMException('Paused', 'AbortError'))
    const t = setTimeout(resolve, ms)
    signal.addEventListener(
      'abort',
      () => (clearTimeout(t), reject(new DOMException('Paused', 'AbortError'))),
      {
        once: true,
      },
    )
  })
}
async function withRetry<T>(
  fn: () => Promise<T>,
  signal: AbortSignal,
  onRetry: (n: number, e: Error) => void,
) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn()
    } catch (e) {
      if (signal.aborted || (e as Error).name === 'AbortError') throw e
      if (attempt >= RETRIES.length) throw e
      onRetry(attempt + 1, e as Error)
      await wait(RETRIES[attempt], signal)
    }
  }
}
const isAbort = (e: unknown) => (e as Error)?.name === 'AbortError'
const fmt = (n: number) => n.toLocaleString('en-US')
const newProgress = (): EntityProgress => ({
  runId: crypto.randomUUID(),
  batch: 0,
  offset: 0,
  done: false,
  imported: 0,
  skipped: 0,
  invalid: 0,
})

export default function ImportModule({ onClose, refresh, ask, demo }: Props) {
  const [step, go] = useState<Step>('source')
  const [system, setSystem] = useState<CrmSystem>('other')
  const [customName, setCustomName] = useState('')
  const [method, setMethod] = useState<Method>('csv')
  const [wanted, setWanted] = useState<Record<Entity, boolean>>({ contacts: true, deals: true })
  const [plan, setPlan] = useState(blankPlan)
  const [finalPass, setFinalPass] = useState(false)
  const [previous, setPrevious] = useState<Checkpoint['progress']>({})
  const [slots, setSlots] = useState<Partial<Record<Entity, CsvSlot>>>({})
  const [analyzing, setAnalyzing] = useState<Partial<Record<Entity, number>>>({})
  const [tab, setTab] = useState<Entity>('contacts')
  const [connected, setConnected] = useState<{ connected: boolean; locationId?: string }>()
  const [key, setKey] = useState('')
  const [locationId, setLocationId] = useState('')
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [apiPreview, setApiPreview] = useState<Partial<Record<Entity, Record<string, string>[]>>>({})
  const [apiPipelines, setApiPipelines] = useState<PipelinePlan[]>([])
  const [keepExtras, setKeepExtras] = useState(true)
  const [approvePipelines, setApprovePipelines] = useState(false)
  const [confirmed, setConfirmed] = useState(false)
  const [resume, setResume] = useState<Checkpoint | undefined>(() => loadCheckpoint())
  const [progress, setProgress] = useState<Partial<Record<Entity, EntityProgress>>>({})
  const [progressKey, setProgressKey] = useState('')
  const [current, setCurrent] = useState<Entity>()
  const [status, setStatus] = useState<RunStatus>('idle')
  const [runError, setRunError] = useState('')
  const [retryNote, setRetryNote] = useState('')
  const [issues, setIssues] = useState<Issue[]>([])
  const [started, setStarted] = useState(0)
  const [processedSinceStart, setProcessedSinceStart] = useState(0)
  const abort = useRef<AbortController | undefined>(undefined)
  const analyzeAbort = useRef<Partial<Record<Entity, AbortController>>>({})
  const issueCount = useRef(0)

  const locked = finalPass || Object.keys(progress).length > 0
  const held = holdDeals(plan)
  const createStages = approvePipelines && !held && !finalPass
  function updatePlan(next: Plan) {
    if (holdDeals(next)) setApprovePipelines(false)
    setConfirmed(false)
    setPlan(next)
  }
  useEffect(() => {
    if (step !== 'review') setConfirmed(false)
  }, [step])
  const canApi = apiSystems.includes(system)
  const apiSource = system as ApiSource
  const source = method === 'api' ? apiSource : sourceIdentity(system, customName)
  const name = plan.crm === 'no' ? customName.trim() || 'your files' : systemName(system, customName)
  const entities = (['contacts', 'deals'] as Entity[]).filter((e) => wanted[e])
  const running = status === 'running'

  useEffect(() => () => abort.current?.abort(), [])
  useEffect(() => {
    if (!canApi && method === 'api') setMethod('csv')
  }, [canApi, method])
  useEffect(() => {
    if (!entities.includes(tab) && entities[0]) setTab(entities[0])
  }, [entities.join(), tab])

  // ------------------------------------------------------------ AI guide

  const guidePrompt = useMemo(
    () =>
      buildGuidePrompt({
        system,
        customName,
        method,
        entities,
        columns:
          method === 'csv'
            ? Object.fromEntries(entities.map((e) => [e, slots[e]?.analysis.headers || []]))
            : Object.fromEntries(
                entities.map((e) => [e, [...new Set((apiPreview[e] || []).flatMap((r) => Object.keys(r)))]]),
              ),
        stages: stageGroups(),
        plan,
      }),
    [system, customName, method, entities.join(), slots, apiPreview, apiPipelines, plan],
  )
  function stageGroups() {
    if (method === 'api')
      return apiPipelines.map((p) => ({ pipeline: p.name, stages: p.stages.map((s) => s.name) }))
    return slots.deals?.analysis.stages || []
  }
  const pipelines: PipelinePlan[] =
    method === 'api' ? apiPipelines : pipelinesFromStages(slots.deals?.analysis.stages || [])

  function guideButtons(compact = false) {
    return (
      <div className="imp-guide-actions">
        <button
          type="button"
          className={'btn primary' + (compact ? ' small' : '')}
          onClick={() => ask(chatBrief(guidePrompt, plan))}
        >
          <Sparkles /> Guide me with AI
        </button>
        <CopyButton value={guidePrompt} label="Copy prompt for another chat" />
      </div>
    )
  }

  // ----------------------------------------------------------------- CSV

  async function chooseFile(entity: Entity, file: File | undefined) {
    if (!file) return
    analyzeAbort.current[entity]?.abort()
    const controller = new AbortController()
    analyzeAbort.current[entity] = controller
    setError('')
    setAnalyzing((a) => ({ ...a, [entity]: 0 }))
    try {
      const restored = (resume?.progress[entity] || progress[entity] || previous[entity])?.mapping
      let mapping: Mapping | undefined
      const pick = (headers: string[]) =>
        (mapping ??=
          restored && headers.length === Object.keys(restored).length && headers.every((h) => h in restored)
            ? restored
            : defaultMapping(headers, entity, system))
      const analysis = await analyzeCsv(file, {
        signal: controller.signal,
        onProgress: (n) => setAnalyzing((a) => ({ ...a, [entity]: n })),
        mapping: entity === 'deals' ? pick : undefined,
      })
      if (!analysis.headers.length) throw new Error(file.name + ' has no header row.')
      const final = pick(analysis.headers)
      setSlots((s) => ({ ...s, [entity]: { file, analysis, mapping: final, stageCols: stageKey(final) } }))
    } catch (e) {
      if (!isAbort(e)) setError((e as Error).message || 'Could not read ' + file.name)
    } finally {
      setAnalyzing((a) => {
        const next = { ...a }
        delete next[entity]
        return next
      })
    }
  }
  const stageKey = (m: Mapping) => (columnFor(m, 'pipeline') || '') + '\u0001' + (columnFor(m, 'stage') || '')
  async function rescanStages(file: File, mapping: Mapping, base: CsvAnalysis, signal?: AbortSignal) {
    if (!columnFor(mapping, 'stage')) return { ...base, stages: [], truncatedStages: false }
    const scanned = await analyzeCsv(file, { mapping: () => mapping, sampleSize: 0, signal })
    return { ...base, stages: scanned.stages, truncatedStages: scanned.truncatedStages }
  }
  function setMapping(entity: Entity, column: string, target: Target) {
    setSlots((s) => {
      const slot = s[entity]
      return slot ? { ...s, [entity]: { ...slot, mapping: assignTarget(slot.mapping, column, target) } } : s
    })
  }
  // Re-collect stage labels when the deal pipeline/stage columns change.
  useEffect(() => {
    const slot = slots.deals
    if (!slot || stageKey(slot.mapping) === slot.stageCols) return
    const controller = new AbortController()
    const key = stageKey(slot.mapping)
    rescanStages(slot.file, slot.mapping, slot.analysis, controller.signal)
      .then((analysis) =>
        setSlots((s) =>
          s.deals?.file === slot.file ? { ...s, deals: { ...s.deals, analysis, stageCols: key } } : s,
        ),
      )
      .catch(() => {})
    return () => controller.abort()
  }, [slots.deals?.mapping])

  // ----------------------------------------------------------------- API

  function sourceCall<S extends Schema.Decoder<unknown>>(
    schema: S,
    body: Record<string, unknown>,
    signal?: AbortSignal,
  ) {
    return run(http.post(schema, 'import/source', { source: apiSource, ...body }, signal))
  }
  useEffect(() => {
    if (step !== 'data' || method !== 'api' || demo) return
    let live = true
    setConnected(undefined)
    sourceCall(ImportSourceStatus, { action: 'status' })
      .then((r) => live && setConnected(r))
      .catch((e) => live && (setConnected({ connected: false }), setError(e.message)))
    return () => {
      live = false
    }
  }, [step, method, system, demo])
  async function connect() {
    if (demo || !key.trim()) return
    setBusy('connect')
    setError('')
    try {
      const r = await sourceCall(ImportSourceStatus, {
        action: 'connect',
        key: key.trim(),
        ...(apiSource === 'highlevel' ? { locationId: locationId.trim() } : {}),
      })
      setConnected(r)
      if (!r.connected) setError('The connection was not accepted. Check the key and its scopes.')
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setKey('')
      setBusy('')
    }
  }
  async function disconnect() {
    setBusy('disconnect')
    setError('')
    try {
      await sourceCall(ImportSourceStatus, { action: 'disconnect' })
      setConnected({ connected: false })
      setApiPreview({})
      setApiPipelines([])
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy('')
    }
  }
  async function loadApiPreview() {
    setBusy('preview')
    setError('')
    try {
      const next: Partial<Record<Entity, Record<string, string>[]>> = {}
      for (const entity of entities) {
        const page = await sourceCall(ImportSourcePage, { action: 'page', entity })
        next[entity] = (page.rows || []).slice(0, 5)
      }
      setApiPreview(next)
      if (wanted.deals) {
        const r = await sourceCall(ImportPipelines, { action: 'pipelines' })
        setApiPipelines(r.pipelines || [])
      } else setApiPipelines([])
      go('map')
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy('')
    }
  }

  // --------------------------------------------------------------- Resume

  function prepareFinal(c: Pick<Checkpoint, 'progress'>) {
    setFinalPass(true)
    setPrevious(c.progress)
    setResume(undefined)
    setProgress({})
    setProgressKey('')
    setApprovePipelines(false)
    setConfirmed(false)
    setStatus('idle')
    setSlots({})
    setApiPreview({})
    setApiPipelines([])
    setIssues([])
    setError('')
    go('data')
  }
  function restore(c: Checkpoint) {
    setPlan({ ...blankPlan(), ...preferences(c.preferences ?? { decisions: {} }) })
    setFinalPass(!!c.finalPass)
    setSystem(c.system)
    setCustomName(c.customName || '')
    setMethod(c.method)
    setWanted({ contacts: c.entities.includes('contacts'), deals: c.entities.includes('deals') })
    setKeepExtras(c.keepExtras)
    if (c.pendingFinal) {
      prepareFinal(c)
      return
    }
    setApprovePipelines(c.pipelinesApproved)
    setProgress(c.progress)
    setProgressKey(c.source + '|' + c.method)
    go('data')
  }
  function discardResume() {
    clearCheckpoint()
    setResume(undefined)
    setProgress({})
    setProgressKey('')
    setConfirmed(false)
  }
  const resumeMismatch = (entity: Entity) => {
    const meta = resume?.progress[entity]?.file
    const slot = slots[entity]
    return !!(resume && method === 'csv' && meta && slot && !sameFile(meta, slot.file))
  }

  // ------------------------------------------------------------ Validity

  const checks = Object.fromEntries(
    entities.map((e) => [e, method === 'csv' && slots[e] ? checkMapping(slots[e]!.mapping, e) : undefined]),
  ) as Partial<Record<Entity, ReturnType<typeof checkMapping>>>
  const dataReady =
    entities.length > 0 &&
    (method === 'csv'
      ? entities.every((e) => slots[e] && !resumeMismatch(e)) && Object.keys(analyzing).length === 0
      : !!connected?.connected)
  const mapReady = method === 'api' || entities.every((e) => checks[e]?.ok)
  const totalRows =
    method === 'csv' ? entities.reduce((n, e) => n + (slots[e]?.analysis.total || 0), 0) : undefined
  const sourceReady = entities.length > 0
  const canGo = (s: Step): boolean => {
    const order = steps.findIndex((x) => x.id === s)
    if (running || status === 'done') return s === 'run'
    if (locked && s === 'source') return false
    if (order >= 1 && !sourceReady) return false
    if (order >= 3 && !dataReady) return false
    if (order >= 4 && !mapReady) return false
    if (order >= 5 && status === 'idle') return false
    return true
  }

  // ------------------------------------------------------------- Running

  function checkpoint(next: Partial<Record<Entity, EntityProgress>>, pendingFinal = false) {
    saveCheckpoint({
      v: 1,
      system,
      customName: system === 'other' ? customName.trim() : undefined,
      source,
      method,
      entities,
      preferences: preferences(plan),
      finalPass,
      pendingFinal,
      pipelinesApproved: createStages,
      keepExtras,
      progress: next,
      updatedAt: '',
    })
  }
  function addIssues(list: Issue[]) {
    if (!list.length || issueCount.current >= MAX_ISSUES) return
    const room = MAX_ISSUES - issueCount.current
    const take = list.slice(0, room)
    issueCount.current += take.length
    setIssues((all) => [...all, ...take])
  }

  async function start() {
    if (demo || running) return
    const controller = new AbortController()
    abort.current = controller
    setStatus('running')
    setRunError('')
    setRetryNote('')
    go('run')
    setStarted(Date.now())
    setProcessedSinceStart(0)
    const state: Partial<Record<Entity, EntityProgress>> = {}
    const key = source + '|' + method
    const reuse = progressKey === key
    setProgressKey(key)
    for (const e of entities) {
      const prior = reuse ? progress[e] : undefined
      const fresh = newProgress()
      state[e] =
        prior && (method === 'api' || !prior.file || (slots[e] && sameFile(prior.file, slots[e]!.file)))
          ? { ...prior }
          : fresh
      if (method === 'csv' && slots[e]) {
        state[e] = {
          ...state[e]!,
          file: fileMeta(slots[e]!.file),
          mapping: slots[e]!.mapping,
          total: slots[e]!.analysis.total,
        }
      }
    }
    setProgress({ ...state })
    checkpoint(state)
    setResume(undefined)
    try {
      for (const entity of entities) {
        if (state[entity]!.done) continue
        setCurrent(entity)
        const update = (p: EntityProgress) => {
          state[entity] = p
          setProgress({ ...state })
          checkpoint(state)
        }
        if (method === 'csv') await runCsv(entity, state[entity]!, update, controller.signal)
        else await runApi(entity, state[entity]!, update, controller.signal)
        update({ ...state[entity]!, done: true })
      }
      setStatus('done')
      setCurrent(undefined)
      if (plan.live && !finalPass) checkpoint(state, true)
      else clearCheckpoint()
      await refresh().catch(() => {})
    } catch (e) {
      if (isAbort(e)) setStatus('paused')
      else {
        setStatus('error')
        setRunError((e as Error).message || 'The import stopped.')
      }
    } finally {
      setRetryNote('')
      if (abort.current === controller) abort.current = undefined
    }
  }
  function pause() {
    abort.current?.abort()
  }

  async function sendBatch(
    entity: Entity,
    p: EntityProgress,
    rows: ImportRow[],
    signal: AbortSignal,
  ): Promise<BatchResult> {
    const body: Record<string, unknown> = {
      action: 'batch',
      source,
      entity,
      runId: p.runId,
      batch: p.batch,
      rows,
    }
    if (entity === 'deals' && held) body.holdDeals = true
    if (p.batch === 0 && entity === 'deals' && createStages && pipelines.length) body.pipelines = pipelines
    const result = await withRetry(
      () => run(http.post(ImportBatchResult, 'import', body, signal)),
      signal,
      (n, e) =>
        setRetryNote(
          `Retrying batch ${p.batch + 1} (attempt ${n + 1} of ${RETRIES.length + 1}): ${e.message}`,
        ),
    )
    setRetryNote('')
    return result
  }
  const workflowBrief = planBrief(plan, true)
  const pipelineBytes = () => (createStages && pipelines.length ? byteSize(pipelines) : 0)

  async function runCsv(
    entity: Entity,
    initial: EntityProgress,
    update: (p: EntityProgress) => void,
    signal: AbortSignal,
  ) {
    const slot = slots[entity]!
    let p = initial
    const batcher = new Batcher<ImportRow>()
    if (p.batch === 0 && entity === 'deals') batcher.reserve(pipelineBytes())
    let pendingInvalid: { index: number; reason: string }[] = []
    let lastIndex = p.offset - 1
    const flush = async (batch: { rows: ImportRow[]; sources: number[] }, upto: number) => {
      const local = pendingInvalid.filter((x) => x.index < upto)
      pendingInvalid = pendingInvalid.filter((x) => x.index >= upto)
      let r: BatchResult = { imported: 0, skipped: 0, invalid: 0, issues: [], replayed: false }
      if (batch.rows.length) r = await sendBatch(entity, p, batch.rows, signal)
      const list: Issue[] = [
        ...local.map((x) => ({ entity, where: 'Row ' + fmt(x.index + 2), reason: x.reason })),
        ...(r.issues || []).map((x) => ({
          entity,
          where:
            batch.sources[x.row] !== undefined
              ? 'Row ' + fmt(batch.sources[x.row] + 2)
              : 'Batch ' + (p.batch + 1),
          reason: x.reason,
        })),
      ]
      addIssues(list)
      p = {
        ...p,
        batch: batch.rows.length ? p.batch + 1 : p.batch,
        offset: upto,
        imported: p.imported + (r.imported || 0),
        skipped: p.skipped + (r.skipped || 0),
        invalid: p.invalid + (r.invalid || 0) + local.length,
      }
      setProcessedSinceStart((n) => n + batch.rows.length + local.length)
      update(p)
    }
    for await (const rec of streamCsv(slot.file, { skip: p.offset, signal })) {
      lastIndex = rec.index
      const row = buildRow(rec.values, slot.mapping, entity)
      if (!row) {
        pendingInvalid.push({ index: rec.index, reason: 'No mapped values' })
        continue
      }
      if (byteSize(row) + 1000 > MAX_BATCH_BYTES) {
        pendingInvalid.push({ index: rec.index, reason: 'Record too large to import' })
        continue
      }
      const full = batcher.add(row, rec.index)
      if (full) await flush(full, rec.index)
      if (signal.aborted) throw new DOMException('Paused', 'AbortError')
    }
    const rest = batcher.take()
    if (rest.rows.length || pendingInvalid.length) await flush(rest, lastIndex + 1)
  }

  async function runApi(
    entity: Entity,
    initial: EntityProgress,
    update: (p: EntityProgress) => void,
    signal: AbortSignal,
  ) {
    let p = initial
    for (;;) {
      if (signal.aborted) throw new DOMException('Paused', 'AbortError')
      const cursor = p.cursor
      const pageBatch = p.pageBatch ?? p.batch
      const page = await withRetry(
        () => sourceCall(ImportSourcePage, { action: 'page', entity, cursor }, signal),
        signal,
        (n, e) => setRetryNote(`Retrying ${name} page (attempt ${n + 1}): ${e.message}`),
      )
      setRetryNote('')
      if (page.next && page.next === cursor)
        throw new Error('The source returned the same cursor. Verify pagination before continuing.')
      const batcher = new Batcher<ImportRow>()
      if (pageBatch === 0 && entity === 'deals') batcher.reserve(pipelineBytes())
      const batches: { rows: ImportRow[]; sources: number[] }[] = []
      const local: Issue[] = []
      ;(page.rows || []).forEach((raw, i) => {
        const row = fromApiRow(raw, entity, keepExtras)
        if (!row)
          return local.push({
            entity,
            where: 'Record ' + (raw.externalId || '#' + (i + 1)),
            reason: 'No usable values',
          })
        const full = batcher.add(row, i)
        if (full) batches.push(full)
      })
      if (batcher.size) batches.push(batcher.take())
      const ids = (page.rows || []).map((r) => r.externalId)
      for (let b = 0; b < batches.length; b++) {
        const number = pageBatch + b
        if (number < p.batch) continue // already confirmed before a pause
        const batch = batches[b]
        const r = await sendBatch(entity, { ...p, batch: number }, batch.rows, signal)
        addIssues(
          (r.issues || []).map((x) => {
            const src = batch.sources[x.row]
            return { entity, where: 'Record ' + (ids[src] || '#' + (src + 1)), reason: x.reason }
          }),
        )
        p = {
          ...p,
          cursor,
          pageBatch,
          batch: number + 1,
          imported: p.imported + (r.imported || 0),
          skipped: p.skipped + (r.skipped || 0),
          invalid: p.invalid + (r.invalid || 0),
        }
        setProcessedSinceStart((n) => n + batch.rows.length)
        update(p)
      }
      if (local.length) addIssues(local)
      p = {
        ...p,
        cursor: page.next,
        pageBatch: pageBatch + batches.length,
        batch: pageBatch + batches.length,
        invalid: p.invalid + local.length,
      }
      setProcessedSinceStart((n) => n + local.length)
      update(p)
      if (!page.next) return
    }
  }

  function downloadIssues() {
    const lines = [
      'type,location,reason',
      ...issues.map((i) => [i.entity, i.where, i.reason].map(csvCell).join(',')),
    ]
    const url = URL.createObjectURL(new Blob([lines.join('\n')], { type: 'text/csv' }))
    const a = document.createElement('a')
    a.href = url
    a.download = 'import-issues.csv'
    a.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  function close() {
    if (running) pause()
    onClose()
  }

  // ------------------------------------------------------------------ UI

  const stepIndex = steps.findIndex((s) => s.id === step)
  const totals = entities.reduce(
    (t, e) => {
      const p = progress[e]
      if (p) {
        t.imported += p.imported
        t.skipped += p.skipped
        t.invalid += p.invalid
      }
      return t
    },
    { imported: 0, skipped: 0, invalid: 0 },
  )
  const elapsed = started ? (Date.now() - started) / 1000 : 0
  const rate = elapsed > 2 ? processedSinceStart / elapsed : 0

  return (
    <Modal title="Import from another CRM" onClose={close} wide>
      <div className="import-module">
        <ol className="imp-steps" aria-label="Import steps">
          {steps.map((s, i) => (
            <li key={s.id}>
              <button
                type="button"
                className={'imp-step' + (s.id === step ? ' active' : i < stepIndex ? ' done' : '')}
                aria-current={s.id === step ? 'step' : undefined}
                disabled={!canGo(s.id) || s.id === step}
                onClick={() => go(s.id)}
              >
                <span className="imp-step-n">{i < stepIndex ? <CircleCheck size={14} /> : i + 1}</span>
                {s.label}
              </button>
            </li>
          ))}
        </ol>

        {demo && (
          <p className="imp-note info">
            <Info size={16} /> This is a demo workspace. You can explore every step and preview mappings, but
            connecting a CRM and importing are turned off.
          </p>
        )}
        {error && (
          <p role="alert" className="imp-alert">
            {error}
          </p>
        )}

        {step === 'source' && (
          <section className="imp-section">
            {resume && (
              <div className="imp-resume">
                <div>
                  <strong>{resume.pendingFinal ? 'Final import pending' : 'Paused import found'}</strong>
                  <p>
                    {systemName(resume.system, resume.customName)} via{' '}
                    {resume.method === 'api' ? 'API' : 'CSV'}:{' '}
                    {resume.entities
                      .map((e) => {
                        const p = resume.progress[e]
                        return `${entityLabel[e].toLowerCase()} ${p?.done ? 'finished' : fmt((p?.imported || 0) + (p?.skipped || 0) + (p?.invalid || 0)) + (p?.total ? ' of ' + fmt(p.total) : '') + ' processed'}`
                      })
                      .join(', ')}
                    .{' '}
                    {resume.pendingFinal
                      ? 'Pause old entries and use a fresh export or reread the API. Review existing edits separately.'
                      : resume.method === 'csv'
                        ? 'Choose the same files again to continue where it stopped.'
                        : ''}
                  </p>
                </div>
                <div className="actions">
                  <button type="button" className="btn small" onClick={discardResume}>
                    Discard
                  </button>
                  <button type="button" className="btn small primary" onClick={() => restore(resume)}>
                    <Play /> {resume.pendingFinal ? 'Prepare final import' : 'Resume'}
                  </button>
                </div>
              </div>
            )}
            <div className="imp-card">
              <h3>Do you use a CRM today?</h3>
              <div className="cutover-options">
                {(['yes', 'no'] as const).map((answer) => (
                  <label key={answer} className="check">
                    <input
                      type="radio"
                      name="uses-crm"
                      checked={plan.crm === answer}
                      onChange={() => {
                        updatePlan({ ...plan, crm: answer, live: answer === 'no' ? false : plan.live })
                        if (answer === 'no') {
                          setSystem('other')
                          setMethod('csv')
                          setKey('')
                        }
                      }}
                    />
                    {answer === 'yes' ? 'Yes, we use a CRM' : 'No, we use other tools'}
                  </label>
                ))}
              </div>
              {plan.crm !== 'no' && (
                <label className="check">
                  <input
                    type="checkbox"
                    checked={!!plan.live}
                    onChange={(e) => updatePlan({ ...plan, live: e.target.checked })}
                  />
                  We’ll keep using the old CRM during the move
                </label>
              )}
              {plan.live ? (
                <TransitionNotice />
              ) : (
                plan.crm !== 'no' && (
                  <p className="imp-hint">
                    If you keep using the old CRM, new contacts and deals are fine. Hold off on new fields,
                    stages, bots and automations. Select the option above to plan a final import.
                  </p>
                )
              )}
            </div>
            {plan.crm !== 'no' && (
              <>
                <h3>Where are your records coming from?</h3>
                <div className="imp-systems" role="radiogroup" aria-label="Current CRM">
                  {(Object.keys(systemLabels) as CrmSystem[]).map((s) => (
                    <label key={s} className={'imp-choice' + (system === s ? ' selected' : '')}>
                      <input
                        type="radio"
                        name="imp-system"
                        checked={system === s}
                        onChange={() => setSystem(s)}
                      />
                      <strong>{systemLabels[s]}</strong>
                      <span>{systemBlurb[s]}</span>
                    </label>
                  ))}
                </div>
              </>
            )}
            {system === 'other' && (
              <label className="field">
                <span>Source label (optional)</span>
                <input
                  value={customName}
                  maxLength={60}
                  placeholder="For example Pipedrive, Zoho or a spreadsheet"
                  onChange={(e) => setCustomName(e.target.value)}
                />
                <small className="imp-hint">
                  Use a different label for each source and reuse it when importing more records from that
                  system. Leave blank for your default CSV source.
                </small>
              </label>
            )}
            {plan.crm !== 'no' && (
              <>
                <h3>How should records come across?</h3>
                <div className="imp-methods" role="radiogroup" aria-label="Import method">
                  <label className={'imp-choice' + (method === 'csv' ? ' selected' : '')}>
                    <input
                      type="radio"
                      name="imp-method"
                      checked={method === 'csv'}
                      onChange={() => setMethod('csv')}
                    />
                    <strong>
                      <FileSpreadsheet size={16} /> CSV files
                    </strong>
                    <span>
                      Use an export from any CRM or spreadsheet. Files are read in your browser and sent in
                      small batches.
                    </span>
                  </label>
                  <label
                    className={
                      'imp-choice' + (method === 'api' ? ' selected' : '') + (canApi ? '' : ' unavailable')
                    }
                  >
                    <input
                      type="radio"
                      name="imp-method"
                      disabled={!canApi}
                      checked={method === 'api'}
                      onChange={() => setMethod('api')}
                    />
                    <strong>
                      <Plug size={16} /> Connect the API
                    </strong>
                    <span>
                      {canApi
                        ? `Read directly from ${name} with a read-only key.`
                        : 'Available for GoHighLevel and HubSpot.'}
                    </span>
                  </label>
                </div>
              </>
            )}
            <h3>What to migrate</h3>
            <div className="imp-entities">
              <label className="check">
                <input
                  type="checkbox"
                  checked={wanted.contacts}
                  onChange={(e) => setWanted((w) => ({ ...w, contacts: e.target.checked }))}
                />
                Contacts, with tags and custom fields
              </label>
              <label className="check">
                <input
                  type="checkbox"
                  checked={wanted.deals}
                  onChange={(e) => setWanted((w) => ({ ...w, deals: e.target.checked }))}
                />
                Deals, with pipelines and stages
              </label>
            </div>
            <div className="imp-scope">
              <div>
                <h4>
                  <CircleCheck size={15} /> Comes across
                </h4>
                <ul>
                  <li>Contacts: name, company, email, phone, notes</li>
                  <li>Tags and custom fields you choose</li>
                  <li>Deals: title, value, notes, linked contact</li>
                  <li>Pipelines and stages you approve</li>
                </ul>
              </div>
              <div>
                <h4>
                  <TriangleAlert size={15} /> Stays behind
                </h4>
                <ul>
                  <li>Workflows and automations (rebuild them here)</li>
                  <li>Marketing consent and opt-in status</li>
                  <li>Emails, calls, messages and activity history</li>
                  <li>Users, tasks, appointments and files</li>
                </ul>
              </div>
            </div>
          </section>
        )}

        {step === 'plan' && (
          <section className="imp-section">
            <CutoverPlan plan={plan} update={updatePlan} locked={locked} deals={wanted.deals} />
            <div className="imp-card">
              <h3>
                <Sparkles size={17} /> Plan the move with AI
              </h3>
              <p className="imp-privacy">
                <ShieldCheck size={15} /> The prompt only contains your CRM's name, column names, pipeline and
                stage labels, and what you type above. Customer records and keys are never included. Don't
                paste customer details here.
              </p>
              {guideButtons()}
              <details className="imp-prompt">
                <summary>See the prompt</summary>
                <pre>{guidePrompt}</pre>
              </details>
            </div>
            {method === 'csv' ? (
              <div className="imp-card">
                <h3>{plan.crm === 'no' ? 'Prepare your files' : 'Export from ' + name}</h3>
                <p>{exportInstructions(system)}</p>
                {system === 'other' && plan.crm !== 'no' && (
                  <p>
                    Only have an API? Copy the planning prompt to your local agent. It can use the{' '}
                    <a
                      href="https://github.com/execution-associates/execution-managment/blob/main/docs/custom-import.md"
                      target="_blank"
                      rel="noreferrer"
                    >
                      custom export guide
                    </a>{' '}
                    to prepare CSV files. Keep the key on your machine.
                  </p>
                )}
                <p className="imp-hint">
                  Use a separate file for contacts and for deals. Include each record's ID column so deals can
                  link to contacts and so running the import again skips what already came across.
                </p>
              </div>
            ) : (
              <div className="imp-card">
                <h3>Create a read-only key in {name}</h3>
                <ol className="imp-list">
                  {keySteps[apiSource].map((s) => (
                    <li key={s}>{s}</li>
                  ))}
                </ol>
                <p className="imp-privacy">
                  <ShieldCheck size={15} /> Paste the key only into the connect form in the next step. It goes
                  straight to this workspace's server, is never shown again, and is never sent to AI chat.
                  Revoke it in {name} once the migration is finished.
                </p>
              </div>
            )}
          </section>
        )}

        {step === 'data' && finalPass && <TransitionNotice finalPass />}
        {step === 'data' && method === 'csv' && (
          <section className="imp-section">
            {entities.map((entity) => {
              const slot = slots[entity]
              const counting = analyzing[entity]
              const resumeMeta = resume?.progress[entity]?.file || progress[entity]?.file
              return (
                <div key={entity} className="imp-card">
                  <div className="imp-file-head">
                    <h3>{entityLabel[entity]} file</h3>
                    {slot && <span className="pill">{fmt(slot.analysis.total)} rows</span>}
                  </div>
                  <label className={'imp-drop' + (slot ? ' has-file' : '')}>
                    <input
                      type="file"
                      accept=".csv,.tsv,.txt,text/csv"
                      onChange={(e) => {
                        void chooseFile(entity, e.target.files?.[0])
                        e.target.value = ''
                      }}
                    />
                    {counting !== undefined ? (
                      <>
                        <LoaderCircle className="imp-spin" /> Reading…{' '}
                        {counting ? fmt(counting) + ' rows so far' : ''}
                      </>
                    ) : slot ? (
                      <>
                        <FileSpreadsheet /> <strong>{slot.file.name}</strong>
                        <span>
                          {slot.analysis.headers.length} columns · {(slot.file.size / 1048576).toFixed(1)} MB
                          · choose to replace
                        </span>
                      </>
                    ) : (
                      <>
                        <Upload /> <strong>Choose a CSV file</strong>
                        <span>
                          {resumeMeta
                            ? 'Pick ' + resumeMeta.name + ' to resume'
                            : 'Large files are fine; they stay on this device until import.'}
                        </span>
                      </>
                    )}
                  </label>
                  {resumeMismatch(entity) && (
                    <p role="alert" className="imp-alert">
                      This isn't the file the paused import used ({resume?.progress[entity]?.file?.name}).
                      Choose that file to continue, or discard the paused import on the Source step.
                    </p>
                  )}
                </div>
              )
            })}
          </section>
        )}

        {step === 'data' && method === 'api' && (
          <section className="imp-section">
            <div className="imp-card">
              <h3>
                <Plug size={17} /> {name} connection
              </h3>
              {connected === undefined && !demo ? (
                <p>
                  <LoaderCircle className="imp-spin" size={15} /> Checking connection…
                </p>
              ) : connected?.connected ? (
                <div className="imp-connected">
                  <p>
                    <CircleCheck size={16} /> Connected
                    {connected.locationId ? ' to location ' + connected.locationId : ''}. The key is stored on
                    the server only.
                  </p>
                  <button
                    type="button"
                    className="btn small"
                    disabled={!!busy}
                    onClick={() => void disconnect()}
                  >
                    <Unplug /> Disconnect
                  </button>
                </div>
              ) : (
                <form
                  className="imp-connect"
                  onSubmit={(e) => {
                    e.preventDefault()
                    void connect()
                  }}
                >
                  <label className="field">
                    <span>
                      {apiSource === 'highlevel' ? 'Private integration token' : 'Private app access token'}
                    </span>
                    <input
                      type="password"
                      autoComplete="off"
                      spellCheck={false}
                      value={key}
                      disabled={demo}
                      onChange={(e) => setKey(e.target.value)}
                    />
                  </label>
                  {apiSource === 'highlevel' && (
                    <label className="field">
                      <span>Location ID</span>
                      <input
                        autoComplete="off"
                        spellCheck={false}
                        value={locationId}
                        disabled={demo}
                        onChange={(e) => setLocationId(e.target.value)}
                      />
                    </label>
                  )}
                  <button
                    className="btn primary"
                    disabled={
                      demo || !key.trim() || (apiSource === 'highlevel' && !locationId.trim()) || !!busy
                    }
                  >
                    {busy === 'connect' ? <LoaderCircle className="imp-spin" /> : <Plug />} Connect
                  </button>
                </form>
              )}
            </div>
            <p className="imp-hint">
              Records are read 100 at a time and imported in order: contacts first, then deals. Nothing is
              changed in {name}.
            </p>
          </section>
        )}

        {step === 'map' && (
          <section className="imp-section">
            {entities.length > 1 && (
              <div className="imp-tabs" role="tablist">
                {entities.map((e) => (
                  <button
                    key={e}
                    type="button"
                    role="tab"
                    aria-selected={tab === e}
                    className={tab === e ? 'active' : ''}
                    onClick={() => setTab(e)}
                  >
                    {entityLabel[e]}
                    {checks[e] && !checks[e]!.ok && <TriangleAlert size={13} />}
                  </button>
                ))}
              </div>
            )}
            {method === 'csv' && slots[tab] && (
              <CsvMapping
                entity={tab}
                slot={slots[tab]!}
                check={checks[tab]!}
                onChange={(column, target) => setMapping(tab, column, target)}
              />
            )}
            {method === 'api' && (
              <ApiPreview
                entity={tab}
                rows={apiPreview[tab] || []}
                keepExtras={keepExtras}
                setKeepExtras={setKeepExtras}
              />
            )}
            {wanted.deals && (held || finalPass) && (
              <p className="imp-note info">
                {held
                  ? 'Deals will go to Imported for sorting. Your plan leaves out the old stages.'
                  : 'This final import matches existing stages only. Unmatched deals go to Imported.'}
              </p>
            )}
            {wanted.deals && !held && !finalPass && (tab === 'deals' || entities.length === 1) && (
              <PipelinePanel
                pipelines={pipelines}
                truncated={method === 'csv' && !!slots.deals?.analysis.truncatedStages}
                approved={approvePipelines}
                setApproved={setApprovePipelines}
              />
            )}
            <div className="imp-card imp-guide-inline">
              <p>The AI guide uses your planning answers and labels. Review them before sharing.</p>
              {guideButtons(true)}
            </div>
          </section>
        )}

        {step === 'review' && (
          <section className="imp-section">
            <div className="imp-card">
              <h3>Ready to import</h3>
              <dl className="imp-summary">
                <div className="imp-summary-row">
                  <dt>From</dt>
                  <dd>
                    {name} via {method === 'api' ? 'API connection' : 'CSV'}
                  </dd>
                </div>
                {entities.map((e) => (
                  <div key={e} className="imp-summary-row">
                    <dt>{entityLabel[e]}</dt>
                    <dd>
                      {method === 'csv'
                        ? `${fmt(slots[e]?.analysis.total || 0)} rows from ${slots[e]?.file.name} · ${mappedSummary(slots[e]?.mapping)}`
                        : `All ${e} readable with the key${e === 'contacts' && keepExtras ? ', extra fields as custom fields' : ''}`}
                    </dd>
                  </div>
                ))}
                {wanted.deals && (
                  <div className="imp-summary-row">
                    <dt>Pipelines</dt>
                    <dd>
                      {held
                        ? 'Place all new deals in Imported for sorting'
                        : createStages && pipelines.length
                          ? `Create or match ${pipelines.length} pipeline${pipelines.length === 1 ? '' : 's'} with ${pipelines.reduce((n, p) => n + p.stages.length, 0)} stages`
                          : 'Match existing stages by name; unmatched deals go to Imported'}
                    </dd>
                  </div>
                )}
              </dl>
            </div>
            {hasAnswers(plan) && <PlanReview plan={plan} />}
            {plan.live && <TransitionNotice finalPass={finalPass} />}
            <ul className="imp-rules">
              <li>
                <strong>Only new records are created.</strong> Records already imported from {name} (same
                source ID) or matching an existing contact's email are skipped. Without email, phone matches
                are checked. Deals without IDs use the title, pipeline and linked contact to detect repeats.
                Use unique source IDs for similar deals.
              </li>
              <li>
                <strong>No automations run.</strong> Imported contacts and deals do not trigger workflows,
                emails or messages.
              </li>
              <li>
                <strong>Consent is not imported.</strong> Imported contacts are not opted in to email or SMS;
                collect consent again before marketing to them.
              </li>
              <li>
                <strong>You can pause.</strong> Progress is saved after every batch (never record data or
                keys), so a closed tab or failed request can resume where it stopped.
              </li>
            </ul>
            <label className="check imp-confirm">
              <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
              <span>
                I've reviewed the mapping and want to import new records from {name} into this workspace
                {totalRows !== undefined ? ' (' + fmt(totalRows) + ' rows to check)' : ''}.{' '}
                {resume && 'Starting this import replaces the saved progress in this browser.'}
              </span>
            </label>
          </section>
        )}

        {step === 'run' && (
          <section className="imp-section" aria-live="polite">
            {entities.map((e) => {
              const p = progress[e]
              const processed = p ? p.imported + p.skipped + p.invalid : 0
              const total = method === 'csv' ? slots[e]?.analysis.total || p?.total : undefined
              const pct = p?.done ? 100 : total ? Math.min(100, (processed / total) * 100) : undefined
              return (
                <div key={e} className="imp-card imp-progress">
                  <div className="imp-file-head">
                    <h3>{entityLabel[e]}</h3>
                    <span className="pill">
                      {p?.done
                        ? 'Finished'
                        : current === e
                          ? running
                            ? 'Importing'
                            : status === 'paused'
                              ? 'Paused'
                              : 'Stopped'
                          : 'Waiting'}
                    </span>
                  </div>
                  <div
                    className={
                      'imp-bar' + (pct === undefined && current === e && running ? ' indeterminate' : '')
                    }
                    role="progressbar"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={pct === undefined ? undefined : Math.round(pct)}
                    aria-label={entityLabel[e] + ' progress'}
                  >
                    <span style={{ width: (pct ?? (p?.done ? 100 : 0)) + '%' }} />
                  </div>
                  <p className="imp-counts">
                    {fmt(processed)}
                    {total ? ' of ' + fmt(total) : ''} processed · <b>{fmt(p?.imported || 0)}</b> imported ·{' '}
                    {fmt(p?.skipped || 0)} skipped as duplicates · {fmt(p?.invalid || 0)} not imported
                  </p>
                </div>
              )
            })}
            {running && rate > 0 && (
              <p className="imp-hint">
                About {fmt(Math.round(rate))} records a second. You can pause at any time; closing this window
                pauses too.
              </p>
            )}
            {retryNote && (
              <p className="imp-note warn">
                <RotateCcw size={15} /> {retryNote}
              </p>
            )}
            {status === 'error' && (
              <p role="alert" className="imp-alert">
                The import stopped: {runError} Progress up to the last completed batch is saved. Retry sends
                the failed batch again without creating duplicates.
              </p>
            )}
            {status === 'paused' && (
              <p className="imp-note info">Paused. Resume continues from the last completed batch.</p>
            )}
            {status === 'done' && (
              <p className="imp-note success">
                <CircleCheck size={16} /> Import finished: {fmt(totals.imported)} created,{' '}
                {fmt(totals.skipped)} skipped as duplicates, {fmt(totals.invalid)} not imported. Remember to
                review any issues and confirm consent before marketing.
              </p>
            )}
            {status === 'done' && plan.live && (
              <div className="imp-card">
                <TransitionNotice finalPass={finalPass} completed />
                {!finalPass && (
                  <button type="button" className="btn" onClick={() => prepareFinal({ progress })}>
                    Prepare final import
                  </button>
                )}
              </div>
            )}
            {status === 'done' && (
              <div className="imp-guide-actions">
                <button type="button" className="btn" onClick={() => ask(workflowBrief)}>
                  <Sparkles />{' '}
                  {hasAnswers(plan) ? 'Review my cutover with AI' : 'Draft my follow-ups with AI'}
                </button>
                <CopyButton
                  value={workflowBrief}
                  label={hasAnswers(plan) ? 'Copy cutover prompt' : 'Copy workflow prompt'}
                />
              </div>
            )}
            {issues.length > 0 && (
              <div className="imp-card">
                <div className="imp-file-head">
                  <h3>
                    Issues{' '}
                    <span className="count">
                      {issues.length >= MAX_ISSUES ? MAX_ISSUES + '+' : issues.length}
                    </span>
                  </h3>
                  <button type="button" className="btn small" onClick={downloadIssues}>
                    <Download /> Download list
                  </button>
                </div>
                <ul className="imp-issues">
                  {issues.slice(0, 50).map((i, n) => (
                    <li key={n}>
                      <span>
                        {entityLabel[i.entity]} · {i.where}
                      </span>
                      {i.reason}
                    </li>
                  ))}
                </ul>
                <p className="imp-hint">
                  Row numbers match your spreadsheet, counting the header as row 1. The list has no record
                  contents.
                </p>
              </div>
            )}
          </section>
        )}

        <footer className="imp-footer">
          {step !== 'source' && step !== 'run' && canGo(steps[stepIndex - 1].id) && (
            <button type="button" className="btn" onClick={() => go(steps[stepIndex - 1].id)}>
              <ArrowLeft /> Back
            </button>
          )}
          {step === 'run' && status !== 'running' && status !== 'done' && (
            <button type="button" className="btn" onClick={() => go('review')}>
              <ArrowLeft /> Review
            </button>
          )}
          <span className="push" />
          {step === 'source' && (
            <button type="button" className="btn primary" disabled={!sourceReady} onClick={() => go('plan')}>
              Continue <ArrowRight />
            </button>
          )}
          {step === 'plan' && (
            <button type="button" className="btn primary" onClick={() => go('data')}>
              {method === 'csv' ? 'Upload files' : 'Connect'} <ArrowRight />
            </button>
          )}
          {step === 'data' && method === 'csv' && (
            <button type="button" className="btn primary" disabled={!dataReady} onClick={() => go('map')}>
              Map fields <ArrowRight />
            </button>
          )}
          {step === 'data' && method === 'api' && (
            <button
              type="button"
              className="btn primary"
              disabled={!dataReady || demo || busy === 'preview'}
              onClick={() => void loadApiPreview()}
            >
              {busy === 'preview' ? <LoaderCircle className="imp-spin" /> : null} Preview records{' '}
              <ArrowRight />
            </button>
          )}
          {step === 'map' && (
            <button type="button" className="btn primary" disabled={!mapReady} onClick={() => go('review')}>
              Review <ArrowRight />
            </button>
          )}
          {step === 'review' && (
            <button
              type="button"
              className="btn primary"
              disabled={!confirmed || demo}
              onClick={() => void start()}
            >
              <Play /> {Object.keys(progress).length ? 'Continue import' : 'Start import'}
            </button>
          )}
          {step === 'run' && running && (
            <button type="button" className="btn" onClick={pause}>
              <Pause /> Pause
            </button>
          )}
          {step === 'run' && status === 'paused' && (
            <button type="button" className="btn primary" onClick={() => void start()}>
              <Play /> Resume
            </button>
          )}
          {step === 'run' && status === 'error' && (
            <button type="button" className="btn primary" onClick={() => void start()}>
              <RotateCcw /> Retry
            </button>
          )}
          {step === 'run' && status === 'done' && (
            <button type="button" className="btn primary" onClick={onClose}>
              Done
            </button>
          )}
        </footer>
      </div>
    </Modal>
  )
}

function csvCell(v: string) {
  return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v
}
function mappedSummary(mapping: Mapping | undefined) {
  if (!mapping) return ''
  const values = Object.values(mapping)
  const custom = values.filter((t) => t === 'custom').length
  const mapped = values.filter((t) => t !== 'skip' && t !== 'custom').length
  const skipped = values.filter((t) => t === 'skip').length
  return `${mapped} standard field${mapped === 1 ? '' : 's'}, ${custom} custom, ${skipped} skipped`
}

function CsvMapping({
  entity,
  slot,
  check,
  onChange,
}: {
  entity: Entity
  slot: CsvSlot
  check: ReturnType<typeof checkMapping>
  onChange: (column: string, target: Target) => void
}) {
  const { headers, sample } = slot.analysis
  const preview = sample
    .slice(0, 3)
    .map((r) => buildRow(r, slot.mapping, entity))
    .filter((r): r is ImportRow => !!r)
  const cols: (keyof ImportRow)[] =
    entity === 'contacts'
      ? ['externalId', 'name', 'company', 'email', 'phone', 'tags']
      : ['externalId', 'title', 'contactExternalId', 'email', 'pipeline', 'stage', 'value']
  const shown = cols.filter((c) => preview.some((r) => r[c]))
  const customCount = Object.values(slot.mapping).filter((t) => t === 'custom').length
  return (
    <>
      <div className="imp-card">
        <div className="imp-file-head">
          <h3>Map {entity} columns</h3>
          <span className="imp-hint">{headers.length} columns · suggestions applied</span>
        </div>
        {check.problems.map((p) => (
          <p key={p} role="alert" className="imp-alert">
            {p}
          </p>
        ))}
        {check.warnings.map((w) => (
          <p key={w} className="imp-note warn">
            <TriangleAlert size={15} /> {w}
          </p>
        ))}
        <div className="imp-map" role="table" aria-label={entity + ' field mapping'}>
          <div className="imp-map-row head" role="row">
            <span role="columnheader">Column in file</span>
            <span role="columnheader">Example</span>
            <span role="columnheader">Import as</span>
          </div>
          {headers.map((h) => {
            const example = sample.map((r) => r[h]).find((v) => v && v.trim()) || ''
            const target = slot.mapping[h] || 'skip'
            return (
              <div key={h} className={'imp-map-row' + (target === 'skip' ? ' skipped' : '')} role="row">
                <span role="cell" className="imp-col" title={h}>
                  {h}
                </span>
                <span role="cell" className="imp-example" title={example}>
                  {example || <em>empty</em>}
                </span>
                <span role="cell">
                  <select
                    aria-label={'Import ' + h + ' as'}
                    value={target}
                    onChange={(e) => onChange(h, e.target.value as Target)}
                  >
                    {entityTargets[entity].map((t) => (
                      <option key={t} value={t}>
                        {t === 'custom' ? 'Custom field "' + h.slice(0, 40) + '"' : targetLabels[t]}
                      </option>
                    ))}
                  </select>
                </span>
              </div>
            )
          })}
        </div>
        {entity === 'contacts' && (
          <p className="imp-hint">
            {customCount === 1
              ? '1 column becomes a custom field'
              : customCount + ' columns become custom fields'}{' '}
            named after the column. Tags separated by commas, semicolons or pipes are split.
          </p>
        )}
      </div>
      <div className="imp-card">
        <h3>Preview</h3>
        {preview.length && shown.length ? (
          <div className="imp-table-wrap">
            <table className="imp-table">
              <thead>
                <tr>
                  {shown.map((c) => (
                    <th key={c}>{targetLabels[c as Target] || c}</th>
                  ))}
                  {entity === 'contacts' && <th>Custom fields</th>}
                </tr>
              </thead>
              <tbody>
                {preview.map((r, i) => (
                  <tr key={i}>
                    {shown.map((c) => (
                      <td key={c}>{String(r[c] ?? '')}</td>
                    ))}
                    {entity === 'contacts' && <td>{Object.keys(r.customFields || {}).length || ''}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="imp-hint">Nothing mapped yet in the first rows.</p>
        )}
        <p className="imp-hint">
          The first {preview.length} rows as they will be created. This preview stays on this device.
        </p>
      </div>
    </>
  )
}

function ApiPreview({
  entity,
  rows,
  keepExtras,
  setKeepExtras,
}: {
  entity: Entity
  rows: Record<string, string>[]
  keepExtras: boolean
  setKeepExtras: (b: boolean) => void
}) {
  const standard =
    entity === 'contacts'
      ? ['externalId', 'name', 'company', 'email', 'phone', 'tags']
      : ['externalId', 'title', 'contactExternalId', 'pipeline', 'stage', 'value']
  const extras = [
    ...new Set(
      rows
        .flatMap((r) => Object.keys(r).filter((k) => r[k]?.trim()))
        .filter((k) => isKeepableExtra(k, 'contacts')),
    ),
  ]
  const shown = standard.filter((c) => rows.some((r) => r[c]))
  return (
    <div className="imp-card">
      <h3>{entity === 'contacts' ? 'Contacts' : 'Deals'} preview</h3>
      {rows.length ? (
        <div className="imp-table-wrap">
          <table className="imp-table">
            <thead>
              <tr>
                {shown.map((c) => (
                  <th key={c}>{targetLabels[c as Target] || c}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.slice(0, 3).map((r, i) => (
                <tr key={i}>
                  {shown.map((c) => (
                    <td key={c}>{r[c]}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="imp-hint">No {entity} were returned on the first page.</p>
      )}
      <p className="imp-hint">
        Fields are matched automatically from the connection. Only the first few records are shown.
      </p>
      {entity === 'contacts' && extras.length > 0 && (
        <label className="check">
          <input type="checkbox" checked={keepExtras} onChange={(e) => setKeepExtras(e.target.checked)} />
          <span>
            Keep other fields as custom fields ({extras.slice(0, 6).join(', ')}
            {extras.length > 6 ? ` and ${extras.length - 6} more` : ''})
          </span>
        </label>
      )}
      {entity === 'deals' && (
        <p className="imp-hint">Other deal fields, such as close dates and owners, are not imported.</p>
      )}
    </div>
  )
}

function PipelinePanel({
  pipelines,
  truncated,
  approved,
  setApproved,
}: {
  pipelines: PipelinePlan[]
  truncated: boolean
  approved: boolean
  setApproved: (b: boolean) => void
}) {
  return (
    <div className="imp-card">
      <h3>Pipelines and stages</h3>
      {pipelines.length ? (
        <>
          <div className="imp-pipelines">
            {pipelines.map((p) => (
              <div key={p.id} className="imp-pipeline">
                <strong>{p.name}</strong>
                <ol>
                  {p.stages.map((s) => (
                    <li key={s.id}>{s.name}</li>
                  ))}
                </ol>
              </div>
            ))}
          </div>
          {truncated && <p className="imp-hint">Showing the first 25 pipelines and 60 stages each.</p>}
          <label className="check imp-confirm">
            <input type="checkbox" checked={approved} onChange={(e) => setApproved(e.target.checked)} />
            <span>Create these pipelines and stages, reusing any with the same name.</span>
          </label>
          <p className="imp-hint">
            Without approval, deals are matched to existing stages by name and anything unmatched goes to an
            Imported stage you can sort later.
          </p>
        </>
      ) : (
        <p className="imp-hint">
          No stage labels found. Map a stage column, or deals will go to an Imported stage you can sort later.
        </p>
      )}
    </div>
  )
}
