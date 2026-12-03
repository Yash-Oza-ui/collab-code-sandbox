// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import OpenModuleDrawer from './OpenModuleDrawer'
import type { WorkspaceModule } from './workspaceApi'

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

function setInputValue(input: HTMLInputElement | HTMLSelectElement, value: string) {
  const proto =
    input instanceof HTMLSelectElement ? window.HTMLSelectElement.prototype : window.HTMLInputElement.prototype
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set
  setter?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
  input.dispatchEvent(new Event('change', { bubbles: true }))
}

describe('OpenModuleDrawer', () => {
  let container: HTMLDivElement
  let root: Root | null = null

  const roster = [
    { member_id: 'm1', display_name: 'Alice', role: 'host' },
    { member_id: 'm2', display_name: 'Bob', role: 'participant' },
    { member_id: 'm3', display_name: 'Carol', role: 'observer' },
  ]
  const memberColorMap = { m1: '#2f5fe0', m2: '#c2410c', m3: '#0f7a55' }

  const makeModule = (overrides: Partial<WorkspaceModule> = {}): WorkspaceModule => ({
    module_id: 'mod_helper',
    name: 'helper.py',
    owner_member_id: 'm2',
    writers: ['m2'],
    is_entry: false,
    runnable: true,
    version: 3,
    saved_by: { member_id: 'm2', display_name: 'Bob' },
    ...overrides,
  })

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    if (root) {
      await act(async () => root?.unmount())
      root = null
    }
    container.remove()
  })

  it('shows empty state when no module is selected', async () => {
    await act(async () => {
      root?.render(
        <OpenModuleDrawer
          module={undefined}
          language="python"
          isHost={true}
          isObserver={false}
          myMemberId="m1"
          roster={roster}
          memberColorMap={memberColorMap}
          onGrantWriteAccess={vi.fn()}
          onRevokeWriteAccess={vi.fn()}
          onToggleRunnable={vi.fn()}
          onSetEntry={vi.fn()}
          onRenameModule={vi.fn()}
          onTransferModule={vi.fn()}
          onDeleteModule={vi.fn()}
        />,
      )
    })
    expect(container.textContent).toContain('No module selected.')
  })

  it('supports writer toggles, runnable toggle, rename validation, transfer, and armed delete for owner', async () => {
    const onGrantWriteAccess = vi.fn()
    const onRevokeWriteAccess = vi.fn()
    const onToggleRunnable = vi.fn()
    const onRenameModule = vi.fn().mockResolvedValue(true)
    const onTransferModule = vi.fn().mockResolvedValue(true)
    const onDeleteModule = vi.fn().mockResolvedValue(true)

    await act(async () => {
      root?.render(
        <OpenModuleDrawer
          module={makeModule({ writers: ['m1', 'm2'] })}
          language="python"
          isHost={false}
          isObserver={false}
          myMemberId="m2"
          roster={roster}
          memberColorMap={memberColorMap}
          onGrantWriteAccess={onGrantWriteAccess}
          onRevokeWriteAccess={onRevokeWriteAccess}
          onToggleRunnable={onToggleRunnable}
          onSetEntry={vi.fn()}
          onRenameModule={onRenameModule}
          onTransferModule={onTransferModule}
          onDeleteModule={onDeleteModule}
          error="External error"
        />,
      )
    })

    expect(container.textContent).toContain('Owned by Bob. Version 3, saved by Bob.')
    expect(container.textContent).toContain('External error')

    // Revoke Alice's write access
    const aliceToggle = container.querySelector<HTMLInputElement>('[data-testid="drawer-writer-toggle-m1"]')!
    await act(async () => {
      aliceToggle.click()
    })
    expect(onRevokeWriteAccess).toHaveBeenCalledWith('mod_helper', 'm1')

    // Re-render without Alice in writers and grant write access
    await act(async () => {
      root?.render(
        <OpenModuleDrawer
          module={makeModule({ writers: ['m2'], saved_by: null })}
          language="python"
          isHost={false}
          isObserver={false}
          myMemberId="m2"
          roster={roster}
          memberColorMap={memberColorMap}
          onGrantWriteAccess={onGrantWriteAccess}
          onRevokeWriteAccess={onRevokeWriteAccess}
          onToggleRunnable={onToggleRunnable}
          onSetEntry={vi.fn()}
          onRenameModule={onRenameModule}
          onTransferModule={onTransferModule}
          onDeleteModule={onDeleteModule}
        />,
      )
    })
    expect(container.textContent).toContain('not saved yet')
    await act(async () => {
      container.querySelector<HTMLInputElement>('[data-testid="drawer-writer-toggle-m1"]')!.click()
    })
    expect(onGrantWriteAccess).toHaveBeenCalledWith('mod_helper', 'm1')

    // Toggle runnable
    await act(async () => {
      container.querySelector<HTMLInputElement>('[data-testid="drawer-toggle-runnable"]')!.click()
    })
    expect(onToggleRunnable).toHaveBeenCalledWith('mod_helper', false)

    // Rename validation failure + valid Enter submit
    const renameInput = container.querySelector<HTMLInputElement>('[data-testid="drawer-rename-input"]')!
    await act(async () => {
      setInputValue(renameInput, 'bad.js')
      renameInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    expect(container.textContent).toContain("does not match language 'python'")
    expect(onRenameModule).not.toHaveBeenCalled()

    await act(async () => {
      setInputValue(renameInput, 'util.py')
    })
    const renameBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent === 'Rename')!
    await act(async () => {
      renameBtn.click()
    })
    expect(onRenameModule).toHaveBeenCalledWith('mod_helper', 'util.py')

    // Transfer ownership (empty option ignored, then m1 selected)
    const transferSelect = container.querySelector<HTMLSelectElement>('[data-testid="drawer-transfer-select"]')!
    await act(async () => {
      setInputValue(transferSelect, '')
    })
    expect(onTransferModule).not.toHaveBeenCalled()
    await act(async () => {
      setInputValue(transferSelect, 'm1')
    })
    expect(onTransferModule).toHaveBeenCalledWith('mod_helper', 'm1')

    // Armed delete: first click arms, second click deletes
    const deleteBtn = container.querySelector<HTMLButtonElement>('[data-testid="drawer-delete-btn"]')!
    expect(deleteBtn.textContent).toBe('Delete module')
    await act(async () => {
      deleteBtn.click()
    })
    expect(deleteBtn.textContent).toBe('Press again to delete')
    expect(onDeleteModule).not.toHaveBeenCalled()
    await act(async () => {
      deleteBtn.click()
    })
    expect(onDeleteModule).toHaveBeenCalledWith('mod_helper')
  })

  it('protects default main module and allows host to set entry file', async () => {
    const onSetEntry = vi.fn()
    await act(async () => {
      root?.render(
        <OpenModuleDrawer
          module={makeModule({ module_id: 'mod_main', name: 'main.py', owner_member_id: 'm1', is_entry: false })}
          language="python"
          isHost={true}
          isObserver={false}
          myMemberId="m1"
          roster={roster}
          memberColorMap={memberColorMap}
          onGrantWriteAccess={vi.fn()}
          onRevokeWriteAccess={vi.fn()}
          onToggleRunnable={vi.fn()}
          onSetEntry={onSetEntry}
          onRenameModule={vi.fn()}
          onTransferModule={vi.fn()}
          onDeleteModule={vi.fn()}
        />,
      )
    })

    expect(container.querySelector('[data-testid="drawer-main-protected"]')?.textContent).toContain(
      'Default main module cannot be renamed or deleted.',
    )
    expect(container.querySelector('[data-testid="drawer-rename-input"]')).toBeNull()
    expect(container.querySelector('[data-testid="drawer-delete-btn"]')).toBeNull()

    await act(async () => {
      ;(container.querySelector('[data-testid="drawer-set-entry"]') as HTMLButtonElement).click()
    })
    expect(onSetEntry).toHaveBeenCalledWith('mod_main')
  })
})
