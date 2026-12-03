import { useEffect, useState } from 'react'
import { completeGitHubCallback, GITHUB_OAUTH_RETURN_KEY } from './githubApi'

export interface GitHubCallbackScreenProps {
  search?: string
  fetchFn?: typeof fetch
  baseUrl?: string
  navigate?: (path: string) => void
}

export default function GitHubCallbackScreen({
  search = window.location.search,
  fetchFn,
  baseUrl,
  navigate = (path: string) => window.location.replace(path),
}: GitHubCallbackScreenProps) {
  const [error, setError] = useState<string | null>(null)
  const [returnPath] = useState<string>(() => {
    try {
      const stored = sessionStorage.getItem(GITHUB_OAUTH_RETURN_KEY)
      if (stored && stored.startsWith('/')) {
        return stored
      }
    } catch {
      // Storage may be unavailable
    }
    return '/'
  })

  useEffect(() => {
    let cancelled = false
    const params = new URLSearchParams(search)
    const code = params.get('code')
    const state = params.get('state')
    const oauthError = params.get('error')

    void (async () => {
      const res = await completeGitHubCallback(code, state, oauthError, {
        fetchFn,
        baseUrl,
      })
      if (cancelled) return

      if (!res.ok) {
        setError(res.error)
        return
      }

      try {
        sessionStorage.removeItem(GITHUB_OAUTH_RETURN_KEY)
      } catch {
        // Storage may be unavailable
      }
      navigate(returnPath)
    })()

    return () => {
      cancelled = true
    }
  }, [search, fetchFn, baseUrl, navigate, returnPath])

  return (
    <main className="display-name-screen">
      <section className="display-name-card" aria-labelledby="github-callback-title">
        <h1 id="github-callback-title">GitHub Sign In</h1>
        {error ? (
          <>
            <p className="display-name-error" role="alert" data-testid="github-callback-error">
              {error}
            </p>
            <a href={returnPath} data-testid="github-callback-return-link">
              {returnPath === '/' ? 'Return to home' : 'Return to room'}
            </a>
          </>
        ) : (
          <p data-testid="github-callback-status">Completing GitHub sign in...</p>
        )}
      </section>
    </main>
  )
}
