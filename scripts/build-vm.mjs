import { build } from 'esbuild'
await build({
  entryPoints: ['vm/server.mjs'],
  outfile: 'build/server.mjs',
  platform: 'node',
  target: 'node24',
  bundle: true,
  format: 'esm',
  // The WebSocket library is CommonJS and loads Node modules with require.
  banner: {
    js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);",
  },
})
