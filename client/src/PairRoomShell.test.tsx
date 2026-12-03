// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import PairRoomShell from './PairRoomShell'

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

describe('PairRoomShell', () => {
  let container: HTMLDivElement
  let root: Root | null = null

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    document.documentElement.setAttribute('data-theme', 'dark')
    localStorage.clear()
  })

  afterEach(async () => {
    if (root) {
      await act(async () => root?.unmount())
      root = null
    }
    container.remove()
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('toggles themes, drawers, invite toast/error, export, logo, and mobile tabs', async () => {
    vi.useFakeTimers()
    const onOpenInsights = vi.fn()
    const onInvite = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('copy failed'))
    const onExportZip = vi.fn()
    const onLogoClick = vi.fn()
    const onOpenLog = vi.fn()

    await act(async () => {
      root?.render(
        <PairRoomShell
          roomTitle="room-1"
          subtitle="Open room, Python"
          participants={[
            { id: 'p1', name: 'Alice', color: '#2f5fe0' },
            { id: 'p2', name: '', color: '#c2410c' },
          ]}
          onOpenInsights={onOpenInsights}
          onInvite={onInvite}
          onExportZip={onExportZip}
          onLogoClick={onLogoClick}
          onOpenLog={onOpenLog}
          defaultDrawer={null}
          modulesPane={<div>Modules</div>}
          modulePane={<div>Module inspector</div>}
          peoplePane={<div>People list</div>}
          historyPane={<div>History list</div>}
          logPane={<div>Activity entries</div>}
          settingsPane={<div>Settings panel</div>}
          codePane={<div>Code editor</div>}
          outputPane={<div>Output console</div>}
        />,
      )
    })

    // Open layout applies open-room-shell class
    expect(container.querySelector('.open-room-shell')).not.toBeNull()

    // Theme toggle switches dark -> light -> dark
    const themeBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Toggle theme"]')!
    await act(async () => themeBtn.click())
    expect(document.documentElement.getAttribute('data-theme')).toBe('light')
    expect(localStorage.getItem('cc_theme')).toBe('light')
    await act(async () => themeBtn.click())
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark')

    // Rail drawer toggles (Module, People, History, Activity/Log calling onOpenLog, Settings) + Insights + Logo
    const railButtons = Array.from(container.querySelectorAll<HTMLButtonElement>('.rail .rail-btn'))
    const clickRail = async (label: string) => {
      const btn = railButtons.find((b) => b.textContent?.includes(label))!
      await act(async () => btn.click())
    }
    await clickRail('Module')
    expect(container.querySelector('.drawer-head strong')?.textContent).toBe('Module')
    await clickRail('People')
    expect(container.querySelector('.drawer-head strong')?.textContent).toBe('People')
    await clickRail('History')
    expect(container.querySelector('.drawer-head strong')?.textContent).toBe('Run history')
    await clickRail('Activity')
    expect(onOpenLog).toHaveBeenCalledTimes(1)
    expect(container.querySelector('.drawer-head strong')?.textContent).toBe('Activity')
    await clickRail('Settings')
    expect(container.querySelector('.drawer-head strong')?.textContent).toBe('Room settings')
    // Toggling active drawer closes it
    await clickRail('Settings')
    expect((container.querySelector('aside.drawer') as HTMLElement).style.display).toBe('none')

    await clickRail('Insights')
    expect(onOpenInsights).toHaveBeenCalled()

    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[title="CollabCode Home"]')!.click()
    })
    expect(onLogoClick).toHaveBeenCalledTimes(1)

    // Avatar stack opens People drawer
    await act(async () => {
      container.querySelector<HTMLButtonElement>('.av-stack')!.click()
    })
    expect(container.querySelector('.drawer-head strong')?.textContent).toBe('People')

    // Invite success shows toast and clears after 2400ms; invite rejection stays safe
    const inviteBtn = Array.from(container.querySelectorAll<HTMLButtonElement>('button')).find(
      (b) => b.textContent === 'Invite',
    )!
    await act(async () => {
      await inviteBtn.click()
    })
    expect(container.textContent).toContain('Room link copied')
    await act(async () => {
      vi.advanceTimersByTime(2400)
    })
    expect(container.textContent).not.toContain('Room link copied')
    await act(async () => {
      await inviteBtn.click()
    })
    expect(container.textContent).not.toContain('Room link copied')

    // Export button
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="room-export-button"]')!.click()
    })
    expect(onExportZip).toHaveBeenCalledTimes(1)

    // Mobile phone tabs & close panel button resets mobile tab to Code
    const phoneBtns = Array.from(container.querySelectorAll<HTMLButtonElement>('.cc-phone-tabs button'))
    for (const label of ['Output', 'Module', 'People', 'Code']) {
      const btn = phoneBtns.find((b) => b.textContent?.includes(label))!
      await act(async () => btn.click())
    }
    const peoplePhoneBtn = phoneBtns.find((b) => b.textContent === 'People')!
    await act(async () => peoplePhoneBtn.click())
    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Close panel"]')!.click()
    })
    expect(phoneBtns.find((b) => b.textContent === 'Code')?.getAttribute('aria-pressed')).toBe('true')
  })
})
