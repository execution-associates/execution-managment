import { build } from 'esbuild'
await build({
  entryPoints: ['vm/server.mjs'],
  outfile: 'build/server.mjs',
  platform: 'node',
  target: 'node24',
  bundle: true,
  format: 'esm',
})
