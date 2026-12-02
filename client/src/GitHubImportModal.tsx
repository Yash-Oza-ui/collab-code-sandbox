import { useState, type FormEvent } from 'react'

export interface GitHubImportSubmitPayload {
  url?: string
  owner?: string
  repo?: string
  path?: string
  ref?: string
}

export interface GitHubImportModalProps {
  open: boolean
  hasExistingText: boolean
  targetLabel: string
  busy: boolean
  error: string | null
  onClose: () => void
  onSubmit: (payload: GitHubImportSubmitPayload) => Promise<void> | void
}

type InputMode = 'url' | 'coords'

export default function GitHubImportModal({
  open,
  hasExistingText,
  targetLabel,
  busy,
  error,
  onClose,
  onSubmit,
}: GitHubImportModalProps) {
  const [inputMode, setInputMode] = useState<InputMode>('url')
  const [url, setUrl] = useState('')
  const [owner, setOwner] = useState('')
  const [repo, setRepo] = useState('')
  const [path, setPath] = useState('')
  const [ref, setRef] = useState('')
  const [validationError, setValidationError] = useState<string | null>(null)
  const [confirmingReplace, setConfirmingReplace] = useState(false)

  if (!open) {
    return null
  }

  function buildPayload(): GitHubImportSubmitPayload | null {
    if (inputMode === 'url') {
      if (!url.trim()) {
        setValidationError('Enter a public github.com file URL.')
        return null
      }
      return { url: url.trim() }
    }

    if (!owner.trim() || !repo.trim() || !path.trim()) {
      setValidationError('Owner, repository, and file path are required.')
      return null
    }
    return {
      owner: owner.trim(),
      repo: repo.trim(),
      path: path.trim(),
      ...(ref.trim() ? { ref: ref.trim() } : {}),
    }
  }

  async function handleFormSubmit(event: FormEvent) {
    event.preventDefault()
    setValidationError(null)
    const payload = buildPayload()
    if (!payload) return

    if (hasExistingText && !confirmingReplace) {
      setConfirmingReplace(true)
      return
    }
    await onSubmit(payload)
  }

  const displayedError = validationError || error

  return (
    <div
      className="github-import-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="github-import-title"
      data-testid="github-import-modal"
    >
      <div className="github-import-dialog">
        <div className="github-import-header">
          <h3 id="github-import-title">Import from GitHub</h3>
          <button
            type="button"
            className="github-import-close"
            aria-label="Close import dialog"
            data-testid="github-import-close"
            onClick={onClose}
            disabled={busy}
          >
            &times;
          </button>
        </div>

        <p className="github-import-subtitle">
          Public GitHub repositories only (<code>github.com</code>). Target: <strong>{targetLabel}</strong>.
        </p>

        <div className="github-import-tabs" role="tablist" aria-label="Import input method">
          <button
            type="button"
            role="tab"
            aria-selected={inputMode === 'url'}
            className={`github-import-tab${inputMode === 'url' ? ' active' : ''}`}
            data-testid="github-import-tab-url"
            onClick={() => {
              setInputMode('url')
              setValidationError(null)
              setConfirmingReplace(false)
            }}
            disabled={busy}
          >
            File URL
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={inputMode === 'coords'}
            className={`github-import-tab${inputMode === 'coords' ? ' active' : ''}`}
            data-testid="github-import-tab-coords"
            onClick={() => {
              setInputMode('coords')
              setValidationError(null)
              setConfirmingReplace(false)
            }}
            disabled={busy}
          >
            Owner / Repo / Path
          </button>
        </div>

        <form onSubmit={(e) => void handleFormSubmit(e)} className="github-import-form">
          {inputMode === 'url' ? (
            <div className="github-import-field">
              <label htmlFor="github-import-url">GitHub file URL</label>
              <input
                id="github-import-url"
                data-testid="github-import-url-input"
                type="url"
                placeholder="https://github.com/octocat/Hello-World/blob/main/main.py"
                value={url}
                onChange={(e) => {
                  setUrl(e.target.value)
                  setConfirmingReplace(false)
                }}
                disabled={busy}
              />
            </div>
          ) : (
            <div className="github-import-coords-grid">
              <div className="github-import-field">
                <label htmlFor="github-import-owner">Owner</label>
                <input
                  id="github-import-owner"
                  data-testid="github-import-owner-input"
                  type="text"
                  placeholder="octocat"
                  value={owner}
                  onChange={(e) => {
                    setOwner(e.target.value)
                    setConfirmingReplace(false)
                  }}
                  disabled={busy}
                />
              </div>
              <div className="github-import-field">
                <label htmlFor="github-import-repo">Repository</label>
                <input
                  id="github-import-repo"
                  data-testid="github-import-repo-input"
                  type="text"
                  placeholder="Hello-World"
                  value={repo}
                  onChange={(e) => {
                    setRepo(e.target.value)
                    setConfirmingReplace(false)
                  }}
                  disabled={busy}
                />
              </div>
              <div className="github-import-field">
                <label htmlFor="github-import-path">File path</label>
                <input
                  id="github-import-path"
                  data-testid="github-import-path-input"
                  type="text"
                  placeholder="src/main.py"
                  value={path}
                  onChange={(e) => {
                    setPath(e.target.value)
                    setConfirmingReplace(false)
                  }}
                  disabled={busy}
                />
              </div>
              <div className="github-import-field">
                <label htmlFor="github-import-ref">Branch or ref (optional)</label>
                <input
                  id="github-import-ref"
                  data-testid="github-import-ref-input"
                  type="text"
                  placeholder="main"
                  value={ref}
                  onChange={(e) => {
                    setRef(e.target.value)
                    setConfirmingReplace(false)
                  }}
                  disabled={busy}
                />
              </div>
            </div>
          )}

          {confirmingReplace && (
            <div className="github-import-confirm" role="alert" data-testid="github-import-confirm-box">
              <p>
                Importing will replace the contents of <strong>{targetLabel}</strong>. Do you want to continue?
              </p>
            </div>
          )}

          {displayedError && (
            <p className="github-import-error" role="alert" data-testid="github-import-error">
              {displayedError}
            </p>
          )}

          <div className="github-import-actions">
            {confirmingReplace ? (
              <button
                type="button"
                className="github-import-cancel"
                data-testid="github-import-confirm-back"
                onClick={() => setConfirmingReplace(false)}
                disabled={busy}
              >
                Back
              </button>
            ) : (
              <button
                type="button"
                className="github-import-cancel"
                data-testid="github-import-cancel"
                onClick={onClose}
                disabled={busy}
              >
                Cancel
              </button>
            )}
            <button
              type="submit"
              className="github-import-submit"
              data-testid={confirmingReplace ? 'github-import-confirm-submit' : 'github-import-submit'}
              disabled={busy}
            >
              {busy
                ? 'Importing...'
                : confirmingReplace
                  ? 'Replace code'
                  : 'Import'}
            </button>
          </div>
        </form>
      </div>
    </div>
  )
}
