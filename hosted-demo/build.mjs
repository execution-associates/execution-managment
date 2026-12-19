import { copyFileSync } from 'node:fs'

const root = new URL('../', import.meta.url)
function copy(source, target) {
  copyFileSync(new URL(source, root), new URL('dist/' + target, root))
}
copy('scripts/demo-codex.mjs', 'demo-codex.mjs')
for (const font of [
  'geist-latin-wght-normal',
  'newsreader-latin-wght-normal',
  'newsreader-latin-wght-italic',
]) {
  copy(
    'node_modules/@fontsource-variable/' + font.split('-')[0] + '/files/' + font + '.woff2',
    font + '.woff2',
  )
}
