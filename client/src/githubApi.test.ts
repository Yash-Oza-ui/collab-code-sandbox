// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  completeGitHubCallback,
  fetchGitHubSession,
  importGitHubFile,
  logoutGitHub,
  startGitHubLogin,
} from './githubApi'

function jsonResponse(payload: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
  } as Response
}

describe('githubApi (US-29)', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('fetches unauthenticated and authenticated session with credentials include', async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({ authenticated: false, github_username: null, avatar_url: null }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          authenticated: true,
          github_username: 'octocat',
          avatar_url: 'https://avatars.example/u/1',
        }),
      )

    const unauth = await fetchGitHubSession({
      baseUrl: 'http://localhost:8081',
      fetchFn: fetchFn as unknown as typeof fetch,
    })
    expect(unauth).toEqual({
      ok: true,
      data: { authenticated: false, github_username: null, avatar_url: null },
    })

    const auth = await fetchGitHubSession({
      baseUrl: 'http://localhost:8081',
      fetchFn: fetchFn as unknown as typeof fetch,
    })
    expect(auth).toEqual({
      ok: true,
      data: {
        authenticated: true,
        github_username: 'octocat',
        avatar_url: 'https://avatars.example/u/1',
      },
    })
    expect(fetchFn).toHaveBeenCalledWith('http://localhost:8081/v1/auth/github/session', {
      method: 'GET',
      credentials: 'include',
    })
  })

  it('starts login, completes callback, and logs out', async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({
          authorization_url: 'https://github.com/login/oauth/authorize?state=abc',
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          authenticated: true,
          github_username: 'octocat',
          avatar_url: null,
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          authenticated: false,
          github_username: null,
          avatar_url: null,
        }),
      )

    const loginRes = await startGitHubLogin({
      baseUrl: 'http://localhost:8081',
      fetchFn: fetchFn as unknown as typeof fetch,
    })
    expect(loginRes).toEqual({
      ok: true,
      data: { authorization_url: 'https://github.com/login/oauth/authorize?state=abc' },
    })

    const cbRes = await completeGitHubCallback('code-1', 'state-1', null, {
      baseUrl: 'http://localhost:8081',
      fetchFn: fetchFn as unknown as typeof fetch,
    })
    expect(cbRes).toEqual({
      ok: true,
      data: { authenticated: true, github_username: 'octocat', avatar_url: null },
    })

    const logoutRes = await logoutGitHub({
      baseUrl: 'http://localhost:8081',
      fetchFn: fetchFn as unknown as typeof fetch,
    })
    expect(logoutRes).toEqual({
      ok: true,
      data: { authenticated: false, github_username: null, avatar_url: null },
    })
  })

  it('imports public repo by URL or coordinates and maps contract errors without logging', async () => {
    const consoleSpy = vi.spyOn(console, 'log')
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({
          owner: 'octocat',
          repo: 'Hello-World',
          path: 'main.py',
          ref: 'main',
          byte_size: 14,
          content: 'print("hello")',
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse(
          {
            request_id: null,
            error: {
              code: 'REPOSITORY_NOT_FOUND',
              message: 'Repository or file not found on GitHub. Note: private repositories are not supported.',
              retry_after_seconds: null,
            },
          },
          404,
        ),
      )

    const okRes = await importGitHubFile(
      {
        roomId: 'room-1',
        sessionId: 'sess-1',
        url: 'https://github.com/octocat/Hello-World/blob/main/main.py',
        moduleId: 'mod_1',
      },
      {
        baseUrl: 'http://localhost:8081',
        fetchFn: fetchFn as unknown as typeof fetch,
      },
    )
    expect(okRes.ok).toBe(true)
    if (okRes.ok) {
      expect(okRes.data.content).toBe('print("hello")')
    }

    const errRes = await importGitHubFile(
      {
        roomId: 'room-1',
        sessionId: 'sess-1',
        owner: 'octocat',
        repo: 'private-repo',
        path: 'secret.py',
      },
      {
        baseUrl: 'http://localhost:8081',
        fetchFn: fetchFn as unknown as typeof fetch,
      },
    )
    expect(errRes).toEqual({
      ok: false,
      status: 404,
      code: 'REPOSITORY_NOT_FOUND',
      error: 'Repository or file not found on GitHub. Note: private repositories are not supported.',
    })
    expect(consoleSpy).not.toHaveBeenCalled()
  })
})
