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
const filter = process.argv[2] ?? ''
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
const tests = run({ files, concurrency: Math.min(3, availableParallelism()), timeout: 180_000 })
tests.on('test:fail', () => {
  process.exitCode = 1
})
tests.compose(spec).pipe(process.stdout)
