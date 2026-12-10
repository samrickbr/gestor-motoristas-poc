import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)

export type PwaState = { offline: 'preparing' | 'ready' | 'failed'; update: boolean; registered: boolean; controlled: boolean; cacheName: string; expected: number; cached: number; lastPreparation: string }
const pwaState: PwaState = { offline: 'preparing', update: false, registered: false, controlled: false, cacheName: 'desconhecido', expected: 0, cached: 0, lastPreparation: 'Ainda não verificada' }
function publishPwaState() { window.dispatchEvent(new CustomEvent<PwaState>('ric-pwa-state', { detail: { ...pwaState } })) }

window.addEventListener('online', publishPwaState)
window.addEventListener('offline', publishPwaState)
if (import.meta.env.PROD) {
  window.addEventListener('load', () => {
    if (!('serviceWorker' in navigator)) { pwaState.offline = 'failed'; publishPwaState(); return }
    navigator.serviceWorker.addEventListener('controllerchange', () => { pwaState.controlled = Boolean(navigator.serviceWorker.controller); publishPwaState() })
    void navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`, { scope: import.meta.env.BASE_URL })
      .then(async (registration) => {
        pwaState.registered = true
        if (registration.waiting) pwaState.update = true
        registration.addEventListener('updatefound', () => {
          const installing = registration.installing
          installing?.addEventListener('statechange', () => {
            if (installing.state === 'installed' && navigator.serviceWorker.controller) {
              pwaState.update = true
              publishPwaState()
            }
          })
        })
        let ready = false
        let check: { ready?: boolean; cacheName?: string; results?: { cached: boolean }[] } = {}
        for (let attempt = 0; attempt < 30 && !ready; attempt += 1) {
          const controller = navigator.serviceWorker.controller
          if (!registration.active || !controller) {
            await new Promise((resolve) => window.setTimeout(resolve, 1000))
            continue
          }
          check = await new Promise((resolve) => {
            const channel = new MessageChannel()
            const timeout = window.setTimeout(() => resolve({}), 1000)
            channel.port1.onmessage = (event: MessageEvent<{ ready?: boolean }>) => {
              window.clearTimeout(timeout)
              resolve(event.data)
              channel.port1.close()
            }
            controller.postMessage({ type: 'RIC_CHECK_PRECACHE' }, [channel.port2])
          })
          ready = check.ready === true && Boolean(navigator.serviceWorker.controller)
        }
        pwaState.offline = ready ? 'ready' : 'preparing'
        pwaState.controlled = Boolean(navigator.serviceWorker.controller)
        pwaState.cacheName = check.cacheName ?? 'não consultado'
        pwaState.expected = check.results?.length ?? 0
        pwaState.cached = check.results?.filter((item) => item.cached).length ?? 0
        pwaState.lastPreparation = ready ? `Concluída em ${new Date().toLocaleString('pt-BR')}` : 'Pendente: aguardando controle e pré-cache completos'
        publishPwaState()
      })
      .catch((error: unknown) => { console.error('Falha ao registrar Service Worker:', error); pwaState.offline = 'failed'; pwaState.lastPreparation = error instanceof Error ? error.message : 'Falha no registro'; publishPwaState() })
  })
}
