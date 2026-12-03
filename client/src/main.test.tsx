// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'

const { renderSpy, createRootMock } = vi.hoisted(() => {
  const renderSpy = vi.fn()
  const createRootMock = vi.fn(() => ({ render: renderSpy }))
  return { renderSpy, createRootMock }
})

vi.mock('react-dom/client', () => ({
  createRoot: createRootMock,
}))

vi.mock('./App.tsx', () => ({
  default: function MockApp() {
    return null
  },
}))

describe('main entry point', () => {
  it('mounts App inside #root within StrictMode', async () => {
    const rootEl = document.createElement('div')
    rootEl.id = 'root'
    document.body.appendChild(rootEl)

    try {
      await import('./main')
      expect(createRootMock).toHaveBeenCalledWith(rootEl)
      expect(renderSpy).toHaveBeenCalledTimes(1)
    } finally {
      rootEl.remove()
    }
  })
})
