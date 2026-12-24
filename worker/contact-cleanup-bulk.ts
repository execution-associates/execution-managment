import type { BulkChanges } from '../src/contact-cleanup'
import { tagList } from '../src/crm-data'
import { HttpError, isObject } from './http'

const bad = (reason: string) => new HttpError(400, reason)

export function bulkChanges(value: unknown): BulkChanges {
  if (!isObject(value)) throw bad('Choose at least one change.')
  const tags = (list: unknown) => {
    if (list === undefined) return []
    if (!Array.isArray(list) || list.length > 20 || list.some((t) => typeof t !== 'string'))
      throw bad('Use up to 20 tags.')
    const clean = tagList(list.join(','))
    if (clean.length > 20 || clean.some((t) => t.length > 100))
      throw bad('Use up to 20 tags of 100 characters each.')
    return clean
  }
  const result: BulkChanges = {
    addTags: tags(value.addTags),
    removeTags: tags(value.removeTags),
    withdrawEmail: value.withdrawEmail === true,
    withdrawSms: value.withdrawSms === true,
  }
  // Consent belongs to a person and an address. It is never granted to a selection.
  if (['emailConsent', 'smsConsent', 'grantEmail', 'grantSms'].some((k) => value[k] !== undefined))
    throw bad('Bulk edits can only withdraw consent. Record consent on each contact.')
  const removed = result.removeTags.map((t) => t.toLowerCase())
  if (result.addTags.some((t) => removed.includes(t.toLowerCase())))
    throw bad('A tag cannot be added and removed in the same edit.')
  if (value.company !== undefined) {
    if (typeof value.company !== 'string' || value.company.length > 200)
      throw bad('Use a company name of up to 200 characters.')
    result.company = value.company.trim()
  }
  if (value.field !== undefined) {
    const { field } = value
    if (
      !isObject(field) ||
      typeof field.name !== 'string' ||
      !field.name.trim() ||
      field.name.length > 200 ||
      ['__proto__', 'prototype', 'constructor'].includes(field.name.trim()) ||
      typeof field.value !== 'string' ||
      field.value.length > 2000
    )
      throw bad('Check the custom field name and value.')
    result.field = { name: field.name.trim(), value: field.value.trim() }
  }
  if (
    !result.addTags.length &&
    !result.removeTags.length &&
    result.company === undefined &&
    !result.field &&
    !result.withdrawEmail &&
    !result.withdrawSms
  )
    throw bad('Choose at least one change.')
  return result
}

type Sql = { sql: string; args: string[] }
const rawTags = "json_extract(c.data,'$.tags')"
const splitTags =
  "json_each('[' || replace(json_quote(replace(replace(coalesce(" +
  rawTags +
  ",''),';',','),char(10),',')),',','\",\"') || ']')"
const tag = "trim(value,char(9)||char(13)||' ')"

const usesTags = (ch: BulkChanges) => ch.addTags.length > 0 || ch.removeTags.length > 0

/** The edited fields as they are stored now, in the same shape as an item's before value. */
export function currentValues(ch: BulkChanges): Sql {
  const parts: string[] = []
  const args: string[] = []
  if (usesTags(ch)) parts.push("'tags'," + rawTags)
  if (ch.company !== undefined) parts.push("'company',json_extract(c.data,'$.company')")
  if (ch.field) {
    parts.push("'custom',(SELECT value FROM json_each(c.data,'$.customFields') WHERE key=?)")
    args.push(ch.field.name)
  }
  return { sql: 'json_object(' + parts.join(',') + ')', args }
}

/** The same fields after the edit. Tags already present are left exactly as written. */
export function editedValues(ch: BulkChanges): Sql {
  const parts: string[] = []
  const args: string[] = []
  if (usesTags(ch)) {
    let kept = rawTags
    if (ch.removeTags.length) {
      const gone = 'lower(' + tag + ') IN (SELECT value FROM json_each(?))'
      const list = JSON.stringify(ch.removeTags.map((t) => t.toLowerCase()))
      kept =
        `CASE WHEN EXISTS(SELECT 1 FROM ${splitTags} WHERE ${gone}) THEN ` +
        `coalesce((SELECT group_concat(t,', ') FROM (SELECT ${tag} AS t FROM ${splitTags} ` +
        `WHERE ${tag}<>'' AND NOT ${gone} ORDER BY key)),'') ELSE ${rawTags} END`
      args.push(list, list)
    }
    if (ch.addTags.length) {
      const missing =
        `(SELECT group_concat(a.value,', ') FROM json_each(?) a ` +
        `WHERE lower(a.value) NOT IN (SELECT lower(${tag}) FROM ${splitTags}))`
      parts.push(
        `'tags',(SELECT CASE WHEN m IS NULL THEN t WHEN trim(coalesce(t,''),' ,;'||char(10))='' THEN m ` +
          `ELSE rtrim(t,' ,;'||char(10))||', '||m END FROM (SELECT ${kept} AS t,${missing} AS m))`,
      )
      args.push(JSON.stringify(ch.addTags))
    } else parts.push(`'tags',${kept}`)
  }
  if (ch.company !== undefined) {
    parts.push("'company',?")
    args.push(ch.company)
  }
  if (ch.field) {
    parts.push("'custom',nullif(?,'')")
    args.push(ch.field.value)
  }
  return { sql: 'json_object(' + parts.join(',') + ')', args }
}

/** Contact data with an item's stored values applied. A null value removes the key. */
export function patchedData(ch: BulkChanges, column: 'before' | 'after'): Sql {
  const parts: string[] = []
  const args: string[] = []
  const stored = (key: string) => `json_extract(i.${column},'$.${key}')`
  if (usesTags(ch)) parts.push("'tags'," + stored('tags'))
  if (ch.company !== undefined) parts.push("'company'," + stored('company'))
  if (ch.field) {
    parts.push("'customFields',json_object(?," + stored('custom') + ')')
    args.push(ch.field.name)
  }
  // Restoring never puts consent back.
  if (column === 'after') {
    if (ch.withdrawEmail) parts.push("'emailConsent',json('false')")
    if (ch.withdrawSms) parts.push("'smsConsent',json('false')")
  }
  return { sql: 'json_patch(c.data,json_object(' + parts.join(',') + '))', args }
}

/** Names of the fields an item changes, as a JSON array for the audit trail. */
export function editedFields(ch: BulkChanges, consent: boolean) {
  const differs = (key: string) => `json_extract(i.before,'$.${key}') IS NOT json_extract(i.after,'$.${key}')`
  const fields = [
    usesTags(ch) && ['tags', differs('tags')],
    ch.company !== undefined && ['company', differs('company')],
    ch.field && ['customFields', differs('custom')],
    consent && ch.withdrawEmail && ['emailConsent', "json_extract(c.data,'$.emailConsent')=1"],
    consent && ch.withdrawSms && ['smsConsent', "json_extract(c.data,'$.smsConsent')=1"],
  ].filter((f): f is string[] => !!f)
  return `(SELECT json_group_array(k) FROM (${fields.map(([k, when]) => `SELECT '${k}' AS k WHERE ${when}`).join(' UNION ALL ')}))`
}

export function bulkTitle(ch: BulkChanges, changed: number) {
  return [
    `Edited ${changed.toLocaleString('en-US')} ${changed === 1 ? 'contact' : 'contacts'}`,
    ch.addTags.length && 'added ' + ch.addTags.join(', '),
    ch.removeTags.length && 'removed ' + ch.removeTags.join(', '),
    ch.company !== undefined && (ch.company ? 'company set to ' + ch.company : 'company cleared'),
    ch.field && (ch.field.value ? ch.field.name + ' set' : ch.field.name + ' cleared'),
    ch.withdrawEmail && 'email consent withdrawn',
    ch.withdrawSms && 'SMS consent withdrawn',
  ]
    .filter(Boolean)
    .join(' · ')
}
export const reversible = (ch: BulkChanges) => usesTags(ch) || ch.company !== undefined || !!ch.field
