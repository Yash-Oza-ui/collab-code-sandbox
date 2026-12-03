// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it } from 'vitest'
import CollabCodeLogo from './CollabCodeLogo'

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

describe('CollabCodeLogo', () => {
  let container: HTMLDivElement | null = null
  let root: Root | null = null

  afterEach(async () => {
    if (root) {
      await act(async () => root?.unmount())
      root = null
    }
    container?.remove()
    container = null
  })

  it('renders compact variant by default and sandbox variant when specified', async () => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)

    await act(async () => {
      root?.render(<CollabCodeLogo />)
    })
    expect(container.textContent).toBe('CollabCode')
    expect(container.querySelector('#cc-logo-compact')).not.toBeNull()
    expect(container.querySelector('svg')?.getAttribute('width')).toBe('28')

    await act(async () => {
      root?.render(<CollabCodeLogo variant="sandbox" size={40} />)
    })
    expect(container.textContent).toBe('CollabCode Sandbox')
    expect(container.querySelector('#cc-logo-sandbox')).not.toBeNull()
    expect(container.querySelector('svg')?.getAttribute('width')).toBe('40')
  })
})
