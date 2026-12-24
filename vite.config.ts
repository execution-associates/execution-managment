import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'

// PDF pages need these when a document leaves out its fonts or uses scanned-image formats.
// Serving them from the CRM keeps signing pages free of outside requests.
function pdfAssets(): Plugin {
  const root = 'node_modules/pdfjs-dist/'
  const files = ['cmaps', 'standard_fonts', 'wasm'].flatMap((folder) =>
    readdirSync(root + folder)
      .filter((name) => !/quickjs|\.wasm$/.test(name))
      .map((name) => folder + '/' + name),
  )
  return {
    name: 'pdf-assets',
    generateBundle() {
      for (const file of files)
        this.emitFile({
          type: 'asset',
          fileName: 'assets/pdfjs/' + file,
          source: readFileSync(join(root, file)),
        })
    },
    configureServer(server) {
      server.middlewares.use('/assets/pdfjs', (req, res, next) => {
        const file = files.find((name) => '/' + name === req.url?.split('?')[0])
        if (!file) return next()
        if (file.endsWith('.js')) res.setHeader('Content-Type', 'text/javascript')
        res.end(readFileSync(join(root, file)))
      })
    },
  }
}

export default defineConfig({
  plugins: [react(), pdfAssets()],
  build: { rollupOptions: { input: ['index.html', 'sign.html', 'connect.html'] } },
  server: {
    proxy: {
      '/api': 'http://127.0.0.1:8787',
      '/mcp': 'http://127.0.0.1:8787',
      '/oauth': 'http://127.0.0.1:8787',
      '/.well-known': 'http://127.0.0.1:8787',
    },
  },
})
