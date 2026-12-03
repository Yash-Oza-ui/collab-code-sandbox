// @vitest-environment happy-dom
/* eslint-disable @typescript-eslint/no-explicit-any */
import { act, useEffect } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RefObject } from 'react'
import * as Y from 'yjs'
import RoomPage from './RoomPage'

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

const mockMonaco = vi.hoisted(() => ({
  instances: [] as any[],
  hoverProviders: [] as Array<(model: any, pos: { lineNumber: number }) => any>,
  mouseMoveHandlers: [] as Array<(ev: any) => void>,
  mouseLeaveHandlers: [] as Array<() => void>,
  contentChangeHandlers: [] as Array<() => void>,
  activeModel: null as any,
  models: [] as any[],
  reset() {
    this.instances = []
    this.hoverProviders = []
    this.mouseMoveHandlers = []
    this.mouseLeaveHandlers = []
    this.contentChangeHandlers = []
    this.activeModel = null
    this.models = []
  },
}))

function createMockModel(initialValue = '') {
  let content = initialValue
  return {
    uri: { toString: () => `inmemory://model/${Math.random()}` },
    isDisposed: () => false,
    dispose: vi.fn(),
    getValue: () => content,
    setValue: (v: string) => {
      content = v
    },
    getLineContent: (lineNumber: number) => content.split('\n')[lineNumber - 1] ?? '',
    getLineMaxColumn: (lineNumber: number) => (content.split('\n')[lineNumber - 1]?.length ?? 0) + 1,
    getOffsetAt: ({ lineNumber, column }: { lineNumber: number; column: number }) => {
      const lines = content.split('\n')
      let offset = 0
      for (let i = 0; i < lineNumber - 1 && i < lines.length; i++) offset += lines[i].length + 1
      return offset + column - 1
    },
    getAllDecorations: () => [{ id: 'stale-y-1', options: { className: 'yRemoteSelection' } }],
    deltaDecorations: vi.fn(() => []),
  }
}

vi.mock('@monaco-editor/react', () => ({
  default: function MockMonacoEditor({ beforeMount, onMount }: any) {
    useEffect(() => {
      class MockRange {
        startLineNumber: number
        startColumn: number
        endLineNumber: number
        endColumn: number
        constructor(sL: number, sC: number, eL: number, eC: number) {
          this.startLineNumber = sL
          this.startColumn = sC
          this.endLineNumber = eL
          this.endColumn = eC
        }
      }
      const fakeMonaco = {
        Range: MockRange,
        editor: {
          defineTheme: vi.fn(),
          createModel: vi.fn((val: string) => {
            const m = createMockModel(val)
            mockMonaco.models.push(m)
            return m
          }),
          setModelLanguage: vi.fn(),
        },
        languages: {
          registerHoverProvider: vi.fn((_lang: string, provider: { provideHover: any }) => {
            mockMonaco.hoverProviders.push(provider.provideHover)
            return { dispose: vi.fn() }
          }),
        },
      }
      mockMonaco.activeModel = createMockModel('print("hi")')
      const editorInstance = {
        getModel: () => mockMonaco.activeModel,
        setModel: vi.fn((m: any) => {
          mockMonaco.activeModel = m
        }),
        saveViewState: vi.fn(() => ({ cursor: 1 })),
        restoreViewState: vi.fn(),
        updateOptions: vi.fn(),
        deltaDecorations: vi.fn((_old: string[], next: any[]) => next.map((_, idx) => `dec_${idx}`)),
        getScrolledVisiblePosition: vi.fn(() => ({ top: 10, left: 20, height: 18 })),
        onDidChangeModelContent: vi.fn((cb: () => void) => {
          mockMonaco.contentChangeHandlers.push(cb)
          return { dispose: vi.fn() }
        }),
        onMouseMove: vi.fn((cb: (ev: any) => void) => {
          mockMonaco.mouseMoveHandlers.push(cb)
          return { dispose: vi.fn() }
        }),
        onMouseLeave: vi.fn((cb: () => void) => {
          mockMonaco.mouseLeaveHandlers.push(cb)
          return { dispose: vi.fn() }
        }),
      }
      beforeMount?.(fakeMonaco)
      onMount?.(editorInstance, fakeMonaco)
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])
    return <div data-testid="mock-monaco" />
  },
}))

vi.mock('y-monaco', () => ({
  MonacoBinding: class {
    monacoModel: any
    constructor(_ytext: unknown, model: any) {
      this.monacoModel = model
    }
    destroy = vi.fn()
  },
}))

class FakeSocket {
  static all: FakeSocket[] = []
  static reset() {
    this.all = []
  }
  url: string
  readyState = 0
  binaryType = 'arraybuffer'
  onopen: ((e: Event) => void) | null = null
  onmessage: ((e: MessageEvent) => void) | null = null
  onerror: ((e: Event) => void) | null = null
  onclose: ((e: CloseEvent) => void) | null = null
  mode: 'pair' | 'open' = 'pair'

  constructor(url: string) {
    this.url = url
    FakeSocket.all.push(this)
    queueMicrotask(() => {
      this.readyState = 1
      this.onopen?.(new Event('open'))
    })
  }

  send = vi.fn((raw: unknown) => {
    if (typeof raw !== 'string') return
    const parsed = JSON.parse(raw) as { type?: string }
    if (parsed.type === 'join') {
      queueMicrotask(() => {
        this.emitJson({
          type: 'joined',
          member_id: 'm_host',
          role: 'host',
          mode: this.mode,
          preset: this.mode === 'pair' ? 'debug_together' : null,
          language: 'python',
          permissions: { can_edit: true, can_run: true },
        })
        this.emitJson({
          type: 'roster',
          members: [
            { member_id: 'm_host', display_name: 'Alice', role: 'host' },
            { member_id: 'm_bob', display_name: 'Bob', role: 'participant' },
          ],
        })
      })
    }
  })

  emitJson(payload: unknown) {
    this.onmessage?.(new MessageEvent('message', { data: JSON.stringify(payload) }))
  }

  close(code = 1000, reason = '') {
    this.readyState = 3
    this.onclose?.({ code, reason } as CloseEvent)
  }
}

function makeRoomSocketClass(mode: 'pair' | 'open') {
  return class extends FakeSocket {
    constructor(url: string) {
      super(url)
      this.mode = mode
    }
  } as unknown as typeof WebSocket
}

async function submitJoin(container: HTMLElement, name = 'Alice') {
  await vi.waitFor(() => expect(container.querySelector('#display-name')).not.toBeNull())
  const input = container.querySelector<HTMLInputElement>('#display-name')!
  const form = container.querySelector<HTMLFormElement>('form')!
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  await act(async () => {
    setter.call(input, name)
    input.dispatchEvent(new Event('input', { bubbles: true }))
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
  })
  await vi.waitFor(() => expect(container.querySelector('[data-testid="mock-monaco"]')).not.toBeNull())
}

describe('RoomPage white-box coverage paths', () => {
  let container: HTMLDivElement
  let root: Root | null = null

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    FakeSocket.reset()
    mockMonaco.reset()
    localStorage.clear()
    sessionStorage.clear()
    window.history.replaceState({}, '', '/room/test-room-whitebox-001')
  })

  afterEach(async () => {
    if (root) {
      await act(async () => root?.unmount())
      root = null
    }
    container.remove()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('exercises Pair mode Monaco hover tooltips, language switch, Insights verification/slowdown/save, share/invite/log/modals, and socket edge errors', async () => {
    const docRef: RefObject<Y.Doc | null> = { current: null }
    const navigate = vi.fn()
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })

    localStorage.setItem('collab_owner_token:test-room-whitebox-001', 'test-host-label')

    const fetchFn = vi.fn().mockImplementation(async (url: string, init?: { body?: string }) => {
      if (url.includes('/v1/auth/github/session')) {
        return { ok: true, status: 200, json: async () => ({ authenticated: false, github_username: null, avatar_url: null }) }
      }
      if (url.includes('/audit-log')) {
        return { ok: true, status: 200, json: async () => [] }
      }
      if (url.includes('/saved-tests')) {
        return { ok: false, status: 500, json: async () => ({}) }
      }
      if (url.includes('/share')) {
        return { ok: true, status: 200, json: async () => ({ visibility: 'room' }) }
      }
      if (url.includes('/v1/runs')) {
        const body = init?.body ? (JSON.parse(init.body) as { request_id?: string }) : {}
        return {
          ok: true,
          status: 200,
          json: async () => ({
            request_id: body.request_id ?? 'run-1',
            room_id: 'test-room-whitebox-001',
            language: 'python',
            stdout: '42\n',
            stderr: '',
            exit_code: 0,
            execution_time_ms: 15,
            peak_memory_mb: 3.1,
            timed_out: false,
            oom_killed: false,
            failure_kind: null,
            output_truncated: false,
            message: null,
            compile_time_ms: null,
            runner: { member_id: 'm_host', display_name: 'Alice' },
            ran_at: '2026-12-03T12:00:00Z',
            visibility: 'private',
          }),
        }
      }
      return { ok: true, status: 200, json: async () => ({}) }
    })

    root = createRoot(container)
    await act(async () => {
      root?.render(
        <RoomPage
          docRef={docRef}
          navigate={navigate}
          wsOptions={{
            sessionId: 'sess-host-1',
            syncWsUrl: 'ws://localhost:8081/ws/rooms',
            executionApiUrl: 'http://exec.test',
            WebSocketClass: makeRoomSocketClass('pair'),
            fetchFn: fetchFn as unknown as typeof fetch,
            githubFetchFn: fetchFn as unknown as typeof fetch,
          }}
        />,
      )
    })

    await submitJoin(container, 'Alice')

    const controlWs = FakeSocket.all.find((s) => !s.url.includes('/docs'))!
    const docWs = FakeSocket.all.find((s) => s.url.includes('/docs'))!

    // Exercise Pair-mode language select change
    const langSelect = container.querySelector<HTMLSelectElement>('select[aria-label="Language"]')!
    const selSetter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!
    await act(async () => {
      selSetter.call(langSelect, 'cpp')
      langSelect.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(langSelect.value).toBe('cpp')

    // Verify hoverProvider returns null when authorsEnabledRef is false (Pair mode)
    docRef.current?.getText('monaco').insert(0, 'print("pair")\n')
    mockMonaco.activeModel.setValue('print("pair")\n')
    const pairHover = mockMonaco.hoverProviders[0]?.(mockMonaco.activeModel, { lineNumber: 1 })
    expect(pairHover).toBeNull()
    act(() => {
      mockMonaco.contentChangeHandlers.forEach((cb) => cb())
      mockMonaco.mouseMoveHandlers.forEach((cb) => cb({ target: { position: { lineNumber: 1 } } }))
      mockMonaco.mouseLeaveHandlers.forEach((cb) => cb())
    })

    // Open Log & Invite & Logo
    const activityBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('.rail-btn')).find((b) =>
      b.textContent?.includes('Activity'),
    )!
    await act(async () => activityBtn.click())
    const inviteBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find((b) => b.textContent === 'Invite')!
    await act(async () => {
      await inviteBtn.click()
    })
    expect(writeText).toHaveBeenCalled()

    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[title="CollabCode Home"]')!.click()
    })
    expect(navigate).toHaveBeenCalledWith('/')

    // Emit control socket events: analysis-result, run-result (private so Share button shows), edit-rejected variants, doc error/close
    const runReqId = '11111111-1111-4111-8111-111111111111'
    await act(async () => {
      controlWs.emitJson({
        type: 'run-result',
        request_id: runReqId,
        room_id: 'test-room-whitebox-001',
        language: 'python',
        stdout: '42\n',
        stderr: '',
        exit_code: 0,
        execution_time_ms: 15,
        peak_memory_mb: 3.1,
        timed_out: false,
        oom_killed: false,
        failure_kind: null,
        output_truncated: false,
        message: null,
        runner: { member_id: 'm_host', display_name: 'Alice' },
        ran_at: '2026-12-03T12:00:00Z',
        visibility: 'private',
      })
      controlWs.emitJson({
        type: 'analysis-result',
        request_id: 'an-c1',
        analysis_id: 'a-c1',
        room_id: 'test-room-whitebox-001',
        task: 'complexity',
        status: 'ok',
        ai_step: { status: 'ok', error_code: null },
        message: 'O(n)',
        result: { estimated_complexity: 'O(n)', growth_rate: 1.0, suggested_fix: 'print(42)' },
      })
      controlWs.emitJson({ type: 'edit-rejected', reason: 'observer' })
      controlWs.emitJson({ type: 'edit-rejected', reason: 'not_module_writer' })
      controlWs.emitJson({ type: 'edit-rejected', reason: 'no_edit_access' })
      docWs.onerror?.(new Event('error'))
      docWs.close(4406, 'before join')
    })

    // Share private run result via RunOutputPanel
    const shareBtn = container.querySelector<HTMLButtonElement>('[data-testid="share-run-btn"]')
    if (shareBtn) {
      await act(async () => shareBtn.click())
    }

    // Open Insights, trigger slowdown check & verify fix in Pair mode, then Back
    const insightsBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('.rail-btn')).find((b) =>
      b.textContent?.includes('Insights'),
    )!
    await act(async () => insightsBtn.click())
    await vi.waitFor(() => expect(container.querySelector('[data-testid="insights-view"]')).not.toBeNull())

    await act(async () => {
      ;(container.querySelector('[data-testid="insight-verify-fix"]') as HTMLButtonElement).click()
    })
    await act(async () => {
      ;(container.querySelector('[data-testid="insight-tile-slow"]') as HTMLButtonElement).click()
    })
    await act(async () => {
      ;(container.querySelector('[data-testid="insight-action-slowdown"]') as HTMLButtonElement).click()
    })
    await act(async () => {
      ;(container.querySelector('[data-testid="insights-back-button"]') as HTMLButtonElement).click()
    })

    // Close control socket with terminal 4404 -> shows RoomStatusCard -> click Home
    await act(async () => {
      controlWs.close(4404, 'Not found')
    })
    await vi.waitFor(() => expect(container.querySelector('[data-testid="status-stage-not_found"]')).not.toBeNull())
    const homeBtn = container.querySelector<HTMLButtonElement>('button[aria-label="CollabCode Home"]')
    expect(homeBtn).not.toBeNull()
    await act(async () => homeBtn!.click())
    expect(navigate).toHaveBeenCalledWith('/')
  }, 15000)

  it('exercises Open mode module switching, save button, run dropdown/stdin, floating pending decline, and failure Open it jump', async () => {
    const fetchFn = vi.fn().mockImplementation(async (url: string, init?: { method?: string; body?: string }) => {
      if (url.includes('/v1/auth/github/session')) {
        return { ok: true, status: 200, json: async () => ({ authenticated: false, github_username: null, avatar_url: null }) }
      }
      if (url.includes('/modules?pending=true')) {
        return {
          ok: true,
          status: 200,
          json: async () => [
            { module_id: 'mod_pending', name: 'extra.py', owner_member_id: 'm_bob', writers: ['m_bob'], pending: true },
          ],
        }
      }
      if (url.endsWith('/modules') && (!init?.method || init.method === 'GET')) {
        return {
          ok: true,
          status: 200,
          json: async () => [
            { module_id: 'mod_main', name: 'main.py', owner_member_id: 'm_host', writers: ['m_host'], is_entry: true, runnable: true, dirty: true, version: 1 },
            { module_id: 'mod_helper', name: 'helper.py', owner_member_id: 'm_bob', writers: ['m_host', 'm_bob'], is_entry: false, runnable: true, dirty: true, version: 1 },
          ],
        }
      }
      if (url.includes('/save')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ module_id: 'mod_main', name: 'main.py', owner_member_id: 'm_host', writers: ['m_host'], is_entry: true, dirty: false, version: 2 }),
        }
      }
      if (url.includes('/decline')) {
        return { ok: true, status: 200, json: async () => ({ module_id: 'mod_pending', status: 'declined' }) }
      }
      return { ok: true, status: 200, json: async () => ({}) }
    })

    const docMain = new Y.Doc()
    const docHelper = new Y.Doc()
    const moduleDocs = new Map<string, Y.Doc>([
      ['mod_main', docMain],
      ['mod_helper', docHelper],
    ])

    root = createRoot(container)
    await act(async () => {
      root?.render(
        <RoomPage
          docId="mod_main"
          moduleDocs={moduleDocs}
          wsOptions={{
            sessionId: 'sess-open-1',
            syncWsUrl: 'ws://localhost:8081/ws/rooms',
            executionApiUrl: 'http://exec.test',
            WebSocketClass: makeRoomSocketClass('open'),
            fetchFn: fetchFn as unknown as typeof fetch,
            githubFetchFn: fetchFn as unknown as typeof fetch,
          }}
        />,
      )
    })

    await submitJoin(container, 'Alice')
    const controlWs = FakeSocket.all.find((s) => !s.url.includes('/docs'))!

    // Exercise Monaco US-53 author hover tooltips & mouse decorations in Open mode
    docMain.getText('monaco').insert(0, 'def f(): pass\n')
    mockMonaco.activeModel.setValue('def f(): pass\n')
    act(() => {
      mockMonaco.contentChangeHandlers.forEach((cb) => cb())
      mockMonaco.mouseMoveHandlers.forEach((cb) => cb({ target: { position: { lineNumber: 1 } } }))
    })
    const openHover = mockMonaco.hoverProviders[0]?.(mockMonaco.activeModel, { lineNumber: 1 })
    expect(openHover?.contents?.[0]?.value).toContain('**Written by:**')
    act(() => {
      mockMonaco.mouseLeaveHandlers.forEach((cb) => cb())
    })

    // Wait for modules to load and click Save button
    await vi.waitFor(() => expect(container.querySelector('[data-testid="editor-save-button"]')).not.toBeNull())
    await act(async () => {
      ;(container.querySelector('[data-testid="editor-save-button"]') as HTMLButtonElement).click()
    })

    // Open Run dropdown, toggle helper checkbox, update open-run-stdin
    await act(async () => {
      ;(container.querySelector('[data-testid="open-run-menu-toggle"]') as HTMLButtonElement).click()
    })
    await vi.waitFor(() => expect(container.querySelector('[data-testid="open-run-dropdown"]')).not.toBeNull())
    const modCheckbox = container.querySelector<HTMLInputElement>('.open-run-mod-row input[type="checkbox"]')
    if (modCheckbox) {
      await act(async () => modCheckbox.click())
    }
    const stdinEl = container.querySelector<HTMLTextAreaElement>('[data-testid="open-stdin-textarea"]')!
    const taSetter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
    await act(async () => {
      taSetter.call(stdinEl, 'input-line')
      stdinEl.dispatchEvent(new Event('input', { bubbles: true }))
    })

    // Decline floating pending module toast
    const declineFloating = container.querySelector<HTMLButtonElement>('[data-testid="floating-decline-mod_pending"]')
    if (declineFloating) {
      await act(async () => declineFloating.click())
    }

    // Emit failing Open-mode run result pointing to helper.py -> click "Open it" jump
    await act(async () => {
      controlWs.emitJson({
        type: 'run-result',
        request_id: '22222222-2222-4222-8222-222222222222',
        room_id: 'test-room-whitebox-001',
        language: 'python',
        stdout: '',
        stderr: 'Traceback\n',
        exit_code: 1,
        execution_time_ms: 5,
        peak_memory_mb: 2.0,
        timed_out: false,
        oom_killed: false,
        failure_kind: 'runtime_error',
        output_truncated: false,
        message: null,
        runner: { member_id: 'm_host', display_name: 'Alice' },
        ran_at: '2026-12-03T12:00:00Z',
        visibility: 'room',
        failure: { module_id: 'mod_helper', name: 'helper.py', owner: { member_id: 'm_bob', display_name: 'Bob' } },
      })
    })
    const openItBtn = container.querySelector<HTMLButtonElement>('.open-failure-jump')
    expect(openItBtn).not.toBeNull()
    await act(async () => openItBtn!.click())

    // Open GitHub Import modal and close it via Cancel
    await act(async () => {
      ;(container.querySelector('[data-testid="github-import-button"]') as HTMLButtonElement).click()
    })
    await vi.waitFor(() => expect(container.querySelector('[data-testid="github-import-cancel"]')).not.toBeNull())
    await act(async () => {
      ;(container.querySelector('[data-testid="github-import-cancel"]') as HTMLButtonElement).click()
    })

    // Delete module mod_helper via module-updated deleted:true -> runs cleanupModuleEditorState
    await act(async () => {
      controlWs.emitJson({ type: 'module-updated', module_id: 'mod_helper', deleted: true })
    })

    // Open Insights in Open mode -> Verify fix returns Open-mode message
    await act(async () => {
      controlWs.emitJson({
        type: 'analysis-result',
        request_id: 'an-open-1',
        analysis_id: 'ao1',
        room_id: 'test-room-whitebox-001',
        task: 'complexity',
        status: 'ok',
        ai_step: { status: 'ok', error_code: null },
        message: 'O(n)',
        result: { estimated_complexity: 'O(n)', growth_rate: 1.0, suggested_fix: 'fixed()' },
      })
    })
    const insightsBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('.rail-btn')).find((b) =>
      b.textContent?.includes('Insights'),
    )!
    await act(async () => insightsBtn.click())
    await vi.waitFor(() => expect(container.querySelector('[data-testid="insight-verify-fix"]')).not.toBeNull())
    await act(async () => {
      ;(container.querySelector('[data-testid="insight-verify-fix"]') as HTMLButtonElement).click()
    })
    expect(container.textContent).toContain('Apply the fix to a saved module in your Open room')

    // Trigger Open-mode slowdown check & failing-input test case save in Insights
    await act(async () => {
      ;(container.querySelector('[data-testid="insight-tile-slow"]') as HTMLButtonElement).click()
    })
    await act(async () => {
      ;(container.querySelector('[data-testid="insight-action-slowdown"]') as HTMLButtonElement).click()
    })
    await act(async () => {
      controlWs.emitJson({
        type: 'analysis-result',
        request_id: 'an-fail-open',
        analysis_id: 'afo1',
        room_id: 'test-room-whitebox-001',
        task: 'failing_input',
        status: 'ok',
        ai_step: { status: 'skipped', error_code: null },
        message: 'Found',
        result: {
          minimized_input: 'x',
          failure_type: 'crash',
          test_case: { input: 'x', failure_type: 'crash', expected_output: null, language: 'python' },
        },
      })
    })
    await act(async () => {
      ;(container.querySelector('[data-testid="insight-tile-fail"]') as HTMLButtonElement).click()
    })
    const saveTcBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Save as test case'),
    ) as HTMLButtonElement | undefined
    if (saveTcBtn) {
      await act(async () => saveTcBtn.click())
    }

    docMain.destroy()
    docHelper.destroy()
  }, 15000)

  it('exercises join-refused ROOM_FULL retry, join timeout, and onHostGranted bad storage edge cases', async () => {
    const fetchFn = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({}) })
    class CustomRefuseSocket extends FakeSocket {
      override send = vi.fn((raw: unknown) => {
        if (typeof raw !== 'string') return
        const msg = JSON.parse(raw) as { type?: string }
        if (msg.type === 'join') {
          queueMicrotask(() => {
            this.emitJson({ type: 'join-refused', reason: 'ROOM_FULL' })
          })
        }
      })
    }

    root = createRoot(container)
    await act(async () => {
      root?.render(
        <RoomPage
          wsOptions={{
            sessionId: 'sess-refuse-1',
            syncWsUrl: 'ws://localhost:8081/ws/rooms',
            WebSocketClass: CustomRefuseSocket as unknown as typeof WebSocket,
            fetchFn: fetchFn as unknown as typeof fetch,
            githubFetchFn: fetchFn as unknown as typeof fetch,
          }}
        />,
      )
    })

    await vi.waitFor(() => expect(container.querySelector('#display-name')).not.toBeNull())
    const input = container.querySelector<HTMLInputElement>('#display-name')!
    const form = container.querySelector<HTMLFormElement>('form')!
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    await act(async () => {
      setter.call(input, 'Alice')
      input.dispatchEvent(new Event('input', { bubbles: true }))
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })

    await vi.waitFor(() => expect(container.querySelector('[data-testid="status-stage-full"]')).not.toBeNull())
    await act(async () => {
      ;(container.querySelector('[data-testid="status-retry-button"]') as HTMLButtonElement).click()
    })
    await vi.waitFor(() => expect(container.querySelector('#display-name')).not.toBeNull())
  }, 15000)
})
