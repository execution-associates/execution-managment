// What a preview is called, and the checks that keep a deploy or clean-up inside one preview.
// Kept apart from the Cloudflare calls so it can be tested alone.
export const zoneName = 'execution.associates'
export const dnsComment = 'crm pull request preview'

export function preview(number) {
  if (!/^[1-9]\d{0,5}$/.test(String(number))) throw Error('Give a pull request number.')
  const name = 'crm-pr-' + number
  return { name, bucket: name + '-files', host: name + '.' + zoneName }
}

// Every delete passes through here. Anything not named for this pull request is refused.
export function owned(number, resource) {
  const { name, bucket, host } = preview(number)
  if (![name, bucket, host, host + '/*'].includes(resource))
    throw Error('Refusing to delete "' + resource + '", which is not part of ' + name + '.')
  return resource
}

// Only a record this tool made. isb's own CNAMEs for the same names are left alone.
export const ourRecord = (number, record) =>
  record.name === preview(number).host &&
  record.type === 'AAAA' &&
  record.content === '100::' &&
  record.comment === dnsComment

// The Worker configuration for a preview. meta.json comes from the pull request's build, so
// only fields that cannot point at another resource are copied out of it.
export function workerConfig(number, meta, databaseId, artifact) {
  const { name, bucket, host } = preview(number)
  const word = (value) => {
    if (typeof value !== 'string' || !/^[A-Za-z_][\w-]{0,62}$/.test(value))
      throw Error('Unexpected name in the pull request configuration.')
    return value
  }
  const words = (values) => values.map(word)
  if (meta.unsupported?.length)
    throw Error(
      'This pull request adds bindings that previews cannot isolate yet: ' +
        words(meta.unsupported).join(', '),
    )
  if (!/^\d{4}-\d\d-\d\d$/.test(meta.compatibility_date)) throw Error('Unexpected compatibility date.')
  const objects = meta.durable_objects.map((object) => {
    // script_name would bind another Worker's storage, such as production's.
    if (Object.keys(object).some((k) => !['name', 'class_name'].includes(k)))
      throw Error('A preview can only bind its own Durable Objects.')
    return { name: word(object.name), class_name: word(object.class_name) }
  })
  const migrations = meta.migrations.map((migration) => {
    const copy = { tag: word(migration.tag) }
    for (const [key, value] of Object.entries(migration)) {
      if (['new_sqlite_classes', 'new_classes', 'deleted_classes'].includes(key)) copy[key] = words(value)
      else if (key === 'renamed_classes')
        copy[key] = value.map((r) => ({ from: word(r.from), to: word(r.to) }))
      // transferred_classes would move another Worker's Durable Objects here.
      else if (key !== 'tag') throw Error('A preview cannot run this Durable Object migration.')
    }
    return copy
  })
  return {
    name,
    main: artifact + '/worker/worker.js',
    no_bundle: true,
    compatibility_date: meta.compatibility_date,
    compatibility_flags: words(meta.compatibility_flags),
    // Reachable only through the route on its own name, which Cloudflare Access covers.
    workers_dev: false,
    preview_urls: false,
    assets: { directory: artifact + '/assets', binding: 'ASSETS', run_worker_first: true },
    d1_databases: [
      {
        binding: 'DB',
        database_name: name,
        database_id: databaseId,
        migrations_dir: artifact + '/migrations',
      },
    ],
    r2_buckets: [{ binding: 'FILES', bucket_name: bucket }],
    ...(objects.length ? { durable_objects: { bindings: objects } } : {}),
    ...(migrations.length ? { migrations } : {}),
    triggers: { crons: meta.crons.length ? ['* * * * *'] : [] },
    observability: { enabled: true },
    vars: {
      ENVIRONMENT: 'preview',
      PUBLIC_URL: 'https://' + host,
      ADMIN_EMAIL: 'alex@harborlight.example',
      INBOX_SEND_DOMAIN: 'harborlight.example',
      EMAIL_FROM: 'crm@harborlight.example',
      RECOVERY_FROM: 'crm@harborlight.example',
      CALDAV_ORIGINS: 'https://caldav.example.com',
      AUTOMATION_SEND_ENABLED: 'false',
      SOCIAL_PUBLISH_ENABLED: 'false',
    },
  }
}
