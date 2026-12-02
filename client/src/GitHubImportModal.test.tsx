// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import GitHubImportModal from './GitHubImportModal'

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set
  setter?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new Event('change', { bubbles: true }))
}

describe('GitHubImportModal', () => {
  let container: HTMLDivElement
  let root: Root | null = null

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
  })

  afterEach(async () => {
    if (root) {
      await act(async () => root?.unmount())
      root = null
    }
    container.remove()
  })

  it('submits URL directly when editor is empty', async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined)
    root = createRoot(container)
    await act(async () => {
      root?.render(
        <GitHubImportModal
          open
          hasExistingText={false}
          targetLabel="main.py"
          busy={false}
          error={null}
          onClose={vi.fn()}
          onSubmit={onSubmit}
        />,
      )
    })

    const urlInput = container.querySelector('[data-testid="github-import-url-input"]') as HTMLInputElement
    const submitBtn = container.querySelector('[data-testid="github-import-submit"]') as HTMLButtonElement

    await act(async () => {
      setInputValue(urlInput, 'https://github.com/octocat/Hello-World/blob/main/main.py')
    })
    await act(async () => {
      submitBtn.click()
    })

    expect(onSubmit).toHaveBeenCalledWith({
      url: 'https://github.com/octocat/Hello-World/blob/main/main.py',
    })
  })

  it('requires confirmation before replacing existing text and supports coordinates mode', async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined)
    root = createRoot(container)
    await act(async () => {
      root?.render(
        <GitHubImportModal
          open
          hasExistingText
          targetLabel="solver.py"
          busy={false}
          error={null}
          onClose={vi.fn()}
          onSubmit={onSubmit}
        />,
      )
    })

    const coordsTab = container.querySelector('[data-testid="github-import-tab-coords"]') as HTMLButtonElement
    await act(async () => {
      coordsTab.click()
    })

    const ownerInput = container.querySelector('[data-testid="github-import-owner-input"]') as HTMLInputElement
    const repoInput = container.querySelector('[data-testid="github-import-repo-input"]') as HTMLInputElement
    const pathInput = container.querySelector('[data-testid="github-import-path-input"]') as HTMLInputElement
    const refInput = container.querySelector('[data-testid="github-import-ref-input"]') as HTMLInputElement

    await act(async () => {
      setInputValue(ownerInput, 'octocat')
      setInputValue(repoInput, 'Hello-World')
      setInputValue(pathInput, 'solver.py')
      setInputValue(refInput, 'dev')
    })

    const firstSubmit = container.querySelector('[data-testid="github-import-submit"]') as HTMLButtonElement
    await act(async () => {
      firstSubmit.click()
    })

    // Must ask for confirmation first without calling onSubmit yet
    expect(onSubmit).not.toHaveBeenCalled()
    expect(container.querySelector('[data-testid="github-import-confirm-box"]')?.textContent).toContain(
      'Importing will replace the contents of solver.py',
    )

    const confirmBtn = container.querySelector('[data-testid="github-import-confirm-submit"]') as HTMLButtonElement
    await act(async () => {
      confirmBtn.click()
    })

    expect(onSubmit).toHaveBeenCalledWith({
      owner: 'octocat',
      repo: 'Hello-World',
      path: 'solver.py',
      ref: 'dev',
    })
  })
})
