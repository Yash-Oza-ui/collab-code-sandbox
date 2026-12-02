// @vitest-environment happy-dom
/* eslint-disable @typescript-eslint/no-explicit-any */
import { act, useEffect } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import RoomPage from './RoomPage'
import PairRoomShell from './PairRoomShell'

const mockState = vi.hoisted(() => ({
  saveViewState: vi.fn(),
  restoreViewState: vi.fn(),
  setModel: vi.fn(),
  createModel: vi.fn(),
  deltaDecorations: vi.fn(),
  lastOptions: null as Record<string, unknown> | null,
  activeModel: {} as any,
}))

vi.mock('@monaco-editor/react', () => ({
  default: function MockEditor({ beforeMount, onMount, options }: any) {
    mockState.lastOptions = options ?? null
    useEffect(() => {
      const fakeMonaco = {
        editor: {
          defineTheme: vi.fn(),
          createModel: mockState.createModel,
          setModelLanguage: vi.fn(),
        },
      }
      beforeMount?.(fakeMonaco)
      onMount?.(
        {
          getModel: () => mockState.activeModel,
          setModel: (m: any) => {
            mockState.activeModel = m
            mockState.setModel(m)
          },
          saveViewState: mockState.saveViewState,
          restoreViewState: mockState.restoreViewState,
          updateOptions: vi.fn(),
          deltaDecorations: mockState.deltaDecorations,
        },
        fakeMonaco,
      )
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])
    return <div data-testid="mock-monaco-editor" />
  },
}))

vi.mock('y-monaco', () => ({
  MonacoBinding: class {
    destroy() {}
  },
}))

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

class MockControlSocket {
  static instances: MockControlSocket[] = []
  readyState = 0
  binaryType = 'arraybuffer'
  url: string
  onopen: ((e: Event) => void) | null = null
  onmessage: ((e: MessageEvent) => void) | null = null
  onclose: ((e: CloseEvent) => void) | null = null
  onerror: ((e: Event) => void) | null = null

  constructor(url: string) {
    this.url = url
    MockControlSocket.instances.push(this)
    queueMicrotask(() => {
      this.readyState = 1
      this.onopen?.(new Event('open'))
    })
  }

  send(data: unknown) {
    if (typeof data !== 'string') return
    const msg = JSON.parse(data) as Record<string, unknown>
    if (msg.type !== 'join') return
    setTimeout(() => {
      this.onmessage?.(
        new MessageEvent('message', {
          data: JSON.stringify({
            type: 'joined',
            member_id: 'm_host',
            role: 'host',
            mode: 'open',
            preset: null,
            language: 'python',
            permissions: { can_run: true },
          }),
        }),
      )
      this.onmessage?.(
        new MessageEvent('message', {
          data: JSON.stringify({
            type: 'roster',
            members: [
              { member_id: 'm_host', display_name: 'Alice', role: 'host' },
              { member_id: 'm_bob', display_name: 'Bob', role: 'participant' },
            ],
          }),
        }),
      )
    }, 5)
  }

  close() {
    this.readyState = 3
  }
}

describe('US-07 browser compatibility fixes', () => {
  let container: HTMLDivElement
  let root: ReturnType<typeof createRoot> | null = null

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    MockControlSocket.instances = []
    mockState.saveViewState.mockReset()
    mockState.restoreViewState.mockReset()
    mockState.setModel.mockReset()
    mockState.createModel.mockReset()
    mockState.deltaDecorations.mockReset()
    mockState.activeModel = {
      getPositionAt: () => ({ lineNumber: 1, column: 1 }),
      deltaDecorations: vi.fn(),
    }
    mockState.createModel.mockImplementation((value: string) => ({
      id: Math.random(),
      value,
      isDisposed: () => false,
      dispose: vi.fn(),
      getPositionAt: () => ({ lineNumber: 1, column: 1 }),
      deltaDecorations: vi.fn(),
    }))
    mockState.deltaDecorations.mockReturnValue(['dec-1'])
    window.history.replaceState({}, '', '/room/us07-browser-fix-room')
  })

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root?.unmount()
      })
      root = null
    }
    container.remove()
    localStorage.clear()
    sessionStorage.clear()
  })

  it('guards against re-entrant deltaDecorations calls when awareness fires recursively', async () => {
    const docRef = { current: null as Y.Doc | null }
    const awarenessRef = { current: null as any }
    let nestedTriggerCount = 0

    mockState.deltaDecorations.mockImplementation(() => {
      if (nestedTriggerCount === 0 && awarenessRef.current) {
        nestedTriggerCount += 1
        awarenessRef.current.emit('change', [{ added: [], updated: [999], removed: [] }, 'remote'])
      }
      return ['dec-1']
    })

    const fetchFn = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => [
        { module_id: 'mod_a', name: 'main.py', owner_member_id: 'm_host', writers: [], is_entry: true, pending: false },
      ],
    })

    root = createRoot(container)
    await act(async () => {
      root?.render(
        <RoomPage
          docRef={docRef}
          awarenessRef={awarenessRef}
          wsOptions={{
            WebSocketClass: MockControlSocket as unknown as typeof WebSocket,
            fetchFn: fetchFn as unknown as typeof fetch,
          }}
        />,
      )
    })

    await act(async () => {
      const inp = container.querySelector('#display-name') as HTMLInputElement
      const form = container.querySelector('form') as HTMLFormElement
      inp.value = 'Alice'
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      await new Promise((r) => setTimeout(r, 80))
    })

    // Trigger remote awareness update; nested emit inside deltaDecorations must NOT recurse synchronously
    mockState.deltaDecorations.mockClear()
    nestedTriggerCount = 0
    await act(async () => {
      awarenessRef.current?.emit('change', [{ added: [999], updated: [], removed: [] }, 'remote'])
      await new Promise((r) => setTimeout(r, 40))
    })

    // Synchronous recursion would loop; deferred scheduling handles at most 2 bounded calls
    expect(mockState.deltaDecorations.mock.calls.length).toBeLessThanOrEqual(2)
  })

  it('saves and restores Monaco viewState when switching between Open-mode modules', async () => {
    const viewStateA = { cursorState: [{ position: { lineNumber: 3, column: 7 } }] }
    const viewStateB = { cursorState: [{ position: { lineNumber: 1, column: 2 } }] }
    let callIdx = 0
    mockState.saveViewState.mockImplementation(() => (callIdx++ === 0 ? viewStateA : viewStateB))

    const fetchFn = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => [
        { module_id: 'mod_a', name: 'main.py', owner_member_id: 'm_host', writers: [], is_entry: true, pending: false },
        { module_id: 'mod_b', name: 'helper.py', owner_member_id: 'm_host', writers: [], is_entry: false, pending: false },
      ],
    })

    root = createRoot(container)
    await act(async () => {
      root?.render(
        <RoomPage
          wsOptions={{
            WebSocketClass: MockControlSocket as unknown as typeof WebSocket,
            fetchFn: fetchFn as unknown as typeof fetch,
          }}
        />,
      )
    })

    await act(async () => {
      const inp = container.querySelector('#display-name') as HTMLInputElement
      const form = container.querySelector('form') as HTMLFormElement
      inp.value = 'Alice'
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      await new Promise((r) => setTimeout(r, 80))
    })

    // Switch from mod_a -> mod_b
    await act(async () => {
      const btnB = container.querySelector('[data-testid="select-module-mod_b"]') as HTMLButtonElement
      btnB.click()
      await new Promise((r) => setTimeout(r, 20))
    })
    expect(mockState.saveViewState).toHaveBeenCalledTimes(1)

    // Switch back from mod_b -> mod_a
    await act(async () => {
      const btnA = container.querySelector('[data-testid="select-module-mod_a"]') as HTMLButtonElement
      btnA.click()
      await new Promise((r) => setTimeout(r, 20))
    })
    expect(mockState.restoreViewState).toHaveBeenCalledWith(viewStateA)
    expect(mockState.lastOptions?.occurrencesHighlight).toBe('off')
  })

  it('does not show Copied! in PairRoomShell when clipboard write rejects', async () => {
    const failingInvite = vi.fn().mockRejectedValue(new Error('Clipboard blocked'))
    root = createRoot(container)
    await act(async () => {
      root?.render(
        <PairRoomShell
          roomTitle="room-1"
          onInvite={failingInvite}
          codePane={<div />}
          outputPane={<div />}
        />,
      )
    })

    const inviteBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Invite'),
    ) as HTMLButtonElement
    await act(async () => {
      inviteBtn.click()
      await new Promise((r) => setTimeout(r, 20))
    })

    expect(failingInvite).toHaveBeenCalledTimes(1)
    expect(inviteBtn.textContent).toBe('Invite')
  })
})
