import { config } from './config'

export interface WorkspaceModule {
  module_id: string
  name: string
  owner_member_id: string
  writers?: string[]
  runnable?: boolean
  is_entry?: boolean
  version?: number
  pending?: boolean
  dirty?: boolean
  saved_by?: { member_id: string; display_name: string } | null
  saved_at?: string | null
}

export interface WorkspaceApiContext {
  roomId: string
  sessionId: string
  ownerToken?: string
  fetchFn?: typeof fetch
  baseUrl?: string
}

export type WorkspaceApiResult<T> =
  | { ok: true; data: T }
  | { ok: false; status: number; code?: string; error: string }

export const COURSEWORK_EXTENSIONS: Record<string, string[]> = {
  python: ['.py'],
  javascript: ['.js'],
  java: ['.java'],
  cpp: ['.cpp', '.cc', '.cxx'],
  c: ['.c'],
}

/**
 * Validates a module file name against DR4 rules for the given language.
 */
export function validateModuleName(
  name: string,
  language?: string,
): { valid: boolean; error?: string } {
  if (!name || !name.trim()) {
    return { valid: false, error: "Field 'name' is missing or invalid." }
  }

  const trimmed = name.trim()

  if (trimmed.includes('/') || trimmed.includes('\\') || trimmed.includes('..')) {
    return {
      valid: false,
      error: `File name '${trimmed}' is invalid. Plain file name with language extension required; directory traversal is forbidden.`,
    }
  }

  if (trimmed.startsWith('.')) {
    return {
      valid: false,
      error: `File name '${trimmed}' is invalid. Hidden files and bare extensions are not allowed.`,
    }
  }

  if (language) {
    const langKey = language.toLowerCase()
    const validExts = COURSEWORK_EXTENSIONS[langKey]
    if (validExts) {
      const lower = trimmed.toLowerCase()
      const hasValidExt = validExts.some((ext) => lower.endsWith(ext) && lower.length > ext.length)
      if (!hasValidExt) {
        return {
          valid: false,
          error: `File name '${trimmed}' does not match language '${language}'.`,
        }
      }
    }
  }

  return { valid: true }
}

/**
 * Returns default extension for a coursework language (e.g. 'py' for python).
 */
export function defaultLanguageExtension(language?: string): string {
  if (!language) return 'txt'
  const langKey = language.toLowerCase()
  return COURSEWORK_EXTENSIONS[langKey]?.[0]?.replace(/^\./, '') ?? 'txt'
}

/**
 * Lists modules in an Open-mode room (V2.6).
 */
export async function listModules(
  ctx: WorkspaceApiContext,
): Promise<WorkspaceApiResult<WorkspaceModule[]>> {
  const fetchFn = ctx.fetchFn ?? fetch
  const base = (
    ctx.baseUrl ??
    config.syncWsUrl.replace(/^ws/, 'http').replace(/\/ws\/rooms.*$/, '')
  ).replace(/\/$/, '')

  try {
    const res = await fetchFn(`${base}/v1/rooms/${encodeURIComponent(ctx.roomId)}/modules`, {
      method: 'GET',
      headers: {
        'X-Session-Id': ctx.sessionId,
      },
    })

    if (!res.ok) {
      let code: string | undefined
      let message: string | undefined
      try {
        const body = (await res.json()) as { error?: { code?: string; message?: string } }
        code = body?.error?.code
        message = body?.error?.message
      } catch {
        // non-json
      }
      return {
        ok: false,
        status: res.status,
        code,
        error: message || code || `Failed to list modules (HTTP ${res.status}).`,
      }
    }

    const data = (await res.json()) as WorkspaceModule[]
    return { ok: true, data: Array.isArray(data) ? data : [] }
  } catch (err) {
    return {
      ok: false,
      status: 0,
      error: err instanceof Error ? err.message : 'Network error while listing modules.',
    }
  }
}

/**
 * Creates or requests a module in an Open-mode room (V2.6, US-39).
 */
export async function createModule(
  ctx: WorkspaceApiContext,
  name: string,
): Promise<WorkspaceApiResult<WorkspaceModule>> {
  const fetchFn = ctx.fetchFn ?? fetch
  const base = (
    ctx.baseUrl ??
    config.syncWsUrl.replace(/^ws/, 'http').replace(/\/ws\/rooms.*$/, '')
  ).replace(/\/$/, '')

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Session-Id': ctx.sessionId,
  }
  if (ctx.ownerToken) {
    headers['X-Owner-Token'] = ctx.ownerToken
  }

  try {
    const res = await fetchFn(`${base}/v1/rooms/${encodeURIComponent(ctx.roomId)}/modules`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ name }),
    })

    if (res.status !== 201 && res.status !== 202) {
      let code: string | undefined
      let message: string | undefined
      try {
        const body = (await res.json()) as { error?: { code?: string; message?: string } }
        code = body?.error?.code
        message = body?.error?.message
      } catch {
        // non-json
      }
      return {
        ok: false,
        status: res.status,
        code,
        error: code === 'LIMIT_REACHED'
        ? 'This workspace has reached its module limit. Please ask the Host to free up space.'
        : message || code || `Failed to create module (HTTP ${res.status}).`,
      }
    }

    const data = (await res.json()) as WorkspaceModule
    return { ok: true, data }
  } catch (err) {
    return {
      ok: false,
      status: 0,
      error: err instanceof Error ? err.message : 'Network error while creating module.',
    }
  }
}

/**
 * Requests creation of a module by a participant (US-40, FR21.1).
 */
export async function requestModule(
  ctx: WorkspaceApiContext,
  name: string,
): Promise<WorkspaceApiResult<WorkspaceModule>> {
  return createModule({ ...ctx, ownerToken: undefined }, name)
}

/**
 * Host approves a pending module (US-40, FR21.2).
 */
export async function approveModule(
  ctx: WorkspaceApiContext,
  moduleId: string,
  ownerMemberId?: string,
): Promise<WorkspaceApiResult<WorkspaceModule>> {
  const fetchFn = ctx.fetchFn ?? fetch
  const base = (
    ctx.baseUrl ??
    config.syncWsUrl.replace(/^ws/, 'http').replace(/\/ws\/rooms.*$/, '')
  ).replace(/\/$/, '')

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Session-Id': ctx.sessionId,
  }
  if (ctx.ownerToken) {
    headers['X-Owner-Token'] = ctx.ownerToken
  }

  const body = ownerMemberId ? JSON.stringify({ owner_member_id: ownerMemberId }) : '{}'

  try {
    const res = await fetchFn(
      `${base}/v1/rooms/${encodeURIComponent(ctx.roomId)}/modules/${encodeURIComponent(moduleId)}/approve`,
      {
        method: 'POST',
        headers,
        body,
      },
    )

    if (!res.ok) {
      let code: string | undefined
      let message: string | undefined
      try {
        const data = (await res.json()) as { error?: { code?: string; message?: string } }
        code = data?.error?.code
        message = data?.error?.message
      } catch {
        // non-json
      }
      return {
        ok: false,
        status: res.status,
        code,
        error: code === 'LIMIT_REACHED'
        ? 'This workspace has reached its module limit. Please decline a pending request or free up space.'
        : message || code || `Failed to approve module (HTTP ${res.status}).`,
      }
    }

    const data = (await res.json()) as WorkspaceModule
    return { ok: true, data }
  } catch (err) {
    return {
      ok: false,
      status: 0,
      error: err instanceof Error ? err.message : 'Network error while approving module.',
    }
  }
}

/**
 * Host declines a pending module (US-40, FR21.2).
 */
export async function declineModule(
  ctx: WorkspaceApiContext,
  moduleId: string,
): Promise<WorkspaceApiResult<{ module_id: string; status: string }>> {
  const fetchFn = ctx.fetchFn ?? fetch
  const base = (
    ctx.baseUrl ??
    config.syncWsUrl.replace(/^ws/, 'http').replace(/\/ws\/rooms.*$/, '')
  ).replace(/\/$/, '')

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Session-Id': ctx.sessionId,
  }
  if (ctx.ownerToken) {
    headers['X-Owner-Token'] = ctx.ownerToken
  }

  try {
    const res = await fetchFn(
      `${base}/v1/rooms/${encodeURIComponent(ctx.roomId)}/modules/${encodeURIComponent(moduleId)}/decline`,
      {
        method: 'POST',
        headers,
      },
    )

    if (!res.ok) {
      let code: string | undefined
      let message: string | undefined
      try {
        const data = (await res.json()) as { error?: { code?: string; message?: string } }
        code = data?.error?.code
        message = data?.error?.message
      } catch {
        // non-json
      }
      return {
        ok: false,
        status: res.status,
        code,
        error: message || code || `Failed to decline module (HTTP ${res.status}).`,
      }
    }

    const data = (await res.json()) as { module_id: string; status: string }
    return { ok: true, data }
  } catch (err) {
    return {
      ok: false,
      status: 0,
      error: err instanceof Error ? err.message : 'Network error while declining module.',
    }
  }
}

/**
 * Lists pending module requests for Host (US-40).
 */
export async function listPendingModules(
  ctx: WorkspaceApiContext,
): Promise<WorkspaceApiResult<WorkspaceModule[]>> {
  const fetchFn = ctx.fetchFn ?? fetch
  const base = (
    ctx.baseUrl ??
    config.syncWsUrl.replace(/^ws/, 'http').replace(/\/ws\/rooms.*$/, '')
  ).replace(/\/$/, '')

  const headers: Record<string, string> = {
    'X-Session-Id': ctx.sessionId,
  }
  if (ctx.ownerToken) {
    headers['X-Owner-Token'] = ctx.ownerToken
  }

  try {
    const res = await fetchFn(
      `${base}/v1/rooms/${encodeURIComponent(ctx.roomId)}/modules?pending=true`,
      {
        method: 'GET',
        headers,
      },
    )

    if (!res.ok) {
      let code: string | undefined
      let message: string | undefined
      try {
        const body = (await res.json()) as { error?: { code?: string; message?: string } }
        code = body?.error?.code
        message = body?.error?.message
      } catch {
        // non-json
      }
      return {
        ok: false,
        status: res.status,
        code,
        error: message || code || `Failed to list pending modules (HTTP ${res.status}).`,
      }
    }

    const data = (await res.json()) as WorkspaceModule[]
    return { ok: true, data: Array.isArray(data) ? data : [] }
  } catch (err) {
    return {
      ok: false,
      status: 0,
      error: err instanceof Error ? err.message : 'Network error while listing pending modules.',
    }
  }
}

/**
 * Returns plain-English user-friendly error messages for module error codes (V2.12, US-46).
 */
export function friendlyWorkspaceErrorMessage(code?: string, fallbackMessage?: string): string {
  if (code === 'NOT_MODULE_OWNER') {
    return 'Only the module owner can change its runnable status.'
  }
  if (code === 'NOT_OWNER') {
    return 'Only the room Host can designate the workspace entry file.'
  }
  if (code === 'MODULE_NOT_FOUND') {
    return 'Module not found in this workspace.'
  }
  if (code === 'NAME_TAKEN') {
    return 'A module with this name already exists in this workspace.'
  }
  return fallbackMessage || code || 'An unexpected error occurred.'
}

/**
 * Marks or unmarks a module as runnable (US-46, FR20.2, V2.6).
 * Callable only by the module owner.
 */
export async function setModuleRunnable(
  ctx: WorkspaceApiContext,
  moduleId: string,
  runnable: boolean,
): Promise<WorkspaceApiResult<WorkspaceModule>> {
  const fetchFn = ctx.fetchFn ?? fetch
  const base = (
    ctx.baseUrl ??
    config.syncWsUrl.replace(/^ws/, 'http').replace(/\/ws\/rooms.*$/, '')
  ).replace(/\/$/, '')

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Session-Id': ctx.sessionId,
  }

  try {
    const res = await fetchFn(
      `${base}/v1/rooms/${encodeURIComponent(ctx.roomId)}/modules/${encodeURIComponent(moduleId)}`,
      {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ runnable }),
      },
    )

    if (!res.ok) {
      let code: string | undefined
      let message: string | undefined
      try {
        const body = (await res.json()) as { error?: { code?: string; message?: string } }
        code = body?.error?.code
        message = body?.error?.message
      } catch {
        // non-json
      }
      return {
        ok: false,
        status: res.status,
        code,
        error: friendlyWorkspaceErrorMessage(
          code,
          message || `Failed to update runnable status (HTTP ${res.status}).`,
        ),
      }
    }

    const data = (await res.json()) as WorkspaceModule
    return { ok: true, data }
  } catch (err) {
    return {
      ok: false,
      status: 0,
      error: err instanceof Error ? err.message : 'Network error while updating runnable status.',
    }
  }
}

/**
 * Designates or unsets a module as the workspace entry file (US-46, FR20.3, V2.6).
 * Callable only by the room Host with a valid owner token.
 */
export async function setModuleEntry(
  ctx: WorkspaceApiContext,
  moduleId: string,
  isEntry: boolean = true,
): Promise<WorkspaceApiResult<WorkspaceModule>> {
  const fetchFn = ctx.fetchFn ?? fetch
  const base = (
    ctx.baseUrl ??
    config.syncWsUrl.replace(/^ws/, 'http').replace(/\/ws\/rooms.*$/, '')
  ).replace(/\/$/, '')

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Session-Id': ctx.sessionId,
  }
  if (ctx.ownerToken) {
    headers['X-Owner-Token'] = ctx.ownerToken
  }

  try {
    const res = await fetchFn(
      `${base}/v1/rooms/${encodeURIComponent(ctx.roomId)}/modules/${encodeURIComponent(moduleId)}`,
      {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ is_entry: isEntry }),
      },
    )

    if (!res.ok) {
      let code: string | undefined
      let message: string | undefined
      try {
        const body = (await res.json()) as { error?: { code?: string; message?: string } }
        code = body?.error?.code
        message = body?.error?.message
      } catch {
        // non-json
      }
      return {
        ok: false,
        status: res.status,
        code,
        error: friendlyWorkspaceErrorMessage(
          code,
          message || `Failed to set entry file (HTTP ${res.status}).`,
        ),
      }
    }

    const data = (await res.json()) as WorkspaceModule
    return { ok: true, data }
  } catch (err) {
    return {
      ok: false,
      status: 0,
      error: err instanceof Error ? err.message : 'Network error while setting entry file.',
    }
  }
}

/**
 * Grants write access to a member for a module (US-43, FR22.1).
 */
export async function grantWriteAccess(
  ctx: WorkspaceApiContext,
  moduleId: string,
  memberId: string,
): Promise<WorkspaceApiResult<WorkspaceModule>> {
  const fetchFn = ctx.fetchFn ?? fetch
  const base = (
    ctx.baseUrl ??
    config.syncWsUrl.replace(/^ws/, 'http').replace(/\/ws\/rooms.*$/, '')
  ).replace(/\/$/, '')

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'X-Session-Id': ctx.sessionId,
  }
  if (ctx.ownerToken) {
    headers['X-Owner-Token'] = ctx.ownerToken
  }

  try {
    const res = await fetchFn(
      `${base}/v1/rooms/${encodeURIComponent(ctx.roomId)}/modules/${encodeURIComponent(moduleId)}/writers`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({ member_id: memberId }),
      },
    )

    if (!res.ok) {
      let code: string | undefined
      let message: string | undefined
      try {
        const body = (await res.json()) as { error?: { code?: string; message?: string } }
        code = body?.error?.code
        message = body?.error?.message
      } catch {
        // non-json
      }
      return {
        ok: false,
        status: res.status,
        code,
        error: message || code || `Failed to grant write access (HTTP ${res.status}).`,
      }
    }

    const data = (await res.json()) as WorkspaceModule
    return { ok: true, data }
  } catch (err) {
    return {
      ok: false,
      status: 0,
      error: err instanceof Error ? err.message : 'Network error while granting write access.',
    }
  }
}

/**
 * Revokes write access from a member for a module (US-43, FR22.1).
 */
export async function revokeWriteAccess(
  ctx: WorkspaceApiContext,
  moduleId: string,
  memberId: string,
): Promise<WorkspaceApiResult<WorkspaceModule>> {
  const fetchFn = ctx.fetchFn ?? fetch
  const base = (
    ctx.baseUrl ??
    config.syncWsUrl.replace(/^ws/, 'http').replace(/\/ws\/rooms.*$/, '')
  ).replace(/\/$/, '')

  const headers: Record<string, string> = {
    'X-Session-Id': ctx.sessionId,
  }
  if (ctx.ownerToken) {
    headers['X-Owner-Token'] = ctx.ownerToken
  }

  try {
    const res = await fetchFn(
      `${base}/v1/rooms/${encodeURIComponent(ctx.roomId)}/modules/${encodeURIComponent(moduleId)}/writers/${encodeURIComponent(memberId)}`,
      {
        method: 'DELETE',
        headers,
      },
    )

    if (!res.ok) {
      let code: string | undefined
      let message: string | undefined
      try {
        const body = (await res.json()) as { error?: { code?: string; message?: string } }
        code = body?.error?.code
        message = body?.error?.message
      } catch {
        // non-json
      }
      return {
        ok: false,
        status: res.status,
        code,
        error: message || code || `Failed to revoke write access (HTTP ${res.status}).`,
      }
    }

    const data = (await res.json()) as WorkspaceModule
    return { ok: true, data }
  } catch (err) {
    return {
      ok: false,
      status: 0,
      error: err instanceof Error ? err.message : 'Network error while revoking write access.',
    }
  }
}

function saveErrorText(code: string | undefined, serverMessage: string | undefined, status: number): string {
  switch (code) {
    case 'NOT_MODULE_WRITER':
      return 'Only the module owner or a writer can save this module.'
    case 'MODULE_NOT_FOUND':
      return 'Module not found.'
    case 'ROOM_NOT_FOUND':
      return 'This room no longer exists.'
    case 'SESSION_NOT_FOUND':
      return 'You are not in this room. Please rejoin.'
    case 'LIMIT_REACHED':
      // US-63 (NFR15): the server's message names the configured size limit.
      return serverMessage || 'This module is too large to save. Make it smaller and save again.'
    default:
      return serverMessage || code || `Could not save module (HTTP ${status}).`
  }
}

export async function saveModule(
  ctx: WorkspaceApiContext,
  moduleId: string,
  text: string,
): Promise<WorkspaceApiResult<WorkspaceModule>> {
  const fetchFn = ctx.fetchFn ?? fetch
  const base = ctx.baseUrl ?? config.platformApiUrl
  let response: Response
  try {
    response = await fetchFn(
      `${base}/v1/rooms/${encodeURIComponent(ctx.roomId)}/modules/${encodeURIComponent(moduleId)}/save`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Session-Id': ctx.sessionId,
        },
        body: JSON.stringify({ text }),
      },
    )
  } catch {
    return { ok: false, status: 0, code: 'NETWORK', error: 'Could not connect to the room server. Please try again.' }
  }

  let body: unknown
  try {
    body = await response.json()
  } catch {
    body = null
  }

  if (!response.ok) {
    const envelope = (body as { error?: { code?: unknown; message?: unknown } } | null)?.error
    const code = typeof envelope?.code === 'string' ? envelope.code : undefined
    const message = typeof envelope?.message === 'string' ? envelope.message : undefined
    return { ok: false, status: response.status, code, error: saveErrorText(code, message, response.status) }
  }

  if (typeof body !== 'object' || body === null || typeof (body as { module_id?: unknown }).module_id !== 'string') {
    return { ok: false, status: response.status, code: 'BAD_RESPONSE', error: 'The room server sent an unexpected answer.' }
  }
  return { ok: true, data: body as WorkspaceModule }
}

function manageModuleErrorText(code: string | undefined, serverMessage: string | undefined, fallback: string): string {
  switch (code) {
    case 'NOT_MODULE_OWNER':
      return 'Only the module owner can perform this action.'
    case 'NAME_TAKEN':
      return 'A module with this name already exists in this workspace.'
    case 'MODULE_NOT_FOUND':
      return 'Module not found in this workspace.'
    case 'MEMBER_NOT_FOUND':
      return 'Selected member is not in this room.'
    case 'INVALID_REQUEST':
      return serverMessage || fallback
    default:
      return serverMessage || code || fallback
  }
}

async function requestModuleManage<T>(
  ctx: WorkspaceApiContext,
  pathSuffix: string,
  method: 'PATCH' | 'DELETE' | 'POST',
  bodyObj: Record<string, unknown> | undefined,
  fallbackError: string,
  expectNoContent: boolean = false,
): Promise<WorkspaceApiResult<T>> {
  const fetchFn = ctx.fetchFn ?? fetch
  const base = (
    ctx.baseUrl ??
    config.syncWsUrl.replace(/^ws/, 'http').replace(/\/ws\/rooms.*$/, '')
  ).replace(/\/$/, '')

  const headers: Record<string, string> = {
    'X-Session-Id': ctx.sessionId,
  }
  if (bodyObj !== undefined) {
    headers['Content-Type'] = 'application/json'
  }

  try {
    const res = await fetchFn(
      `${base}/v1/rooms/${encodeURIComponent(ctx.roomId)}/modules${pathSuffix}`,
      {
        method,
        headers,
        ...(bodyObj !== undefined ? { body: JSON.stringify(bodyObj) } : {}),
      },
    )

    if (!res.ok) {
      let code: string | undefined
      let message: string | undefined
      try {
        const errBody = (await res.json()) as { error?: { code?: string; message?: string } }
        code = errBody?.error?.code
        message = errBody?.error?.message
      } catch {
        // non-json
      }
      return {
        ok: false,
        status: res.status,
        code,
        error: manageModuleErrorText(code, message, `${fallbackError} (HTTP ${res.status}).`),
      }
    }

    if (expectNoContent || res.status === 204) {
      return { ok: true, data: undefined as unknown as T }
    }

    const data = (await res.json()) as T
    return { ok: true, data }
  } catch (err) {
    return {
      ok: false,
      status: 0,
      error: err instanceof Error ? err.message : `Network error: ${fallbackError}.`,
    }
  }
}

/**
 * Renames a module (US-41, FR21.4, V2.6, V2.25).
 * Callable only by the module owner. Preserves module_id, writers, runnable, entry, and saved versions.
 */
export async function renameModule(
  ctx: WorkspaceApiContext,
  moduleId: string,
  name: string,
): Promise<WorkspaceApiResult<WorkspaceModule>> {
  return requestModuleManage<WorkspaceModule>(
    ctx,
    `/${encodeURIComponent(moduleId)}`,
    'PATCH',
    { name },
    'Failed to rename module',
  )
}

/**
 * Deletes a module (US-41, FR21.4, V2.6, V2.25).
 * Callable only by the module owner.
 */
export async function deleteModule(
  ctx: WorkspaceApiContext,
  moduleId: string,
): Promise<WorkspaceApiResult<void>> {
  return requestModuleManage<void>(
    ctx,
    `/${encodeURIComponent(moduleId)}`,
    'DELETE',
    undefined,
    'Failed to delete module',
    true,
  )
}

/**
 * Transfers module ownership to another non-Observer member (US-41, FR21.4, V2.6, V2.25).
 * Callable only by the module owner.
 */
export async function transferModule(
  ctx: WorkspaceApiContext,
  moduleId: string,
  toMemberId: string,
): Promise<WorkspaceApiResult<WorkspaceModule>> {
  return requestModuleManage<WorkspaceModule>(
    ctx,
    `/${encodeURIComponent(moduleId)}/transfer`,
    'POST',
    { to_member_id: toMemberId },
    'Failed to transfer module ownership',
  )
}
