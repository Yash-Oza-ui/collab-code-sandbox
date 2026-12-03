// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import CreateRoomScreen from './CreateRoomScreen'
import { createRoom, type CreatedRoom, type CreateRoomChoice } from './createRoom'

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

const ORIGIN = 'http://localhost:3000'
const ROOM_ID = 'k3Yc1t9Qx7mBvA2nR0sLpQ'
const LINK = `${ORIGIN}/room/${ROOM_ID}`

describe('CreateRoomScreen', () => {
  let container: HTMLDivElement | null = null
  let root: ReturnType<typeof createRoot> | null = null

  afterEach(async () => {
    if (root) {
      await act(async () => root?.unmount())
      root = null
    }
    container?.remove()
    container = null
    Reflect.deleteProperty(window.navigator, 'clipboard')
    vi.unstubAllGlobals()
  })

  const defaultGithubFetch = vi.fn().mockResolvedValue({
    ok: true,
    status: 200,
    json: async () => ({ authenticated: false, github_username: null, avatar_url: null }),
  }) as unknown as typeof fetch

  async function renderScreen(
    createRoomFn: (choice: CreateRoomChoice) => Promise<CreatedRoom>,
    extra?: { githubFetchFn?: typeof fetch; navigateExternal?: (url: string) => void },
  ) {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    await act(async () => {
      root?.render(
        <CreateRoomScreen
          createRoomFn={createRoomFn}
          origin={ORIGIN}
          githubFetchFn={extra?.githubFetchFn ?? defaultGithubFetch}
          navigateExternal={extra?.navigateExternal}
        />,
      )
    })
  }

  function button(label: string): HTMLButtonElement {
    const found = Array.from(container?.querySelectorAll('button') ?? []).find(
      (candidate) => candidate.textContent === label,
    )
    if (!found) throw new Error(`No button labelled "${label}"`)
    return found
  }

  async function createOk(ownerTokenStored = true) {
    const createRoomFn = vi
      .fn()
      .mockResolvedValue({ roomId: ROOM_ID, ownerTokenStored })
    await renderScreen(createRoomFn)
    await act(async () => {
      button('Create room').click()
    })
    return createRoomFn
  }

  it('shows the create button and no link at first', async () => {
    await renderScreen(vi.fn())
    expect(button('Create room').disabled).toBe(false)
    expect(container?.querySelector('#create-room-link')).toBeNull()
  })

  it('creates a room and shows the share link and an open link', async () => {
    const createRoomFn = await createOk()
    expect(createRoomFn).toHaveBeenCalledTimes(1)
    expect(createRoomFn).toHaveBeenCalledWith({ mode: 'pair', preset: 'debug_together' })
    const input = container?.querySelector('input') as HTMLInputElement
    expect(input.value).toBe(LINK)
    const open = container?.querySelector('a') as HTMLAnchorElement
    expect(open.getAttribute('href')).toBe(LINK)
  })

  it('disables the button while the room is being created', async () => {
    let resolveCreate!: (room: CreatedRoom) => void
    const pending = new Promise<CreatedRoom>((resolve) => {
      resolveCreate = resolve
    })
    await renderScreen(vi.fn().mockReturnValue(pending))
    await act(async () => {
      button('Create room').click()
    })
    expect(button('Creating room...').disabled).toBe(true)
    await act(async () => {
      resolveCreate({ roomId: ROOM_ID, ownerTokenStored: true })
      await pending
    })
    expect(container?.querySelector('input')).not.toBeNull()
  })

  it('shows the error and lets the user try again when creation fails', async () => {
    await renderScreen(
      vi.fn().mockRejectedValue(new Error('Unable to reach the room server.')),
    )
    await act(async () => {
      button('Create room').click()
    })
    expect(container?.querySelector('[role="alert"]')?.textContent).toBe(
      'Unable to reach the room server.',
    )
    expect(button('Create room').disabled).toBe(false)
    expect(container?.querySelector('input')).toBeNull()
  })

  it('displays the server validation message from POST /v1/rooms', async () => {
    const message = "Field 'language' is not supported."
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(
      JSON.stringify({ error: { code: 'UNSUPPORTED_LANGUAGE', message } }),
      { status: 422, headers: { 'Content-Type': 'application/json' } },
    )))
    await renderScreen(createRoom)
    await act(async () => {
      button('Create room').click()
    })
    expect(container?.querySelector('[role="alert"]')?.textContent).toBe(message)
    expect(container?.querySelector('#create-room-link')).toBeNull()
    expect(button('Create room').disabled).toBe(false)
  })

  it('warns when the owner token could not be stored', async () => {
    await createOk(false)
    expect(container?.textContent).toContain('could not save the owner token')
  })

  it('copies the link to the clipboard', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(window.navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    })
    await createOk()
    await act(async () => {
      button('Copy link').click()
    })
    expect(writeText).toHaveBeenCalledWith(LINK)
    expect(container?.textContent).toContain('Link copied.')
  })

  it('tells the user to copy manually when the clipboard is blocked', async () => {
    Object.defineProperty(window.navigator, 'clipboard', {
      value: { writeText: vi.fn().mockRejectedValue(new Error('denied')) },
      configurable: true,
    })
    await createOk()
    await act(async () => {
      button('Copy link').click()
    })
    expect(container?.textContent).toContain('copy it manually')
  })
  
  it('shows Sign in with GitHub when unauthenticated and starts OAuth flow', async () => {
    const navigateExternal = vi.fn()
    const githubFetch = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes('/v1/auth/github/session')) {
        return { ok: true, status: 200, json: async () => ({ authenticated: false, github_username: null, avatar_url: null }) }
      }
      if (url.includes('/v1/auth/github/login')) {
        return { ok: true, status: 200, json: async () => ({ authorization_url: 'https://github.com/login/oauth/authorize?state=xyz' }) }
      }
      return { ok: true, status: 200, json: async () => ({}) }
    })

    await renderScreen(vi.fn(), {
      githubFetchFn: githubFetch as unknown as typeof fetch,
      navigateExternal,
    })

    const loginBtn = container?.querySelector('[data-testid="github-login-button"]') as HTMLButtonElement
    expect(loginBtn).not.toBeNull()
    await act(async () => {
      loginBtn.click()
    })
    expect(navigateExternal).toHaveBeenCalledWith('https://github.com/login/oauth/authorize?state=xyz')
  })

  it('displays signed-in GitHub username and clears it on Sign out', async () => {
    const githubFetch = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes('/v1/auth/github/session')) {
        return { ok: true, status: 200, json: async () => ({ authenticated: true, github_username: 'octocat', avatar_url: null }) }
      }
      if (url.includes('/v1/auth/github/logout')) {
        return { ok: true, status: 200, json: async () => ({ authenticated: false, github_username: null, avatar_url: null }) }
      }
      return { ok: true, status: 200, json: async () => ({}) }
    })

    await renderScreen(vi.fn(), {
      githubFetchFn: githubFetch as unknown as typeof fetch,
    })

    await vi.waitFor(() => {
      expect(container?.querySelector('[data-testid="github-user-badge"]')?.textContent).toContain('@octocat')
    })

    const logoutBtn = container?.querySelector('[data-testid="github-logout-button"]') as HTMLButtonElement
    await act(async () => {
      logoutBtn.click()
    })

    await vi.waitFor(() => {
      expect(container?.querySelector('[data-testid="github-login-button"]')).not.toBeNull()
    })
  })
})
