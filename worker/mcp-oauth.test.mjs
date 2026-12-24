import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openDatabase } from '../vm/storage.mjs'
import { signInSuite } from './mcp-oauth-suite.mjs'

let directory, DB
signInSuite('VM SQLite', {
  open: async () => {
    directory = mkdtempSync(join(tmpdir(), 'crm-oauth-'))
    return (DB = openDatabase(directory))
  },
  close: async () => {
    DB.close()
    rmSync(directory, { recursive: true, force: true })
  },
})
