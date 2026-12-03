// @vitest-environment happy-dom
/* eslint-disable @typescript-eslint/no-explicit-any */
import { act, useEffect } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import RoomPage from './RoomPage'
import { USER_COLORS } from './userColor'

const mockState = vi.hoisted(() => ({
  setEOL: vi.fn(),
  setModelLanguage: vi.fn(),
  updateOptions: vi.fn(),
  setPosition: vi.fn(),
  getPositionAt: (offset: number) => ({ lineNumber: 1, column: offset + 1 }),
  deltaDecorations: vi.fn(() => ['dec-1']),
  selections: [{ startLineNumber: 1, endLineNumber: 1 }] as Array<{ startLineNumber: number; endLineNumber: number }>,
  cursorListeners: [] as Array<() => void>,
}))

vi.mock('@monaco-editor/react', () => ({
  default: function MockEditor({ beforeMount, onMount }: any) {
    useEffect(() => {
      const model = {
        getEOL: () => '\n',
        setEOL: mockState.setEOL,
        getPositionAt: (offset: number) => mockState.getPositionAt(offset),
        getLineMaxColumn: () => 20,
        getLineCount: () => 2,
        isDisposed: () => false,
        deltaDecorations: vi.fn(() => []),
        applyEdits: vi.fn(),
      }
      const fakeMonaco = {
        editor: {
          EndOfLineSequence: { LF: 0, CRLF: 1 },
          defineTheme: vi.fn(),
          createModel: vi.fn(() => model),
          setModelLanguage: mockState.setModelLanguage,
        },
        KeyCode: { Enter: 3, Backspace: 1, Delete: 20 },
      }
      beforeMount?.(fakeMonaco)
      onMount?.(
        {
          getModel: () => model,
          setModel: vi.fn(),
          getSelections: () => mockState.selections,
          getPosition: () => ({ lineNumber: mockState.selections[0]?.startLineNumber ?? 1, column: 1 }),
          setPosition: mockState.setPosition,
          saveViewState: vi.fn(),
          restoreViewState: vi.fn(),
          updateOptions: mockState.updateOptions,
          deltaDecorations: mockState.deltaDecorations,
          onDidChangeCursorSelection: (cb: () => void) => {
            mockState.cursorListeners.push(cb)
            return { dispose: vi.fn() }
          },
          onDidChangeModelContent: () => ({ dispose: vi.fn() }),
          onKeyDown: () => ({ dispose: vi.fn() }),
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
    constructor(_ytext: unknown, model: any) {
      this.monacoModel = model
    }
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
  send = vi.fn((data: unknown) => {
    if (typeof data !== 'string') return
    const msg = JSON.parse(data) as Record<string, unknown>
    if (msg.type !== 'join') return
    queueMicrotask(() => {
      this.onmessage?.(
        new MessageEvent('message', {
          data: JSON.stringify({
            type: 'joined',
            member_id: 'm_oza',
            role: 'host',
            mode: 'pair',
            preset: 'debug_together',
            permissions: { can_edit: true, can_run: true },
          }),
        }),
      )
      this.onmessage?.(
        new MessageEvent('message', {
          data: JSON.stringify({
            type: 'roster',
            members: [
              { member_id: 'm_oza', display_name: 'Oza', role: 'host', permissions: { can_edit: true, can_run: true } },
              { member_id: 'm_peer', display_name: 'kiiirtan', role: 'participant', permissions: { can_edit: true, can_run: true } },
            ],
          }),
        }),
      )
    })
  })
  close = vi.fn()
  constructor(url: string) {
    this.url = url
    MockControlSocket.instances.push(this)
    queueMicrotask(() => {
      this.readyState = 1
      this.onopen?.(new Event('open'))
    })
  }
}

describe('RoomPage editor fixes', () => {
  let container: HTMLDivElement
  let root: ReturnType<typeof createRoot>

  beforeEach(() => {
    MockControlSocket.instances = []
    mockState.setEOL.mockClear()
    mockState.setModelLanguage.mockClear()
    mockState.updateOptions.mockClear()
    mockState.setPosition.mockClear()
    mockState.getPositionAt = (offset: number) => ({ lineNumber: 1, column: offset + 1 })
    mockState.deltaDecorations.mockClear()
    mockState.selections = [{ startLineNumber: 1, endLineNumber: 1 }]
    mockState.cursorListeners = []
    sessionStorage.clear()
    localStorage.clear()
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => {
      root.unmount()
    })
    container.remove()
  })

  async function mountPairRoom() {
    const docRef = { current: null as Y.Doc | null }
    const awarenessRef = { current: null as any }
    const fetchFn = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({}) })

    window.history.pushState({}, '', '/room/pair-fixes-room')

    await act(async () => {
      root.render(
        <RoomPage
          docRef={docRef}
          awarenessRef={awarenessRef}
          wsOptions={{
            WebSocketClass: MockControlSocket as unknown as typeof WebSocket,
            fetchFn: fetchFn as unknown as typeof fetch,
            githubFetchFn: fetchFn as unknown as typeof fetch,
          }}
        />,
      )
    })

    const input = container.querySelector('input[type="text"]') as HTMLInputElement | null
    const form = input?.closest('form')
    if (input && form) {
      await act(async () => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
        setter?.call(input, 'Oza')
        input.dispatchEvent(new Event('input', { bubbles: true }))
        form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
        await new Promise((r) => setTimeout(r, 20))
      })
    }

    return { doc: docRef.current!, awareness: awarenessRef.current! }
  }

  it('syncs Pair mode filename, dropdown, and Monaco model language across devices via room-meta', async () => {
    const { doc } = await mountPairRoom()

    const editorBarTitle = container.querySelector('.editor-bar strong.mono')
    expect(editorBarTitle?.textContent).toBe('main.py')

    const select = container.querySelector('select[aria-label="Language"]') as HTMLSelectElement
    expect(select).not.toBeNull()

    await act(async () => {
      select.value = 'cpp'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })

    expect(container.querySelector('.editor-bar strong.mono')?.textContent).toBe('main.cpp')
    expect(mockState.setModelLanguage).toHaveBeenCalledWith(expect.anything(), 'cpp')
    expect(doc.getMap<string>('room-meta').get('language')).toBe('cpp')

    // Simulate remote peer changing language to Java via Yjs room-meta sync
    await act(async () => {
      doc.getMap<string>('room-meta').set('language', 'java')
    })

    expect(container.querySelector('.editor-bar strong.mono')?.textContent).toBe('main.java')
    expect(select.value).toBe('java')
    expect(mockState.setModelLanguage).toHaveBeenCalledWith(expect.anything(), 'java')
  })

  it('forces LF EOL on Monaco model before binding to avoid Windows/macOS CRLF sync desync', async () => {
    await mountPairRoom()
    expect(mockState.setEOL).toHaveBeenCalledWith(0)
  })

  it('renders continuous non-blinking cursor labels and locks same-line edits when peer arrived first', async () => {
    mockState.selections = [{ startLineNumber: 2, endLineNumber: 2 }]
    const { doc, awareness } = await mountPairRoom()
    const ytext = doc.getText('monaco')
    ytext.insert(0, 'hello\nworld')

    const remoteRel = Y.createRelativePositionFromTypeIndex(ytext, 2)
    await act(async () => {
      const remoteClientId = Math.max(1, awareness.clientID + 1)
      awareness.getStates().set(remoteClientId, {
        user: { name: 'kiiirtan', color: USER_COLORS[1], member_id: 'm_peer' },
        selection: { head: remoteRel, anchor: remoteRel },
      })
      awareness.emit('change', [{ added: [remoteClientId], updated: [], removed: [] }, 'remote'])
      await new Promise((r) => setTimeout(r, 20))
    })

    // Label rendered continuously (not is-idle)
    const lastDecCall = mockState.deltaDecorations.mock.calls.at(-1) as unknown as [string[], any[]] | undefined
    expect(lastDecCall?.[1]?.[0]?.options?.after?.content).toBe('kiiirtan')
    expect(lastDecCall?.[1]?.[0]?.options?.after?.inlineClassName).not.toContain('is-idle')

    // Redundant awareness change at same cursor position does NOT re-call deltaDecorations (prevents blinking)
    const countBefore = mockState.deltaDecorations.mock.calls.length
    await act(async () => {
      awareness.emit('change', [{ added: [], updated: [], removed: [] }, 'noop'])
      await new Promise((r) => setTimeout(r, 20))
    })
    expect(mockState.deltaDecorations.mock.calls.length).toBe(countBefore)

    // Local tries to land on line 1 after peer was already on line 1 -> bounced to unlocked line 2
    await act(async () => {
      mockState.selections = [{ startLineNumber: 1, endLineNumber: 1 }]
      mockState.cursorListeners.forEach((cb) => cb())
      await new Promise((r) => setTimeout(r, 5))
    })
    expect(mockState.setPosition).toHaveBeenCalledWith({ lineNumber: 2, column: 20 })
    expect(container.querySelector('[data-testid="line-lock-indicator"]')?.textContent).toContain('Line 1 is being edited by kiiirtan')
    expect(mockState.updateOptions).toHaveBeenLastCalledWith({ readOnly: false })

    // Unified People palette in Pair mode matches Open mode (role lowercase with CSS capitalize, (you) lowercase)
    const hostRow = container.querySelector('[data-testid="participant-m_oza"]')
    expect(hostRow?.textContent).toContain('Oza (you)')
    expect(hostRow?.textContent).toContain('host')
  })

  it('does not skip over a peer on line 2 when pressing Enter on line 1', async () => {
    mockState.selections = [{ startLineNumber: 1, endLineNumber: 1 }]
    const { doc, awareness } = await mountPairRoom()
    const ytext = doc.getText('monaco')
    mockState.getPositionAt = (offset: number) => {
      const lines = ytext.toString().split('\n')
      let rem = offset
      for (let i = 0; i < lines.length; i++) {
        if (rem <= lines[i].length) return { lineNumber: i + 1, column: rem + 1 }
        rem -= lines[i].length + 1
      }
      return { lineNumber: lines.length, column: 1 }
    }
    ytext.insert(0, 'abc\ndef')

    // Peer is on line 2 (offset 5 -> line 2 in 'abc\ndef')
    const remoteRel = Y.createRelativePositionFromTypeIndex(ytext, 5)
    await act(async () => {
      const remoteClientId = Math.max(1, awareness.clientID + 1)
      awareness.getStates().set(remoteClientId, {
        user: { name: 'kiiirtan', color: USER_COLORS[1], member_id: 'm_peer' },
        selection: { head: remoteRel, anchor: remoteRel },
      })
      awareness.emit('change', [{ added: [remoteClientId], updated: [], removed: [] }, 'remote'])
      await new Promise((r) => setTimeout(r, 20))
    })

    mockState.setPosition.mockClear()

    // Local presses Enter on line 1 -> Y.Text becomes 'abc\n\ndef', shifting peer to line 3,
    // and local cursor moves to line 2 (NOT bounced to line 3/4!).
    await act(async () => {
      ytext.insert(3, '\n')
      mockState.selections = [{ startLineNumber: 2, endLineNumber: 2 }]
      mockState.cursorListeners.forEach((cb) => cb())
      await new Promise((r) => setTimeout(r, 10))
    })

    expect(mockState.setPosition).not.toHaveBeenCalled()
  })
})
