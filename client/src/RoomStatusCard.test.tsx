// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import RoomStatusCard, { type RoomEdgeKind } from './RoomStatusCard'

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

describe('Screen 6 RoomStatusCard', () => {
  let container: HTMLDivElement
  let root: ReturnType<typeof createRoot> | null = null

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
  })

  afterEach(async () => {
    if (root) {
      await act(async () => { root?.unmount() })
      root = null
    }
    container.remove()
  })

  it.each<[RoomEdgeKind, string, string]>([
    ['invalid_link', 'Invalid room link', 'Create a room'],
    ['not_found', 'Room not found', 'Create a room'],
    ['closed', 'This room has been closed', 'Create a room'],
    ['removed', 'The Host removed you', 'Go home'],
    ['link_changed', 'The room link changed', 'Go home'],
  ])('renders stage card for %s', (kind, heading, cta) => {
    root = createRoot(container)
    act(() => { root?.render(<RoomStatusCard kind={kind} onHome={vi.fn()} />) })
    expect(container.querySelector('h1')?.textContent).toBe(heading)
    expect(container.querySelector('[data-testid="status-home-link"]')?.textContent).toBe(cta)
  })

  it('triggers onRetry for full and connection stages, and renders compact banners', () => {
    const onRetry = vi.fn()
    root = createRoot(container)
    act(() => { root?.render(<RoomStatusCard kind="full" onRetry={onRetry} />) })
    expect(container.querySelector('h1')?.textContent).toBe('This room is full')
    act(() => { (container.querySelector('[data-testid="status-retry-button"]') as HTMLButtonElement).click() })
    expect(onRetry).toHaveBeenCalledTimes(1)

    act(() => { root?.render(<RoomStatusCard kind="reconnecting" variant="banner" />) })
    expect(container.querySelector('[data-testid="status-banner-reconnecting"]')?.textContent).toContain('Reconnecting to the room')
  })
})
