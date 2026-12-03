// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import GitHubCallbackScreen from './GitHubCallbackScreen'
import { GITHUB_OAUTH_RETURN_KEY } from './githubApi'

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

describe('GitHubCallbackScreen', () => {
  let container: HTMLDivElement
  let root: Root | null = null

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    sessionStorage.clear()
  })

  afterEach(async () => {
    if (root) {
      await act(async () => root?.unmount())
      root = null
    }
    container.remove()
    sessionStorage.clear()
  })

  it('completes OAuth callback and redirects back to stored room path', async () => {
    sessionStorage.setItem(GITHUB_OAUTH_RETURN_KEY, '/room/abc123')
    const navigate = vi.fn()
    const fetchFn = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ authenticated: true, github_username: 'octocat', avatar_url: null }),
    })

    root = createRoot(container)
    await act(async () => {
      root?.render(
        <GitHubCallbackScreen
          search="?code=good-code&state=good-state"
          baseUrl="http://localhost:8081"
          fetchFn={fetchFn as unknown as typeof fetch}
          navigate={navigate}
        />,
      )
    })

    await vi.waitFor(() => {
      expect(navigate).toHaveBeenCalledWith('/room/abc123')
    })
  })

  it('shows error and return link when state validation fails', async () => {
    sessionStorage.setItem(GITHUB_OAUTH_RETURN_KEY, '/room/abc123')
    const navigate = vi.fn()
    const fetchFn = vi.fn().mockResolvedValue({
      ok: false,
      status: 400,
      json: async () => ({
        request_id: null,
        error: { code: 'INVALID_STATE', message: 'Invalid or expired OAuth state.', retry_after_seconds: null },
      }),
    })

    root = createRoot(container)
    await act(async () => {
      root?.render(
        <GitHubCallbackScreen
          search="?code=good-code&state=bad-state"
          baseUrl="http://localhost:8081"
          fetchFn={fetchFn as unknown as typeof fetch}
          navigate={navigate}
        />,
      )
    })

    await vi.waitFor(() => {
      expect(container.querySelector('[data-testid="github-callback-error"]')?.textContent).toContain(
        'Invalid or expired OAuth state.',
      )
    })
    expect(navigate).not.toHaveBeenCalled()
    expect(
      container.querySelector('[data-testid="github-callback-return-link"]')?.getAttribute('href'),
    ).toBe('/room/abc123')
  })

  it('defaults return path to / when stored path is invalid or sessionStorage throws, and handles unmount cancellation', async () => {
    const getSpy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('blocked')
    })
    const removeSpy = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new Error('blocked')
    })

    let resolveCallback: ((res: unknown) => void) | undefined
    const pendingFetch = vi.fn(
      () =>
        new Promise((resolve) => {
          resolveCallback = resolve
        }),
    )

    root = createRoot(container)
    await act(async () => {
      root?.render(
        <GitHubCallbackScreen
          search="?error=access_denied"
          baseUrl="http://localhost:8081"
          fetchFn={pendingFetch as unknown as typeof fetch}
        />,
      )
    })

    // Also verify non-slash stored path falls back to '/' and shows 'Return to home' on error
    getSpy.mockReturnValue('https://evil.example')
    const failFetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 400,
      json: async () => ({ error: { message: 'Denied' } }),
    })

    const c2 = document.createElement('div')
    document.body.appendChild(c2)
    const r2 = createRoot(c2)
    await act(async () => {
      r2.render(
        <GitHubCallbackScreen
          search="?error=access_denied"
          baseUrl="http://localhost:8081"
          fetchFn={failFetch as unknown as typeof fetch}
        />,
      )
    })
    await vi.waitFor(() => {
      const link = c2.querySelector('[data-testid="github-callback-return-link"]')
      expect(link?.getAttribute('href')).toBe('/')
      expect(link?.textContent).toBe('Return to home')
    })

    // Trigger unmount cancellation before pendingFetch resolves
    await act(async () => {
      root?.unmount()
      root = null
    })
    resolveCallback?.({ ok: true, status: 200, json: async () => ({ authenticated: true, github_username: 'octo', avatar_url: null }) })

    // Verify navigate default prop path via window.location.replace spy
    getSpy.mockRestore()
    sessionStorage.setItem(GITHUB_OAUTH_RETURN_KEY, '/room/xyz')
    const replaceMock = vi.fn()
    vi.stubGlobal('location', { ...window.location, search: '?code=c&state=s', replace: replaceMock })
    const okFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ authenticated: true, github_username: 'octocat', avatar_url: null }),
    })
    const c3 = document.createElement('div')
    document.body.appendChild(c3)
    const r3 = createRoot(c3)
    await act(async () => {
      r3.render(<GitHubCallbackScreen baseUrl="http://localhost:8081" fetchFn={okFetch as unknown as typeof fetch} />)
    })
    await vi.waitFor(() => {
      expect(replaceMock).toHaveBeenCalledWith('/room/xyz')
    })

    await act(async () => {
      r2.unmount()
      r3.unmount()
    })
    c2.remove()
    c3.remove()
    removeSpy.mockRestore()
    vi.unstubAllGlobals()
  })
})
