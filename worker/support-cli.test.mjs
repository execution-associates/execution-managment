import { spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { existsSync } from 'node:fs'
import { expect, it } from 'vitest'
import { generate, workerUrl, options } from '../scripts/support-cli.mjs'

it('runs the entrypoint from the installed checkout without calling a provider', () => {
  const result = spawnSync(process.execPath, ['scripts/support-cli.mjs', 'invalid'], {
    encoding: 'utf8',
    windowsHide: true,
  })
  expect(result.status).toBe(1)
  expect(result.stderr).toContain('Choose codex or claude.')
})

it('accepts a CRM origin only and rejects shell strings', () => {
  expect(workerUrl('https://crm.example.org')).toBe('https://crm.example.org/api/support/cli')
  for (const input of [
    'https://a:b@crm.example.org',
    'http://crm.example.org',
    'https://example.org/login',
    'file:///',
  ])
    expect(() => workerUrl(input)).toThrow()
  expect(() => options('codex && x')).toThrow()
})
for (const client of ['claude', 'codex'])
  it('isolates the ' + client + ' subprocess and sends the prompt through stdin', async () => {
    const question = 'untrusted; $(anything)'
    let directory
    const answer = await generate(client, [{ role: 'user', content: question }], (exe, args, opts) => {
      expect(exe).toBe(client)
      expect(JSON.stringify(args)).not.toContain(question)
      expect(opts.env).not.toHaveProperty('SUPPORT_TOKEN')
      expect(opts.env).not.toHaveProperty('ADMIN_TOKEN')
      expect(opts.shell).toBe(false)
      expect(args).toContain(client === 'claude' ? '--restricted' : '--ignore-user-config')
      directory = opts.cwd
      const child = new EventEmitter()
      child.stdout = new PassThrough()
      child.stdin = new PassThrough()
      child.stdin.on('data', (chunk) => expect(String(chunk)).toContain(question))
      queueMicrotask(() => {
        child.stdout.end('Reply.\n')
        child.emit('close', 0)
      })
      return child
    })
    expect(answer).toBe('Reply.')
    expect(existsSync(directory)).toBe(false)
  })
