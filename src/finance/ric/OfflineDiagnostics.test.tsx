import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import type { PwaState } from '../../main'
import { MoreArea } from './RicApp'

describe('Mais', () => {
  it('renders the area and offline diagnosis when the browser has no Service Worker API', () => {
    const pwa: PwaState = {
      offline: 'preparing',
      update: false,
      registered: false,
      controlled: false,
      cacheName: 'desconhecido',
      expected: 0,
      cached: 0,
      lastPreparation: 'Ainda não verificada',
    }

    const markup = renderToStaticMarkup(createElement(MoreArea, {
      pwa,
      showDiagnostics: true,
      legacyStorage: false,
      setLegacyStorage: () => false,
    }))

    expect(markup).toContain('<h1>Mais</h1>')
    expect(markup).toContain('Diagnóstico offline')
    expect(markup).toContain('Service Worker não suportado neste contexto')
    expect(markup).toContain('Exportar cópia criptografada')
  })
})
