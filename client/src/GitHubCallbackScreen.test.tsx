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
})
