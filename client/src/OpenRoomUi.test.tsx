// @vitest-environment happy-dom
/* eslint-disable @typescript-eslint/no-explicit-any */
import { act, useEffect } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import RoomPage from './RoomPage'
import { ownerTokenKey } from './createRoom'

const editorMountState = vi.hoisted(() => ({
  delayMs: 0,
  updateOptions: vi.fn(),
}))

vi.mock('@monaco-editor/react', () => ({
  default: function MockEditor({ onMount }: any) {
    useEffect(() => {
      const id = setTimeout(() => {
        onMount?.({
          getModel: () => ({}),
          updateOptions: editorMountState.updateOptions,
          deltaDecorations: vi.fn().mockReturnValue([]),
        })
      }, editorMountState.delayMs)
      return () => clearTimeout(id)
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

const ROOM_ID = 'open-ui-test-room'
const SESSION_ID = '50000000-0000-4000-8000-000000000005'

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
              { member_id: 'm_host', display_name: 'Aarav', role: 'host' },
              { member_id: 'm_isha', display_name: 'Isha', role: 'participant' },
            ],
          }),
        }),
      )
    }, 10)
  }

  close() {
    this.readyState = 3
  }
}

describe('Screen 4 OpenRoomShell & Open mode UI', () => {
  let container: HTMLDivElement
  let root: ReturnType<typeof createRoot> | null = null

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    MockControlSocket.instances = []
    editorMountState.delayMs = 0
    editorMountState.updateOptions.mockClear()
    window.history.replaceState({}, '', `/room/${ROOM_ID}`)
    localStorage.setItem(ownerTokenKey(ROOM_ID), 'host-token-123')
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

  function submitName(name: string) {
    const input = container.querySelector('#display-name') as HTMLInputElement
    const form = container.querySelector('form') as HTMLFormElement
    act(() => {
      input.value = name
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
  }

  it('renders Screen 4 Open layout: sidebar modules, right Module drawer via rail, floating request toast, and SavedSource split Run menu', async () => {
    const runBodies: Array<Record<string, unknown>> = []
    const approveCalls: string[] = []

    const modules = [
      {
        module_id: 'mod_main',
        name: 'main.py',
        owner_member_id: 'm_host',
        writers: [],
        runnable: false,
        is_entry: true,
        version: 3,
        saved_by: { member_id: 'm_host', display_name: 'Aarav' },
        pending: false,
        dirty: false,
      },
      {
        module_id: 'mod_stats',
        name: 'stats.py',
        owner_member_id: 'm_isha',
        writers: [],
        runnable: true,
        is_entry: false,
        version: 5,
        saved_by: { member_id: 'm_isha', display_name: 'Isha' },
        pending: false,
        dirty: true,
      },
    ]

    const pendingModules = [
      {
        module_id: 'mod_charts',
        name: 'charts.py',
        owner_member_id: 'm_isha',
        writers: [],
        runnable: true,
        is_entry: false,
        version: 0,
        pending: true,
        dirty: false,
      },
    ]

    const fetchMock = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.includes('pending=true')) {
        return { ok: true, status: 200, json: async () => pendingModules }
      }
      if (url.endsWith('/modules') && (!init?.method || init.method === 'GET')) {
        return { ok: true, status: 200, json: async () => modules }
      }
      if (url.includes('/modules/mod_charts/approve') && init?.method === 'POST') {
        approveCalls.push(url)
        return {
          ok: true,
          status: 200,
          json: async () => ({ ...pendingModules[0], pending: false }),
        }
      }
      if (url.endsWith('/v1/runs') && init?.method === 'POST') {
        const parsed = JSON.parse(init.body as string) as Record<string, unknown>
        runBodies.push(parsed)
        return {
          ok: true,
          status: 200,
          json: async () => ({
            request_id: parsed.request_id,
            room_id: parsed.room_id,
            language: 'python',
            stdout: 'Class average: 83.7\n',
            stderr: '',
            exit_code: 0,
            execution_time_ms: 41,
            peak_memory_mb: 9.4,
            timed_out: false,
            oom_killed: false,
            failure_kind: null,
            output_truncated: false,
            message: null,
            compile_time_ms: null,
            visibility: 'private',
          }),
        }
      }
      return { ok: true, status: 200, json: async () => ({}) }
    })

    const moduleDocs = new Map<string, Y.Doc>([
      ['mod_main', new Y.Doc()],
      ['mod_stats', new Y.Doc()],
    ])

    root = createRoot(container)
    act(() => {
      root?.render(
        <RoomPage
          moduleDocs={moduleDocs}
          wsOptions={{
            WebSocketClass: MockControlSocket as unknown as typeof WebSocket,
            sessionId: SESSION_ID,
            fetchFn: fetchMock as unknown as typeof fetch,
          }}
        />,
      )
    })

    submitName('Aarav')

    await vi.waitFor(() => {
      expect(container.querySelector('.open-room-shell')).not.toBeNull()
      expect(container.querySelector('[data-testid="floating-pending-mod_charts"]')).not.toBeNull()
    })

    // Top bar displays "Open room, Python" and no legacy RunPanel is mounted
    expect(container.querySelector('.room-top')?.textContent).toContain('Open room, Python')
    expect(container.querySelector('[data-testid="run-panel"]')).toBeNull()

    // Right drawer starts closed; clicking Module rail button opens OpenModuleDrawer
    expect(container.querySelector('[data-testid="open-module-drawer"]')?.closest('.drawer')?.getAttribute('style')).toContain('display: none')
    const moduleRailBtn = container.querySelector('[data-testid="rail-btn-module"]') as HTMLButtonElement
    act(() => {
      moduleRailBtn.click()
    })
    expect(container.querySelector('[data-testid="open-module-drawer"]')?.textContent).toContain('Who can write')
    expect(container.querySelector('[data-testid="drawer-main-protected"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="drawer-rename-input"]')).toBeNull()
    expect(container.querySelector('[data-testid="drawer-delete-btn"]')).toBeNull()

    // Toggle + New module opens the create-module-form
    const addForm = container.querySelector('[data-testid="create-module-form"]')!
    expect(addForm.className).toContain('is-collapsed')
    act(() => {
      ;(container.querySelector('[data-testid="toggle-new-module-button"]') as HTMLButtonElement).click()
    })
    expect(addForm.className).not.toContain('is-collapsed')

    // Click primary Run -> runs saved entry file + ticked non-entry modules
    await act(async () => {
      ;(container.querySelector('[data-testid="open-run-button"]') as HTMLButtonElement).click()
    })
    expect(runBodies).toHaveLength(1)
    expect(runBodies[0].source).toEqual({
      kind: 'saved',
      target: 'entry',
      module_ids: ['mod_main', 'mod_stats'],
    })
    expect(container.querySelector('[data-testid="run-stdout"]')?.textContent).toContain('Class average: 83.7')

    // Select stats.py (runnable), open Run ▾ dropdown, verify "Run only stats.py" triggers target:"module"
    act(() => {
      ;(container.querySelector('[data-testid="select-module-mod_stats"]') as HTMLButtonElement).click()
    })
    act(() => {
      ;(container.querySelector('[data-testid="open-run-menu-toggle"]') as HTMLButtonElement).click()
    })
    expect(container.querySelector('[data-testid="open-run-dropdown"]')?.textContent).toContain('Run main.py with')

    await act(async () => {
      ;(container.querySelector('[data-testid="open-run-only-active"]') as HTMLButtonElement).click()
    })
    expect(runBodies).toHaveLength(2)
    expect(runBodies[1].source).toEqual({
      kind: 'saved',
      target: 'module',
      module_id: 'mod_stats',
    })

    // Host floating request Approve clears the pending toast
    await act(async () => {
      ;(container.querySelector('[data-testid="floating-approve-mod_charts"]') as HTMLButtonElement).click()
    })
    expect(approveCalls).toHaveLength(1)
    expect(container.querySelector('[data-testid="floating-pending-mod_charts"]')).toBeNull()
  })

  it('does not show 4405 document sync error when an Open room initially has zero modules', async () => {
    const emptyFetch = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes('pending=true')) return { ok: true, status: 200, json: async () => [] }
      if (url.endsWith('/modules')) return { ok: true, status: 200, json: async () => [] }
      return { ok: true, status: 200, json: async () => ({}) }
    })

    const origFetch = globalThis.fetch
    globalThis.fetch = emptyFetch as unknown as typeof fetch
    try {
      root = createRoot(container)
      act(() => {
        root?.render(
          <RoomPage
            wsOptions={{
              WebSocketClass: MockControlSocket as unknown as typeof WebSocket,
              sessionId: SESSION_ID,
              fetchFn: emptyFetch as unknown as typeof fetch,
            }}
          />,
        )
      })

      submitName('Aarav')

      await vi.waitFor(() => {
        expect(container.querySelector('.open-room-shell')).not.toBeNull()
        expect(container.querySelector('[data-testid="no-modules"]')).not.toBeNull()
      })

      await act(async () => {
        await new Promise((r) => setTimeout(r, 40))
      })

      expect(container.querySelector('[data-testid="room-doc-error"]')).toBeNull()
    } finally {
      globalThis.fetch = origFetch
    }
  })

  it('auto-creates default main.py on empty Open room join and keeps only non-main modules renamable/deletable', async () => {
    const createdNames: string[] = []
    let mods: Array<Record<string, unknown>> = []
    const autoFetch = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.includes('pending=true')) return { ok: true, status: 200, json: async () => [] }
      if (url.endsWith('/modules') && init?.method === 'POST') {
        const body = JSON.parse(init.body as string) as { name: string }
        createdNames.push(body.name)
        const next = {
          module_id: `mod_${createdNames.length}`,
          name: body.name,
          owner_member_id: 'm_host',
          writers: [],
          runnable: true,
          is_entry: body.name === 'main.py',
          version: 0,
          pending: false,
        }
        mods = [...mods, next]
        return { ok: true, status: 201, json: async () => next }
      }
      if (url.endsWith('/modules')) return { ok: true, status: 200, json: async () => mods }
      return { ok: true, status: 200, json: async () => ({}) }
    })

    const origFetch = globalThis.fetch
    globalThis.fetch = autoFetch as unknown as typeof fetch
    editorMountState.delayMs = 25
    try {
      root = createRoot(container)
      act(() => {
        root?.render(
          <RoomPage
            wsOptions={{
              WebSocketClass: MockControlSocket as unknown as typeof WebSocket,
              sessionId: SESSION_ID,
              fetchFn: autoFetch as unknown as typeof fetch,
            }}
          />,
        )
      })

      submitName('Aarav')

      await vi.waitFor(() => {
        expect(createdNames).toEqual(['main.py'])
        expect(container.querySelector('[data-testid="module-mod_1"]')?.textContent).toContain('main.py')
        expect(editorMountState.updateOptions).toHaveBeenLastCalledWith({ readOnly: false })
      })

      act(() => {
        ;(container.querySelector('[data-testid="rail-btn-module"]') as HTMLButtonElement).click()
      })
      expect(container.querySelector('[data-testid="drawer-main-protected"]')).not.toBeNull()
      expect(container.querySelector('[data-testid="drawer-rename-input"]')).toBeNull()
      expect(container.querySelector('[data-testid="drawer-delete-btn"]')).toBeNull()

      act(() => {
        ;(container.querySelector('[data-testid="toggle-new-module-button"]') as HTMLButtonElement).click()
      })
      const nameInput = container.querySelector('[data-testid="new-module-name-input"]') as HTMLInputElement
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
      await act(async () => {
        setter?.call(nameInput, 'helper.py')
        nameInput.dispatchEvent(new Event('input', { bubbles: true }))
        container.querySelector('[data-testid="create-module-form"]')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      })

      await vi.waitFor(() => {
        expect(container.querySelector('[data-testid="select-module-mod_2"]')).not.toBeNull()
      })
      act(() => {
        ;(container.querySelector('[data-testid="select-module-mod_2"]') as HTMLButtonElement).click()
      })
      expect(container.querySelector('[data-testid="drawer-rename-input"]')).not.toBeNull()
      expect(container.querySelector('[data-testid="drawer-delete-btn"]')).not.toBeNull()
    } finally {
      globalThis.fetch = origFetch
    }
  })
})
