// @vitest-environment happy-dom
/* eslint-disable @typescript-eslint/no-explicit-any */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import RoomPage from './RoomPage'

vi.mock('@monaco-editor/react', async () => {
  const React = await import('react')
  function MockMonacoEditor({ onMount }: any) {
    React.useEffect(() => {
      onMount?.({
        getModel: () => ({}),
        updateOptions: vi.fn(),
        deltaDecorations: vi.fn().mockReturnValue([]),
      })
    }, [onMount])
    return <div data-testid="mock-monaco" />
  }
  return { default: MockMonacoEditor }
})

vi.mock('y-monaco', () => ({
  MonacoBinding: class {
    destroy() {}
  },
}))

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

class FakeSocket {
  static instances: FakeSocket[] = []
  readyState = 0
  binaryType = 'arraybuffer'
  url: string
  onopen: ((e: Event) => void) | null = null
  onmessage: ((e: MessageEvent) => void) | null = null
  onclose: ((e: CloseEvent) => void) | null = null
  onerror: ((e: Event) => void) | null = null

  constructor(url: string) {
    this.url = url
    FakeSocket.instances.push(this)
    queueMicrotask(() => {
      this.readyState = 1
      this.onopen?.(new Event('open'))
    })
  }

  send() {}

  emitJson(payload: unknown) {
    this.onmessage?.(new MessageEvent('message', { data: JSON.stringify(payload) }))
  }

  close() {
    this.readyState = 3
    this.onclose?.(new CloseEvent('close', { code: 1000 }))
  }
}

const ROOM_ID = 'us63-test-room'
const SESSION_ID = '63636363-6363-4363-8363-636363636363'

describe('RoomPage US-63: room-full message on the join page', () => {
  let container: HTMLDivElement
  let root: Root | null = null

  beforeEach(() => {
    FakeSocket.instances = []
    container = document.createElement('div')
    document.body.appendChild(container)
    window.history.pushState({}, '', `/room/${ROOM_ID}`)
    localStorage.clear()
    sessionStorage.clear()
  })

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount()
      })
      root = null
    }
    container.remove()
    vi.unstubAllGlobals()
  })

  function controlSocket(): FakeSocket | undefined {
    return FakeSocket.instances.find((ws) => !ws.url.includes('/docs/'))
  }

  async function joinAndGetRefused(refusal: Record<string, unknown>) {
    root = createRoot(container)
    act(() => {
      root?.render(
        <RoomPage
          wsOptions={{
            WebSocketClass: FakeSocket as unknown as typeof WebSocket,
            sessionId: SESSION_ID,
          }}
        />,
      )
    })

    const input = container.querySelector('input') as HTMLInputElement
    const button = container.querySelector('button') as HTMLButtonElement
    act(() => {
      input.value = 'Late Person'
      input.dispatchEvent(new Event('input', { bubbles: true }))
      button.click()
    })
    await vi.waitFor(() => expect(controlSocket()).toBeTruthy())

    await act(async () => {
      controlSocket()?.emitJson({ type: 'join-refused', reason: 'ROOM_FULL', ...refusal })
    })
  }

  it('shows the server plain-words message when the room is full and keeps the editor hidden', async () => {
    await joinAndGetRefused({ message: 'This room is full. Please try again when a space is available.' })

    await vi.waitFor(() => {
      expect(container.querySelector('[role="alert"]')?.textContent).toContain(
        'This room is full. Please try again when a space is available.',
      )
    })
    expect(container.textContent).not.toContain('ROOM_FULL')
    expect(container.querySelector('[data-testid="mock-monaco"]')).toBeNull()
  })

  it('falls back to plain words, never the raw code, when the refusal has no message', async () => {
    await joinAndGetRefused({})

    await vi.waitFor(() => {
      expect(container.querySelector('[role="alert"]')?.textContent).toContain(
        'This room has reached maximum capacity.',
      )
    })
    expect(container.textContent).not.toContain('ROOM_FULL')
    expect(container.querySelector('[data-testid="mock-monaco"]')).toBeNull()
  })
})
