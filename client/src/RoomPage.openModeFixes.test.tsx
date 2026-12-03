// @vitest-environment happy-dom
/* eslint-disable @typescript-eslint/no-explicit-any */
import { act, useEffect } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import RoomPage from './RoomPage'
import { USER_COLORS } from './userColor'

const mockState = vi.hoisted(() => ({
  setModel: vi.fn(),
  createModel: vi.fn(),
  bindings: [] as Array<{ model: any; awareness: any }>,
  editorDeltaDecorations: vi.fn(),
  activeModel: {} as any,
}))

vi.mock('@monaco-editor/react', () => ({
  default: function MockEditor({ beforeMount, onMount }: any) {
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
          saveViewState: vi.fn(),
          restoreViewState: vi.fn(),
          updateOptions: vi.fn(),
          deltaDecorations: mockState.editorDeltaDecorations,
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
    monacoModel: any
    constructor(_ytext: unknown, model: any, _editors: unknown, awareness: any) {
      this.monacoModel = model
      mockState.bindings.push({ model, awareness })
    }
    destroy() {}
  },
}))

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

function makeSocketClass(mode: 'open' | 'pair') {
  return class MockControlSocket {
    readyState = 0
    binaryType = 'arraybuffer'
    url: string
    onopen: ((e: Event) => void) | null = null
    onmessage: ((e: MessageEvent) => void) | null = null
    onclose: ((e: CloseEvent) => void) | null = null
    onerror: ((e: Event) => void) | null = null

    constructor(url: string) {
      this.url = url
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
              mode,
              preset: mode === 'pair' ? 'debug_together' : null,
              language: 'python',
              permissions: { can_run: true, can_edit: true },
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
}

function moduleJson(overrides: Record<string, unknown> = {}) {
  return {
    module_id: 'mod_a',
    name: 'main.py',
    owner_member_id: 'm_host',
    writers: [],
    is_entry: true,
    pending: false,
    dirty: true,
    ...overrides,
  }
}

function makeFetch(modules: Array<Record<string, unknown>>) {
  return vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (url.endsWith('/save') && init?.method === 'POST') {
      const id = /modules\/([^/]+)\/save/.exec(url)?.[1]
      const saved = modules.find((m) => m.module_id === id) ?? modules[0]
      return { ok: true, status: 200, json: async () => ({ ...saved, dirty: false }) }
    }
    return { ok: true, status: 200, json: async () => modules }
  })
}

describe('Open mode editor fixes', () => {
  let container: HTMLDivElement
  let root: ReturnType<typeof createRoot> | null = null

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    mockState.setModel.mockReset()
    mockState.createModel.mockReset()
    mockState.bindings = []
    mockState.editorDeltaDecorations.mockReset()
    mockState.editorDeltaDecorations.mockReturnValue([])
    mockState.activeModel = { getPositionAt: () => ({ lineNumber: 1, column: 1 }), deltaDecorations: vi.fn() }
    mockState.createModel.mockImplementation((value: string) => ({
      value,
      isDisposed: () => false,
      dispose: vi.fn(),
      getPositionAt: () => ({ lineNumber: 1, column: 1 }),
      getAllDecorations: vi.fn(() => [
        { id: 'y-sel', options: { className: 'yRemoteSelection yRemoteSelection-7' } },
        { id: 'y-head', options: { afterContentClassName: 'yRemoteSelectionHead yRemoteSelectionHead-7' } },
        { id: 'other', options: { className: 'us53-hover-line' } },
      ]),
      deltaDecorations: vi.fn(),
    }))
    window.history.replaceState({}, '', '/room/open-mode-fixes-room')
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

  async function joinRoom(mode: 'open' | 'pair', fetchFn: ReturnType<typeof makeFetch>, awarenessRef?: { current: any }) {
    root = createRoot(container)
    await act(async () => {
      root?.render(
        <RoomPage
          awarenessRef={awarenessRef}
          wsOptions={{
            WebSocketClass: makeSocketClass(mode) as unknown as typeof WebSocket,
            fetchFn: fetchFn as unknown as typeof fetch,
          }}
        />,
      )
    })
    await act(async () => {
      const input = container.querySelector('#display-name') as HTMLInputElement
      const form = container.querySelector('form') as HTMLFormElement
      input.value = 'Alice'
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      await new Promise((r) => setTimeout(r, 80))
    })
  }

  function pressCtrlS(init: KeyboardEventInit = {}) {
    const event = new KeyboardEvent('keydown', { key: 's', code: 'KeyS', ctrlKey: true, bubbles: true, cancelable: true, ...init })
    window.dispatchEvent(event)
    return event
  }

  const saveCalls = (fetchFn: ReturnType<typeof makeFetch>) =>
    fetchFn.mock.calls.filter(([url, init]) => String(url).endsWith('/save') && (init as RequestInit)?.method === 'POST')

  it('Ctrl+S saves the open module when it has unsaved changes and blocks the browser dialog', async () => {
    const fetchFn = makeFetch([moduleJson()])
    await joinRoom('open', fetchFn)

    let event!: KeyboardEvent
    await act(async () => {
      event = pressCtrlS()
      await new Promise((r) => setTimeout(r, 20))
    })

    expect(event.defaultPrevented).toBe(true)
    const calls = saveCalls(fetchFn)
    expect(calls).toHaveLength(1)
    expect(String(calls[0][0])).toContain('/modules/mod_a/save')
  })

  it('Cmd+S saves too, and a held-down key saves only once', async () => {
    const fetchFn = makeFetch([moduleJson()])
    await joinRoom('open', fetchFn)

    await act(async () => {
      pressCtrlS({ ctrlKey: false, metaKey: true, repeat: true })
      await new Promise((r) => setTimeout(r, 10))
    })
    expect(saveCalls(fetchFn)).toHaveLength(0)

    await act(async () => {
      pressCtrlS({ ctrlKey: false, metaKey: true })
      await new Promise((r) => setTimeout(r, 20))
    })
    expect(saveCalls(fetchFn)).toHaveLength(1)
  })

  it('Ctrl+S with nothing to save sends no request but still blocks the browser dialog', async () => {
    const fetchFn = makeFetch([moduleJson({ dirty: false })])
    await joinRoom('open', fetchFn)

    let event!: KeyboardEvent
    await act(async () => {
      event = pressCtrlS()
      await new Promise((r) => setTimeout(r, 20))
    })
    expect(event.defaultPrevented).toBe(true)
    expect(saveCalls(fetchFn)).toHaveLength(0)
  })

  it('Ctrl+S does not save a module the member cannot write', async () => {
    const fetchFn = makeFetch([moduleJson({ owner_member_id: 'm_bob' })])
    await joinRoom('open', fetchFn)

    await act(async () => {
      pressCtrlS()
      await new Promise((r) => setTimeout(r, 20))
    })
    expect(saveCalls(fetchFn)).toHaveLength(0)
  })

  it('ignores other shortcuts and leaves Ctrl+S alone in Pair mode', async () => {
    const openFetch = makeFetch([moduleJson()])
    await joinRoom('open', openFetch)
    await act(async () => {
      pressCtrlS({ key: 'a', code: 'KeyA' })
      pressCtrlS({ shiftKey: true })
      pressCtrlS({ altKey: true })
      await new Promise((r) => setTimeout(r, 20))
    })
    expect(saveCalls(openFetch)).toHaveLength(0)

    await act(async () => {
      root?.unmount()
    })
    root = null
    container.innerHTML = ''
    sessionStorage.clear()

    const pairFetch = makeFetch([])
    await joinRoom('pair', pairFetch)
    let event!: KeyboardEvent
    await act(async () => {
      event = pressCtrlS()
      await new Promise((r) => setTimeout(r, 20))
    })
    expect(event.defaultPrevented).toBe(false)
    expect(saveCalls(pairFetch)).toHaveLength(0)
  })

  it('gives each module binding an awareness that hides you and other modules', async () => {
    const awarenessRef = { current: null as any }
    const fetchFn = makeFetch([moduleJson(), moduleJson({ module_id: 'mod_b', name: 'helper.py', is_entry: false })])
    await joinRoom('open', fetchFn, awarenessRef)

    const awareness = awarenessRef.current
    awareness.getStates().set(701, { module_id: 'mod_a', selection: { anchor: 1, head: 1 } })
    awareness.getStates().set(702, { module_id: 'mod_b', selection: { anchor: 1, head: 1 } })

    const forA = mockState.bindings.find((b) => b.model.value !== undefined && b.awareness)
    expect(forA).toBeDefined()
    const seenByA = [...forA!.awareness.getStates().keys()]
    expect(seenByA).toContain(701)
    expect(seenByA).not.toContain(702)
    expect(seenByA).not.toContain(awareness.clientID)
  })

  it('shows a teammate\'s name label only while they are in the module on screen', async () => {
    const docA = new Y.Doc()
    const docB = new Y.Doc()
    docA.getText('monaco').insert(0, 'print(1)')
    docB.getText('monaco').insert(0, 'x = 2')
    const awarenessRef = { current: null as any }
    const fetchFn = makeFetch([moduleJson(), moduleJson({ module_id: 'mod_b', name: 'helper.py', is_entry: false })])

    root = createRoot(container)
    await act(async () => {
      root?.render(
        <RoomPage
          awarenessRef={awarenessRef}
          moduleDocs={new Map([['mod_a', docA], ['mod_b', docB]])}
          wsOptions={{
            WebSocketClass: makeSocketClass('open') as unknown as typeof WebSocket,
            fetchFn: fetchFn as unknown as typeof fetch,
          }}
        />,
      )
    })
    await act(async () => {
      const input = container.querySelector('#display-name') as HTMLInputElement
      const form = container.querySelector('form') as HTMLFormElement
      input.value = 'Alice'
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      await new Promise((r) => setTimeout(r, 80))
    })

    const awareness = awarenessRef.current
    const labels = () =>
      mockState.editorDeltaDecorations.mock.calls
        .flatMap((call: any[]) => call[1] as any[])
        .filter((d) => d?.options?.after?.content)
    const publish = async (moduleId: string) => {
      awareness.getStates().set(888, {
        user: { name: 'Bob', color: USER_COLORS[1], member_id: 'm_bob' },
        // The relative position is valid in module A only (A's text is longer than B's).
        selection: { head: Y.createRelativePositionFromTypeIndex(docA.getText('monaco'), 3) },
        module_id: moduleId,
      })
      mockState.editorDeltaDecorations.mockClear()
      await act(async () => {
        awareness.emit('change', [{ added: [888], updated: [], removed: [] }, 'remote'])
        await new Promise((r) => setTimeout(r, 20))
      })
    }

    // We are looking at mod_a (the entry module). Bob's cursor is in mod_b: no label here.
    await publish('mod_b')
    expect(labels()).toHaveLength(0)

    // Bob moves into mod_a: his label shows.
    await publish('mod_a')
    expect(labels().map((d) => d.options.after.content)).toEqual(['Bob'])
    expect(labels()[0].options.hoverMessage.value).toBe('Bob · participant')
  })

  it('clears stale remote carets from the module being left and the one being opened, and retracts the local selection', async () => {
    const awarenessRef = { current: null as any }
    const fetchFn = makeFetch([moduleJson(), moduleJson({ module_id: 'mod_b', name: 'helper.py', is_entry: false })])
    await joinRoom('open', fetchFn, awarenessRef)

    const awareness = awarenessRef.current
    awareness.setLocalStateField('selection', { anchor: 1, head: 1 })
    const changes: unknown[] = []
    awareness.on('change', (_: unknown, origin: unknown) => changes.push(origin))
    const modelA = mockState.activeModel
    expect(modelA.getAllDecorations).toBeDefined()

    await act(async () => {
      ;(container.querySelector('[data-testid="select-module-mod_b"]') as HTMLButtonElement).click()
      await new Promise((r) => setTimeout(r, 20))
    })

    expect(modelA.deltaDecorations).toHaveBeenCalledWith(['y-sel', 'y-head'], [])
    const modelB = mockState.activeModel
    expect(modelB).not.toBe(modelA)
    expect(modelB.deltaDecorations).toHaveBeenCalledWith(['y-sel', 'y-head'], [])
    expect(awareness.getLocalState().selection).toBeNull()
    expect(changes).toContain('module-switch')
  })
})
