import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

function offlineWorker() {
  return {
    name: 'ric-offline-worker',
    apply: 'build' as const,
    generateBundle(this: { emitFile: (file: { type: 'asset'; fileName: string; source: string }) => void }, _options: unknown, bundle: Record<string, { type: string; fileName: string }>) {
      const assets = Object.values(bundle).filter((item) => item.type === 'asset' || item.type === 'chunk').map((item) => `/${item.fileName}`)
      const publicAssets = ['manifest.webmanifest', 'favicon.svg', 'icons.svg', 'app-icon-180.png', 'app-icon-192.png', 'app-icon-512.png']
      const worker = readFileSync(resolve('public/sw.js'), 'utf8').replace('__RIC_PRECACHE__', JSON.stringify([...new Set(['/', '/index.html', ...assets, ...publicAssets.map((file) => `/${file}`)])]))
      this.emitFile({ type: 'asset', fileName: 'sw.js', source: worker })
    },
  }
}

export default defineConfig({
  plugins: [react(), offlineWorker()],
  server: {
    host: '0.0.0.0',
    allowedHosts: ['.trycloudflare.com'],
  },
  preview: {
    host: '0.0.0.0',
    allowedHosts: ['.trycloudflare.com'],
  },
})
