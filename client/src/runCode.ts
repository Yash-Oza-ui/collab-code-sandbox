/**
 * Run Code Execution Module (T-11, T-19, US-08)
 *
 * Implements the client-side API client for POST /v1/runs matching the
 * T-17 / T-19 execution contract (Decision 8 & Decision 9).
 */

import { config } from './config'
import { getSessionId } from './sessionId'

/** The five DR1 supported languages */
export type SupportedLanguage = 'python' | 'javascript' | 'c' | 'cpp' | 'java'

export interface LanguageOption {
  id: string
  label: string
  monacoLanguage: string
  fileExtension: string
  available: boolean
}

export const DR1_LANGUAGES: LanguageOption[] = [
  { id: 'python', label: 'Python', monacoLanguage: 'python', fileExtension: 'py', available: true },
  { id: 'javascript', label: 'JavaScript', monacoLanguage: 'javascript', fileExtension: 'js', available: true },
  { id: 'c', label: 'C', monacoLanguage: 'c', fileExtension: 'c', available: true },
  { id: 'cpp', label: 'C++', monacoLanguage: 'cpp', fileExtension: 'cpp', available: true },
  { id: 'java', label: 'Java', monacoLanguage: 'java', fileExtension: 'java', available: true },
]

/** Extended list including languages planned for future sprints */
export const ALL_LANGUAGE_OPTIONS: LanguageOption[] = [
  ...DR1_LANGUAGES,
  { id: 'rust', label: 'Rust', monacoLanguage: 'rust', fileExtension: 'rs', available: false },
  { id: 'go', label: 'Go', monacoLanguage: 'go', fileExtension: 'go', available: false },
  { id: 'ruby', label: 'Ruby', monacoLanguage: 'ruby', fileExtension: 'rb', available: false },
]

export function isLanguageSupported(language: string): boolean {
  return DR1_LANGUAGES.some((lang) => lang.id.toLowerCase() === language.toLowerCase() && lang.available)
}

export function getLanguageOption(language: string): LanguageOption | undefined {
  const normalized = language.toLowerCase()
  return (
    ALL_LANGUAGE_OPTIONS.find((lang) => lang.id.toLowerCase() === normalized) ||
    DR1_LANGUAGES.find((lang) => lang.id.toLowerCase() === normalized)
  )
}

export function getLanguageExtension(language: string): string {
  const opt = getLanguageOption(language)
  if (opt) return opt.fileExtension
  switch (language.toLowerCase()) {
    case 'python':
      return 'py'
    case 'javascript':
      return 'js'
    case 'java':
      return 'java'
    case 'cpp':
      return 'cpp'
    case 'c':
      return 'c'
    default:
      return 'py'
  }
}

export function getEntryFileName(language: string): string {
  return `main.${getLanguageExtension(language)}`
}

/**
 * Generates a fresh, cryptographically secure UUID v4.
 * Uses crypto.randomUUID() when available, with a fallback to crypto.getRandomValues().
 * Fails gracefully if secure randomness is not available in the environment.
 */
export function generateSecureUUID(): string {
  if (typeof crypto !== 'undefined') {
    if (typeof crypto.randomUUID === 'function') {
      return crypto.randomUUID()
    }
    if (typeof crypto.getRandomValues === 'function') {
      const bytes = new Uint8Array(16)
      crypto.getRandomValues(bytes)
      // RFC 4122 Section 4.4: Set version to 4 (0100)
      bytes[6] = (bytes[6] & 0x0f) | 0x40
      // Set variant to RFC 4122 (10xx)
      bytes[8] = (bytes[8] & 0x3f) | 0x80
      const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
      return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`
    }
  }
  throw new Error('Cryptographically secure randomness is not available in this environment.')
}

export interface RunFile {
  name: string
  content: string
}

export interface InlineSource {
  kind: 'inline'
  files: RunFile[]
  entry: string
}

export type SavedSource =
  | { kind: 'saved'; target: 'entry'; module_ids: string[] | 'all' }
  | { kind: 'saved'; target: 'module'; module_id: string }

export interface RunRequestPayload {
  request_id: string
  room_id: string
  session_id: string
  language: string
  stdin?: string
  task?: string
  consent?: boolean
  source: InlineSource | SavedSource
}

export interface RunnerMemberInfo {
  member_id?: string
  display_name?: string
}

export interface SavedVersionAuthor {
  member_id?: string
  display_name: string
}

export interface SavedVersionInfo {
  module_id: string
  name: string
  version: number
  saved_by?: SavedVersionAuthor
  saved_at?: string
}

export interface FailureParticipantInfo {
  member_id?: string
  display_name: string
}

export interface RunFailureInfo {
  module_id?: string
  name?: string
  owner?: FailureParticipantInfo
  last_saved_by?: FailureParticipantInfo
}

export interface RunResponseData {
  request_id: string
  room_id: string
  language: string
  stdout: string
  stderr: string
  exit_code: number
  execution_time_ms: number
  peak_memory_mb: number
  timed_out: boolean
  oom_killed: boolean
  failure_kind: string | null
  output_truncated: boolean
  message: string | null
  compile_time_ms: number | null
  runner?: RunnerMemberInfo
  ran_at?: string
  visibility?: string
  saved_versions?: SavedVersionInfo[]
  failure?: RunFailureInfo | null
}

export interface RunErrorEnvelope {
  error?: {
    code?: string
    message?: string
    /** Only on RUN_NOT_ALLOWED: observer, run_revoked, host_only or not_in_room (V2.12). */
    reason?: string
    details?: unknown
    retry_after_seconds?: number
  }
}

export type RunResult =
  | { ok: true; data: RunResponseData }
  | {
      ok: false
      error: string
      code?: string
      /** Why a run was refused (RUN_NOT_ALLOWED only). */
      reason?: string
      retryAfterSeconds?: number
      status?: number
    }

export interface ExecuteRunOptions {
  roomId: string
  code?: string
  savedSource?: SavedSource
  language: string
  stdin?: string
  task?: string
  consent?: boolean
  sessionId?: string
  executionApiUrl?: string
  fetchFn?: typeof fetch
  /** Maximum time in milliseconds to wait for execution to complete before timing out */
  timeoutMs?: number
  /** Optional external abort signal to cancel execution */
  signal?: AbortSignal
}

/**
 * Plain words for a refused run (FR41.4, V2.12). The reason decides the text, so the
 * user always learns why; the server's own message is only a fallback for a reason
 * this client does not know.
 */
export function runNotAllowedMessage(reason?: string, serverMessage?: string): string {
  switch (reason) {
    case 'observer':
      return 'Observers cannot run code.'
    case 'run_revoked':
      return 'The Host has turned off running for you.'
    case 'host_only':
      return 'Only the Host can run code in this room right now.'
    case 'not_in_room':
      return 'You are not in this room.'
    default:
      return serverMessage || 'You do not have permission to run code in this room.'
  }
}

export interface ExpectedRunContext {
  requestId?: string
  roomId?: string
  language?: string
  requireAttribution?: boolean
}

/**
 * Validates the raw JSON object returned by the execution service.
 * Enforces T-17 / T-19 response schema and verifies request context matching:
 * 1. request_id must be present and match requested ID
 * 2. room_id must be present and match requested room
 * 3. language must be present, supported, and match requested language
 * 4. stdout and stderr must be strings (preserved on failure)
 * 5. exit_code must be an integer (valid non-zero exit codes are accepted)
 * 6. execution_time_ms and peak_memory_mb must be non-negative numbers
 */
export function validateRunResponse(
  raw: unknown,
  expected?: ExpectedRunContext,
): { valid: true; data: RunResponseData } | { valid: false; error: string } {
  if (!raw || typeof raw !== 'object') {
    return { valid: false, error: 'Malformed response: server returned a non-object payload.' }
  }

  const obj = raw as Record<string, unknown>

  if (typeof obj.request_id !== 'string' || obj.request_id.trim() === '') {
    return { valid: false, error: 'Malformed response: missing or invalid "request_id" field.' }
  }
  if (expected?.requestId && obj.request_id !== expected.requestId) {
    return {
      valid: false,
      error: `Malformed response: returned request_id "${obj.request_id}" does not match requested "${expected.requestId}".`,
    }
  }

  if (typeof obj.room_id !== 'string' || obj.room_id.trim() === '') {
    return { valid: false, error: 'Malformed response: missing or invalid "room_id" field.' }
  }
  if (expected?.roomId && obj.room_id !== expected.roomId) {
    return {
      valid: false,
      error: `Malformed response: returned room_id "${obj.room_id}" does not match requested "${expected.roomId}".`,
    }
  }

  if (typeof obj.language !== 'string' || !isLanguageSupported(obj.language)) {
    return { valid: false, error: 'Malformed response: missing or unsupported "language" field.' }
  }
  if (expected?.language && obj.language.toLowerCase() !== expected.language.toLowerCase()) {
    return {
      valid: false,
      error: `Malformed response: returned language "${obj.language}" does not match requested "${expected.language}".`,
    }
  }

  if (typeof obj.stdout !== 'string') {
    return { valid: false, error: 'Malformed response: missing or invalid "stdout" field.' }
  }
  if (typeof obj.stderr !== 'string') {
    return { valid: false, error: 'Malformed response: missing or invalid "stderr" field.' }
  }

  if (typeof obj.exit_code !== 'number' || !Number.isInteger(obj.exit_code)) {
    return { valid: false, error: 'Malformed response: missing or invalid "exit_code" field (must be an integer).' }
  }

  if (
    typeof obj.execution_time_ms !== 'number' ||
    Number.isNaN(obj.execution_time_ms) ||
    obj.execution_time_ms < 0
  ) {
    return {
      valid: false,
      error: 'Malformed response: missing or invalid "execution_time_ms" field (must be a non-negative number).',
    }
  }

  if (
    typeof obj.peak_memory_mb !== 'number' ||
    Number.isNaN(obj.peak_memory_mb) ||
    obj.peak_memory_mb < 0
  ) {
    return {
      valid: false,
      error: 'Malformed response: missing or invalid "peak_memory_mb" field (must be a non-negative number).',
    }
  }

  // V2.9 Runner Attribution validation (US-50 / FR26)
  if (expected?.requireAttribution) {
    if (!obj.runner || typeof obj.runner !== 'object' || Array.isArray(obj.runner)) {
      return { valid: false, error: 'Malformed response: missing or invalid "runner" field.' }
    }
    const runnerObj = obj.runner as Record<string, unknown>
    if (typeof runnerObj.display_name !== 'string' || runnerObj.display_name.trim() === '') {
      return { valid: false, error: 'Malformed response: missing or invalid "runner.display_name" field.' }
    }
    if (
      typeof obj.ran_at !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/.test(obj.ran_at) ||
      Number.isNaN(new Date(obj.ran_at).getTime())
    ) {
      return { valid: false, error: 'Malformed response: missing or invalid "ran_at" timestamp.' }
    }
  }

  if (obj.runner !== undefined) {
    if (typeof obj.runner !== 'object' || obj.runner === null || Array.isArray(obj.runner)) {
      return { valid: false, error: 'Malformed response: "runner" must be an object.' }
    }
    const runnerObj = obj.runner as Record<string, unknown>
    if (typeof runnerObj.display_name !== 'string' || runnerObj.display_name.trim() === '') {
      return { valid: false, error: 'Malformed response: missing or invalid "runner.display_name" field.' }
    }
    if (runnerObj.member_id !== undefined && (typeof runnerObj.member_id !== 'string' || runnerObj.member_id.trim() === '')) {
      return { valid: false, error: 'Malformed response: invalid "runner.member_id" field.' }
    }
  }

  if (obj.ran_at !== undefined) {
    if (
      typeof obj.ran_at !== 'string' ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/.test(obj.ran_at) ||
      Number.isNaN(new Date(obj.ran_at).getTime())
    ) {
      return { valid: false, error: 'Malformed response: "ran_at" must be a valid ISO 8601 UTC timestamp.' }
    }
  }

  if (obj.saved_versions !== undefined) {
    if (!Array.isArray(obj.saved_versions)) {
      return { valid: false, error: 'Malformed response: "saved_versions" must be an array.' }
    }
    for (const sv of obj.saved_versions) {
      if (!sv || typeof sv !== 'object' || Array.isArray(sv)) {
        return { valid: false, error: 'Malformed response: saved_version entry must be an object.' }
      }
      const svObj = sv as Record<string, unknown>
      if (typeof svObj.name !== 'string' || svObj.name.trim() === '') {
        return { valid: false, error: 'Malformed response: saved_version entry missing valid "name".' }
      }
      if (typeof svObj.version !== 'number' || !Number.isInteger(svObj.version) || svObj.version < 0) {
        return { valid: false, error: 'Malformed response: saved_version entry missing valid integer "version".' }
      }
      if (typeof svObj.module_id !== 'string' || svObj.module_id.trim() === '') {
        return { valid: false, error: 'Malformed response: saved_version entry missing valid "module_id".' }
      }
      if (svObj.saved_by !== undefined) {
        if (!svObj.saved_by || typeof svObj.saved_by !== 'object' || Array.isArray(svObj.saved_by)) {
          return { valid: false, error: 'Malformed response: saved_version entry has invalid "saved_by".' }
        }
        const authorObj = svObj.saved_by as Record<string, unknown>
        if (typeof authorObj.display_name !== 'string' || authorObj.display_name.trim() === '') {
          return { valid: false, error: 'Malformed response: saved_version entry missing valid "saved_by.display_name".' }
        }
      }
      if (svObj.saved_at !== undefined) {
        if (
          typeof svObj.saved_at !== 'string' ||
          !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/.test(svObj.saved_at) ||
          Number.isNaN(new Date(svObj.saved_at).getTime())
        ) {
          return { valid: false, error: 'Malformed response: saved_version entry has invalid "saved_at" timestamp.' }
        }
      }
    }
  }

  const data: RunResponseData = {
    request_id: obj.request_id,
    room_id: obj.room_id,
    language: obj.language,
    stdout: obj.stdout,
    stderr: obj.stderr,
    exit_code: obj.exit_code,
    execution_time_ms: obj.execution_time_ms,
    peak_memory_mb: obj.peak_memory_mb,
    timed_out: Boolean(obj.timed_out),
    oom_killed: Boolean(obj.oom_killed),
    failure_kind: typeof obj.failure_kind === 'string' ? obj.failure_kind : null,
    output_truncated: Boolean(obj.output_truncated),
    message: typeof obj.message === 'string' ? obj.message : null,
    compile_time_ms: typeof obj.compile_time_ms === 'number' ? obj.compile_time_ms : null,
    runner: (obj.runner && typeof obj.runner === 'object') ? (obj.runner as RunnerMemberInfo) : undefined,
    ran_at: typeof obj.ran_at === 'string' ? obj.ran_at : undefined,
    visibility: typeof obj.visibility === 'string' ? obj.visibility : undefined,
    saved_versions: Array.isArray(obj.saved_versions)
      ? (obj.saved_versions as SavedVersionInfo[])
      : undefined,
    failure:
      obj.failure && typeof obj.failure === 'object'
        ? (obj.failure as RunFailureInfo)
        : obj.failure === null
          ? null
          : undefined,
  }

  return { valid: true, data }
}

/**
 * Validates a `run-result` text frame received on the control socket (T-17 section 3.6).
 * The frame is the run result of section 4.2 plus `type: "run-result"`. A frame for another
 * room, or one that fails the same checks as the HTTP response, is rejected.
 */
export function parseRunResultFrame(
  raw: unknown,
  expectedRoomId?: string,
): { valid: true; data: RunResponseData } | { valid: false; error: string } {
  if (!raw || typeof raw !== 'object' || (raw as Record<string, unknown>).type !== 'run-result') {
    return { valid: false, error: 'Not a run-result frame.' }
  }
  return validateRunResponse(raw, expectedRoomId ? { roomId: expectedRoomId } : undefined)
}

/** Default execution timeout: 15 seconds (accommodates 5s execution limit + container scheduling) */
export const DEFAULT_RUN_TIMEOUT_MS = 15000

/**
 * Executes code via the execution-service POST /v1/runs endpoint.
 * Builds an inline source request object in compliance with T-17 / T-19.
 */
export async function executeRun(options: ExecuteRunOptions): Promise<RunResult> {
  const {
    roomId,
    code,
    savedSource,
    language,
    stdin = '',
    task,
    consent,
    sessionId = getSessionId(),
    executionApiUrl = config.executionApiUrl,
    fetchFn = (typeof window !== 'undefined' ? window.fetch.bind(window) : fetch),
    timeoutMs = DEFAULT_RUN_TIMEOUT_MS,
    signal,
  } = options

  if (!isLanguageSupported(language)) {
    return {
      ok: false,
      code: 'UNSUPPORTED_LANGUAGE',
      error: `Language "${language}" is not available yet. Supported languages: Python, JavaScript, C, C++, Java.`,
    }
  }

  let requestId: string
  try {
    requestId = generateSecureUUID()
  } catch {
    return {
      ok: false,
      code: 'RANDOMNESS_UNAVAILABLE',
      error: 'Cannot generate a secure request ID. Cryptographically secure randomness is unavailable.',
    }
  }

  const fileName = getEntryFileName(language)
  const payload: RunRequestPayload = {
    request_id: requestId,
    room_id: roomId,
    session_id: sessionId,
    language: language.toLowerCase(),
    stdin: stdin || '',
    ...(task ? { task } : {}),
    ...(typeof consent === 'boolean' ? { consent } : {}),
    source: savedSource ?? {
      kind: 'inline',
      files: [{ name: fileName, content: code ?? '' }],
      entry: fileName,
    },
  }

  const controller = new AbortController()
  let isTimedOut = false

  const timer = setTimeout(() => {
    isTimedOut = true
    controller.abort()
  }, timeoutMs)

  const handleExternalAbort = () => {
    controller.abort()
  }

  if (signal) {
    if (signal.aborted) {
      clearTimeout(timer)
      return {
        ok: false,
        code: 'REQUEST_ABORTED',
        error: 'Execution request was cancelled.',
      }
    }
    signal.addEventListener('abort', handleExternalAbort, { once: true })
  }

  try {
    const url = `${executionApiUrl.replace(/\/+$/, '')}/v1/runs`
    const response = await fetchFn(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    })

    if (!response.ok) {
      let errorData: RunErrorEnvelope | null = null
      try {
        errorData = (await response.json()) as RunErrorEnvelope
      } catch {
        // Response body was not JSON
      }

      const code = errorData?.error?.code
      const msg = errorData?.error?.message
      const retryAfter = errorData?.error?.retry_after_seconds
      const reason = typeof errorData?.error?.reason === 'string' ? errorData.error.reason : undefined

      let friendlyMessage = msg || `Execution failed with HTTP status ${response.status}.`
      if (code === 'QUEUE_FULL') {
        friendlyMessage = `System is busy. Please try again${retryAfter ? ` in ${retryAfter} seconds` : ' shortly'}.`
      } else if (code === 'UNSUPPORTED_LANGUAGE') {
        friendlyMessage = `Language "${language}" is not supported by the runner.`
      } else if (code === 'RUN_NOT_ALLOWED') {
        friendlyMessage = runNotAllowedMessage(reason, msg)
      }

      return {
        ok: false,
        error: friendlyMessage,
        code,
        reason,
        retryAfterSeconds: retryAfter,
        status: response.status,
      }
    }

    let rawJson: unknown
    try {
      rawJson = await response.json()
    } catch {
      return {
        ok: false,
        code: 'MALFORMED_RESPONSE',
        error: 'Malformed server response: received invalid JSON from execution service.',
        status: response.status,
      }
    }

    const validation = validateRunResponse(rawJson, {
      requestId,
      roomId,
      language,
    })
    if (!validation.valid) {
      return {
        ok: false,
        code: 'MALFORMED_RESPONSE',
        error: validation.error,
        status: response.status,
      }
    }

    return {
      ok: true,
      data: validation.data,
    }
  } catch (err) {
    if (isTimedOut) {
      const timeoutSec = Math.round(timeoutMs / 1000)
      return {
        ok: false,
        code: 'REQUEST_TIMEOUT',
        error: `Execution request timed out after ${timeoutSec} seconds. Please try again.`,
      }
    }

    if (err instanceof DOMException && err.name === 'AbortError') {
      return {
        ok: false,
        code: 'REQUEST_ABORTED',
        error: 'Execution request was cancelled.',
      }
    }

    return {
      ok: false,
      code: 'SERVICE_UNAVAILABLE',
      error: 'Execution service is unavailable. Please check that the execution service is running.',
    }
  } finally {
    clearTimeout(timer)
    if (signal) {
      signal.removeEventListener('abort', handleExternalAbort)
    }
  }
}

/** Options for sharing a private run result (T-17 V2.10, FR27, US-49). */
export interface ShareRunOptions {
  executionApiUrl?: string
  requestId: string
  sessionId: string
  fetchFn?: typeof fetch
}

/** Result of POST /v1/runs/{request_id}/share. */
export interface ShareRunResult {
  ok: boolean
  status?: number
  code?: string
  error?: string
  data?: {
    request_id: string
    visibility: string
  }
}

/**
 * Shares a private run result with the room via execution-service (T-17 V2.10, FR27).
 *
 * Allowed to the runner only.
 */
export async function shareRun({
  executionApiUrl,
  requestId,
  sessionId,
  fetchFn = fetch,
}: ShareRunOptions): Promise<ShareRunResult> {
  const baseUrl = (executionApiUrl || config.executionApiUrl).replace(/\/+$/, '')
  const url = `${baseUrl}/v1/runs/${encodeURIComponent(requestId)}/share`
  try {
    const res = await fetchFn(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ session_id: sessionId }),
    })
    const body = await res.json().catch(() => null)
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        code: body?.error?.code || 'SHARE_FAILED',
        error: body?.error?.message || 'Could not share run result.',
      }
    }
    return {
      ok: true,
      status: res.status,
      data: body,
    }
  } catch {
    return {
      ok: false,
      code: 'NETWORK_ERROR',
      error: 'Failed to communicate with execution service.',
    }
  }
}
