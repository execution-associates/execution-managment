// Each pilot owns a loopback server, temporary database and browser. Node's test
// runner isolates them in processes, bounds concurrency and preserves failing output.
import { build } from 'esbuild'
import { readdir } from 'node:fs/promises'
import { availableParallelism } from 'node:os'
import { run } from 'node:test'
import { spec } from 'node:test/reporters'

const pilots = (await readdir('scripts'))
  .filter(
    (file) =>
      /^pilot-.*\.mjs$/.test(file) &&
      !['pilot-lib.mjs', 'pilot-run.mjs', 'pilot-import-scale.mjs'].includes(file),
  )
  .sort()
  .map((file) => `scripts/${file}`)
const args = process.argv.slice(2)
const targets = args[0]?.startsWith('--') ? [args.shift().slice(2)] : ['vm', 'alchemy']
if (targets.some((target) => !['vm', 'alchemy'].includes(target)) || args.length > 1)
  throw Error('Usage: pilot-run.mjs [--vm|--alchemy] [name]')
const filter = args[0] ?? ''
const files = ['build/journey.mjs', 'scripts/smoke.mjs', ...pilots].filter((file) => file.includes(filter))
if (!files.length) throw Error(`No journey matched: ${filter}`)
if (files.includes('build/journey.mjs')) {
  // Use the application's TypeScript resolution for the shared wire schemas.
  await build({
    entryPoints: ['e2e/journey.ts'],
    outfile: 'build/journey.mjs',
    bundle: true,
    packages: 'external',
    platform: 'node',
    target: 'node24',
    format: 'esm',
  })
}
// Select both targets from the same list. Only the bootstrap differs for the
// typed journey, which also checks scheduled and email events on workerd.
for (const target of targets) {
  process.env.CRM_E2E_TARGET = target
  console.log(`Running ${files.length} journeys on ${target}`)
  const tests = run({
    files: files.map((file) =>
      target === 'alchemy' && file === 'build/journey.mjs' ? 'scripts/local-worker.mjs' : file,
    ),
    concurrency: Math.min(target === 'alchemy' ? 2 : 3, availableParallelism()),
    timeout: 240_000,
  })
  tests.on('test:fail', () => {
    process.exitCode = 1
  })
  for await (const line of tests.compose(spec)) process.stdout.write(line)
}
