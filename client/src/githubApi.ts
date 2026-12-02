import { config } from './config'

export interface GitHubSessionState {
  authenticated: boolean
  github_username: string | null
  avatar_url: string | null
}

export interface GitHubImportRequest {
  roomId: string
  sessionId: string
  url?: string
  owner?: string
  repo?: string
  path?: string
  ref?: string
  moduleId?: string
}

export interface GitHubImportResponse {
  owner: string
  repo: string
  path: string
  ref: string | null
  byte_size: number
  content: string
}

export interface GitHubApiCallOptions {
  baseUrl?: string
  syncWsUrl?: string
  fetchFn?: typeof fetch
}

export type GitHubApiResult<T> =
  | { ok: true; data: T }
  | { ok: false; status: number; code?: string; error: string }

export const GITHUB_OAUTH_RETURN_KEY = 'collab_github_oauth_return'

export function resolveGitHubBaseUrl(options?: GitHubApiCallOptions): string {
  if (options?.baseUrl) {
    return options.baseUrl.replace(/\/$/, '')
  }
  if (options?.syncWsUrl) {
    return options.syncWsUrl
      .replace(/^ws/, 'http')
      .replace(/\/ws\/rooms.*$/, '')
      .replace(/\/$/, '')
  }
  return config.platformApiUrl.replace(/\/$/, '')
}

async function parseErrorResponse(res: Response): Promise<{ code?: string; message: string }> {
  try {
    const data = (await res.json()) as {
      error?: { code?: string; message?: string }
      message?: string
    }
    const code = data?.error?.code
    const message = data?.error?.message || data?.message || `Request failed (${res.status}).`
    return { code, message }
  } catch {
    return { message: `Request failed (${res.status}).` }
  }
}

export async function fetchGitHubSession(
  options?: GitHubApiCallOptions,
): Promise<GitHubApiResult<GitHubSessionState>> {
  const fetchFn = options?.fetchFn ?? fetch
  const base = resolveGitHubBaseUrl(options)
  try {
    const res = await fetchFn(`${base}/v1/auth/github/session`, {
      method: 'GET',
      credentials: 'include',
    })
    if (!res.ok) {
      const err = await parseErrorResponse(res)
      return { ok: false, status: res.status, code: err.code, error: err.message }
    }
    const raw = (await res.json()) as Partial<GitHubSessionState> | null
    const authenticated = raw?.authenticated === true && typeof raw.github_username === 'string'
    return {
      ok: true,
      data: {
        authenticated,
        github_username: authenticated ? raw.github_username ?? null : null,
        avatar_url: authenticated && typeof raw?.avatar_url === 'string' ? raw.avatar_url : null,
      },
    }
  } catch {
    return { ok: false, status: 0, error: 'Unable to check GitHub session.' }
  }
}

export async function startGitHubLogin(
  options?: GitHubApiCallOptions,
): Promise<GitHubApiResult<{ authorization_url: string }>> {
  const fetchFn = options?.fetchFn ?? fetch
  const base = resolveGitHubBaseUrl(options)
  try {
    const res = await fetchFn(`${base}/v1/auth/github/login`, {
      method: 'GET',
      credentials: 'include',
    })
    if (!res.ok) {
      const err = await parseErrorResponse(res)
      return { ok: false, status: res.status, code: err.code, error: err.message }
    }
    const data = (await res.json()) as { authorization_url?: string }
    if (!data?.authorization_url) {
      return { ok: false, status: 500, error: 'Missing GitHub authorization URL.' }
    }
    return { ok: true, data: { authorization_url: data.authorization_url } }
  } catch {
    return { ok: false, status: 0, error: 'Unable to reach GitHub login endpoint.' }
  }
}

export async function completeGitHubCallback(
  code: string | null,
  state: string | null,
  oauthError?: string | null,
  options?: GitHubApiCallOptions,
): Promise<GitHubApiResult<GitHubSessionState>> {
  const fetchFn = options?.fetchFn ?? fetch
  const base = resolveGitHubBaseUrl(options)
  const params = new URLSearchParams()
  if (code) params.set('code', code)
  if (state) params.set('state', state)
  if (oauthError) params.set('error', oauthError)

  try {
    const res = await fetchFn(`${base}/v1/auth/github/callback?${params.toString()}`, {
      method: 'GET',
      credentials: 'include',
    })
    if (!res.ok) {
      const err = await parseErrorResponse(res)
      return { ok: false, status: res.status, code: err.code, error: err.message }
    }
    const data = (await res.json()) as GitHubSessionState
    return { ok: true, data }
  } catch {
    return { ok: false, status: 0, error: 'Unable to complete GitHub sign in.' }
  }
}

export async function logoutGitHub(
  options?: GitHubApiCallOptions,
): Promise<GitHubApiResult<GitHubSessionState>> {
  const fetchFn = options?.fetchFn ?? fetch
  const base = resolveGitHubBaseUrl(options)
  try {
    const res = await fetchFn(`${base}/v1/auth/github/logout`, {
      method: 'POST',
      credentials: 'include',
    })
    if (!res.ok) {
      const err = await parseErrorResponse(res)
      return { ok: false, status: res.status, code: err.code, error: err.message }
    }
    const data = (await res.json()) as GitHubSessionState
    return { ok: true, data }
  } catch {
    return { ok: false, status: 0, error: 'Unable to sign out of GitHub.' }
  }
}

export async function importGitHubFile(
  req: GitHubImportRequest,
  options?: GitHubApiCallOptions,
): Promise<GitHubApiResult<GitHubImportResponse>> {
  const fetchFn = options?.fetchFn ?? fetch
  const base = resolveGitHubBaseUrl(options)

  const payload: Record<string, string> = {}
  if (req.url && req.url.trim().length > 0) {
    payload.url = req.url.trim()
  } else {
    if (req.owner?.trim()) payload.owner = req.owner.trim()
    if (req.repo?.trim()) payload.repo = req.repo.trim()
    if (req.path?.trim()) payload.path = req.path.trim()
    if (req.ref?.trim()) payload.ref = req.ref.trim()
  }
  if (req.moduleId?.trim()) {
    payload.module_id = req.moduleId.trim()
  }

  try {
    const res = await fetchFn(`${base}/v1/rooms/${encodeURIComponent(req.roomId)}/import`, {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        'X-Session-Id': req.sessionId,
      },
      body: JSON.stringify(payload),
    })
    if (!res.ok) {
      const err = await parseErrorResponse(res)
      return { ok: false, status: res.status, code: err.code, error: err.message }
    }
    const data = (await res.json()) as GitHubImportResponse
    return { ok: true, data }
  } catch {
    return { ok: false, status: 0, error: 'Network error while importing from GitHub.' }
  }
}
