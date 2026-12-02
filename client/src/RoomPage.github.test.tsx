// @vitest-environment happy-dom
/* eslint-disable @typescript-eslint/no-explicit-any */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { RefObject } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import RoomPage from './RoomPage'

vi.mock('@monaco-editor/react', async () => {
  const React = await import('react')
  return {
    default: function MockEditor({ options, onMount }: any) {
      const mountedRef = React.useRef(false)
      React.useEffect(() => {
        if (mountedRef.current) return
        mountedRef.current = true
        onMount?.({
          getModel: () => ({
            getPositionAt: (offset: number) => ({ lineNumber: 1, column: offset + 1 }),
          }),
          updateOptions: vi.fn(),
          deltaDecorations: vi.fn().mockReturnValue([]),
        })
      }, [onMount])
      return <div data-testid="mock-monaco" data-readonly={String(Boolean(options?.readOnly))} />
    },
  }
})

vi.mock('y-monaco', () => ({
  MonacoBinding: class {
    destroy() {}
  },
}))

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

class MockWs {
  static instances: MockWs[] = []
  static joinRole: 'host' | 'participant' | 'observer' = 'host'
  static joinMode: 'pair' | 'open' = 'pair'
  static joinCanEdit = true
  static initialModules: Array<Record<string, unknown>> = []
  readyState = 0
  binaryType = 'arraybuffer'
  url: string
  onopen: ((e: Event) => void) | null = null
  onmessage: ((e: MessageEvent) => void) | null = null
  onclose: ((e: CloseEvent) => void) | null = null
  onerror: ((e: Event) => void) | null = null

  constructor(url: string) {
    this.url = url
    MockWs.instances.push(this)
    queueMicrotask(() => {
      this.readyState = 1
      this.onopen?.(new Event('open'))
    })
  }

  send(data: unknown) {
    if (typeof data !== 'string') return
    const parsed = JSON.parse(data)
    if (parsed.type === 'join') {
      setTimeout(() => {
        this.emitJson({
          type: 'joined',
          member_id: 'm_me',
          role: MockWs.joinRole,
          mode: MockWs.joinMode,
          preset: MockWs.joinMode === 'pair' ? 'teach_interview' : null,
          language: 'python',
          permissions: {
            can_edit: MockWs.joinCanEdit,
            can_run: MockWs.joinRole !== 'observer',
          },
        })
        this.emitJson({
          type: 'roster',
          members: [
            {
              member_id: 'm_me',
              display_name: parsed.display_name,
              role: MockWs.joinRole,
              permissions: {
                can_edit: MockWs.joinCanEdit,
                can_run: MockWs.joinRole !== 'observer',
              },
            },
          ],
        })
      }, 10)
    }
  }

  emitJson(payload: unknown) {
    this.onmessage?.(new MessageEvent('message', { data: JSON.stringify(payload) }))
  }

  close() {
    this.readyState = 3
    this.onclose?.(new CloseEvent('close', { code: 1000 }))
  }
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set
  setter?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new Event('change', { bubbles: true }))
}

describe('RoomPage US-29: Optional GitHub login and public repo import', () => {
  let container: HTMLDivElement
  let root: Root | null = null

  beforeEach(() => {
    MockWs.instances = []
    MockWs.joinRole = 'host'
    MockWs.joinMode = 'pair'
    MockWs.joinCanEdit = true
    MockWs.initialModules = []
    container = document.createElement('div')
    document.body.appendChild(container)
    window.history.pushState({}, '', '/room/us29-room')
    localStorage.clear()
    sessionStorage.clear()
  })

  afterEach(async () => {
    if (root) {
      await act(async () => root?.unmount())
      root = null
    }
    container.remove()
    localStorage.clear()
    sessionStorage.clear()
    vi.restoreAllMocks()
  })

  async function joinRoom(opts: {
    githubFetchFn: typeof fetch
    fetchFn?: typeof fetch
    docRef?: RefObject<Y.Doc | null>
    moduleDocs?: ReadonlyMap<string, Y.Doc>
    navigateExternal?: (url: string) => void
  }) {
    root = createRoot(container)
    act(() => {
      root?.render(
        <RoomPage
          docRef={opts.docRef}
          moduleDocs={opts.moduleDocs}
          wsOptions={{
            WebSocketClass: MockWs as unknown as typeof WebSocket,
            sessionId: '11111111-1111-4111-8111-111111111111',
            fetchFn: opts.fetchFn ?? opts.githubFetchFn,
            githubFetchFn: opts.githubFetchFn,
            navigateExternal: opts.navigateExternal,
          }}
        />,
      )
    })

    const input = container.querySelector('input') as HTMLInputElement
    const button = container.querySelector('button') as HTMLButtonElement
    act(() => {
      setInputValue(input, 'Alice')
      button.click()
    })

    await vi.waitFor(() => {
      expect(container.querySelector('[data-testid="github-auth-controls"]')).not.toBeNull()
    })
  }

  it('shows Sign in when unauthenticated, handles sign-in & sign-out, and imports into Y.Doc without auto-running', async () => {
    const docRef: RefObject<Y.Doc | null> = { current: null }
    const navigateExternal = vi.fn()
    const runSpy = vi.fn()
    const githubFetch = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes('/v1/auth/github/session')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ authenticated: false, github_username: null, avatar_url: null }),
        }
      }
      if (url.includes('/v1/auth/github/login')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ authorization_url: 'https://github.com/login/oauth/authorize?state=xyz' }),
        }
      }
      if (url.includes('/import')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            owner: 'octocat',
            repo: 'Hello-World',
            path: 'main.py',
            ref: 'main',
            byte_size: 16,
            content: 'print("imported")',
          }),
        }
      }
      if (url.includes('/v1/runs')) {
        runSpy()
      }
      return { ok: true, status: 200, json: async () => ({}) }
    })

    await joinRoom({
      docRef,
      githubFetchFn: githubFetch as unknown as typeof fetch,
      navigateExternal,
    })

    // Unauthenticated user sees Sign in with GitHub AND can still import (FR14)
    const loginBtn = container.querySelector('[data-testid="github-login-button"]') as HTMLButtonElement
    expect(loginBtn).not.toBeNull()
    await act(async () => {
      loginBtn.click()
    })
    expect(navigateExternal).toHaveBeenCalledWith('https://github.com/login/oauth/authorize?state=xyz')

    // Open Import modal when editor is empty -> imports directly into Y.Doc
    const importBtn = container.querySelector('[data-testid="github-import-button"]') as HTMLButtonElement
    await act(async () => {
      importBtn.click()
    })

    const urlInput = container.querySelector('[data-testid="github-import-url-input"]') as HTMLInputElement
    await act(async () => {
      setInputValue(urlInput, 'https://github.com/octocat/Hello-World/blob/main/main.py')
    })

    const submitBtn = container.querySelector('[data-testid="github-import-submit"]') as HTMLButtonElement
    await act(async () => {
      submitBtn.click()
    })

    await vi.waitFor(() => {
      expect(docRef.current?.getText('monaco').toString()).toBe('print("imported")')
    })
    // Imported code never runs automatically
    expect(runSpy).not.toHaveBeenCalled()
  })

  it('displays signed-in username and clears it on Sign out', async () => {
    const githubFetch = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes('/v1/auth/github/session')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ authenticated: true, github_username: 'octocat', avatar_url: null }),
        }
      }
      if (url.includes('/v1/auth/github/logout')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ authenticated: false, github_username: null, avatar_url: null }),
        }
      }
      return { ok: true, status: 200, json: async () => ({}) }
    })

    await joinRoom({ githubFetchFn: githubFetch as unknown as typeof fetch })

    await vi.waitFor(() => {
      expect(container.querySelector('[data-testid="github-user-badge"]')?.textContent).toContain('@octocat')
    })

    const logoutBtn = container.querySelector('[data-testid="github-logout-button"]') as HTMLButtonElement
    await act(async () => {
      logoutBtn.click()
    })

    await vi.waitFor(() => {
      expect(container.querySelector('[data-testid="github-login-button"]')).not.toBeNull()
    })
  })

  it('hides Import button for Observers and non-writers, and preserves editor text on import error', async () => {
    // 1. Observer never sees Import button
    MockWs.joinRole = 'observer'
    MockWs.joinCanEdit = false
    const observerFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ authenticated: false, github_username: null, avatar_url: null }),
    })

    await joinRoom({ githubFetchFn: observerFetch as unknown as typeof fetch })
    expect(container.querySelector('[data-testid="github-import-button"]')).toBeNull()

    await act(async () => {
      root?.unmount()
    })
    root = null

    // 2. Host with existing text gets confirmation and leaves editor unchanged on error
    MockWs.joinRole = 'host'
    MockWs.joinCanEdit = true
    const docRef: RefObject<Y.Doc | null> = { current: null }
    const errFetch = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes('/v1/auth/github/session')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ authenticated: false, github_username: null, avatar_url: null }),
        }
      }
      if (url.includes('/import')) {
        return {
          ok: false,
          status: 404,
          json: async () => ({
            request_id: null,
            error: {
              code: 'REPOSITORY_NOT_FOUND',
              message: 'Repository or file not found on GitHub. Note: private repositories are not supported.',
              retry_after_seconds: null,
            },
          }),
        }
      }
      return { ok: true, status: 200, json: async () => ({}) }
    })

    await joinRoom({ docRef, githubFetchFn: errFetch as unknown as typeof fetch })
    act(() => {
      docRef.current?.getText('monaco').insert(0, 'existing_code = 1')
    })

    const importBtn = container.querySelector('[data-testid="github-import-button"]') as HTMLButtonElement
    await act(async () => {
      importBtn.click()
    })

    const urlInput = container.querySelector('[data-testid="github-import-url-input"]') as HTMLInputElement
    await act(async () => {
      setInputValue(urlInput, 'https://github.com/octocat/private-repo/blob/main/a.py')
    })
    await act(async () => {
      ;(container.querySelector('[data-testid="github-import-submit"]') as HTMLButtonElement).click()
    })

    expect(container.querySelector('[data-testid="github-import-confirm-box"]')).not.toBeNull()
    await act(async () => {
      ;(container.querySelector('[data-testid="github-import-confirm-submit"]') as HTMLButtonElement).click()
    })

    await vi.waitFor(() => {
      expect(container.querySelector('[data-testid="github-import-error"]')?.textContent).toContain(
        'Repository or file not found on GitHub',
      )
    })
    expect(docRef.current?.getText('monaco').toString()).toBe('existing_code = 1')
  })

  it('imports into active module in Open mode for module writers', async () => {
    MockWs.joinRole = 'participant'
    MockWs.joinMode = 'open'
    MockWs.joinCanEdit = true
    MockWs.initialModules = [
      {
        module_id: 'mod_open_1',
        name: 'solution.py',
        owner_member_id: 'm_host',
        writers: ['m_me'],
        pending: false,
        is_entry: true,
        runnable: true,
      },
    ]
    const moduleDocs = new Map<string, Y.Doc>([['mod_open_1', new Y.Doc()]])

    const captured: { body: Record<string, unknown> | null } = { body: null }
    const openFetch = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.includes('/modules')) {
        return { ok: true, status: 200, json: async () => MockWs.initialModules }
      }
      if (url.includes('/v1/auth/github/session')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ authenticated: false, github_username: null, avatar_url: null }),
        }
      }
      if (url.includes('/import')) {
        captured.body = JSON.parse(String(init?.body)) as Record<string, unknown>
        return {
          ok: true,
          status: 200,
          json: async () => ({
            owner: 'octocat',
            repo: 'Hello-World',
            path: 'solution.py',
            ref: 'main',
            byte_size: 10,
            content: 'x = 123\n',
          }),
        }
      }
      return { ok: true, status: 200, json: async () => ({}) }
    })

    await joinRoom({ moduleDocs, githubFetchFn: openFetch as unknown as typeof fetch })

    await vi.waitFor(() => {
      expect(container.querySelector('[data-testid="github-import-button"]')).not.toBeNull()
    })
    await act(async () => {
      ;(container.querySelector('[data-testid="github-import-button"]') as HTMLButtonElement).click()
    })
    const urlInput = container.querySelector('[data-testid="github-import-url-input"]') as HTMLInputElement
    await act(async () => {
      setInputValue(urlInput, 'https://github.com/octocat/Hello-World/blob/main/solution.py')
    })
    await act(async () => {
      ;(container.querySelector('[data-testid="github-import-submit"]') as HTMLButtonElement).click()
    })

    await vi.waitFor(() => {
      expect(moduleDocs.get('mod_open_1')?.getText('monaco').toString()).toBe('x = 123\n')
    })
    expect(captured.body?.module_id).toBe('mod_open_1')
  })
})
