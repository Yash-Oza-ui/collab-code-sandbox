import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { RefObject } from 'react'
import type { editor as MonacoEditor } from 'monaco-editor'
import type { Awareness } from 'y-protocols/awareness'
import * as Y from 'yjs'
import Editor from '@monaco-editor/react'
import { MonacoBinding } from 'y-monaco'
import PairRoomShell from './PairRoomShell'
import OpenModuleDrawer from './OpenModuleDrawer'
import InsightsView from './InsightsView'
import RoomStatusCard, { type RoomEdgeKind } from './RoomStatusCard'
import DisplayNamePrompt from './DisplayNamePrompt'
import RunPanel from './RunPanel'
import RunOutputPanel from './RunOutputPanel'
import WorkspacePanel from './WorkspacePanel'
import {
  approveModule,
  createModule,
  declineModule,
  deleteModule,
  saveModule,
  grantWriteAccess,
  listModules,
  listPendingModules,
  renameModule,
  requestModule,
  revokeWriteAccess,
  setModuleEntry,
  setModuleRunnable,
  transferModule,
  validateModuleName,
  type WorkspaceModule,
} from './workspaceApi'
import {
  applyRosterNamesToAwareness,
  createAwareness,
  getExistingUserColors,
  setUserAwareness,
  type AwarenessUserState,
} from './awareness'
import {
  connectAwarenessWs,
  getCollabSessionId,
  type AnalysisResultMessage,
  type AwarenessWsConnection,
  type JoinedMessage,
  type RosterMember,
  type RunDeniedReason,
  CLOSE_LINK_REGENERATED,
  CLOSE_REMOVED,
  CLOSE_ROOM_CLOSED,
  CLOSE_UNKNOWN_ROOM,
  type ControlErrorMessage,
  type EditAccessRequestClearedMessage,
  type EditAccessRequestedMessage,
  type EditAccessRespondedMessage,
  type AuditEntryMessage,
} from './awarenessWs'
import { ownerTokenKey } from './createRoom'
import {
  listBlockedMembers,
  makeHost,
  readmitMember,
  regenerateLink,
  removeMember,
  setEditAccess,
  setAiSwitch,
  type BlockedMember,
  type HostApiResult,
  type HostCallContext,
  approveEditRequest,
  declineEditRequest,
  listEditRequests,
  type PendingEditRequest,
} from './hostApi'
import {
  fetchAuditLog,
  formatAuditEntry,
  formatAuditTimestamp,
  type AuditLogEntry,
} from './auditLogApi'
import { getRoomIdFromPath } from './roomId'
import { useRoomDoc } from './roomDoc'
import { executeRun, getEntryFileName, isLanguageSupported, parseRunResultFrame, runNotAllowedMessage, shareRun } from './runCode'
import type { RunResponseData, SavedSource, SupportedLanguage } from './runCode'
import {
  createZipBlob,
  triggerZipDownload,
  EXPORT_ZIP_FILENAME,
  type ExportZipFileEntry,
} from './exportZip'
import { pickUserColor, USER_COLORS } from './userColor'
import { config } from './config'
import { ensureLineAttribution } from './lineAttribution'
import { clearYMonacoRemoteDecorations, createModuleScopedAwareness } from './openModeCursors'
import {
  collectRemoteCursors,
  filterActiveLockCursors,
  findEditingPeerOnLine,
  findNearestUnlockedLine,
  resolveLineLock,
  type LineLockPeer,
  type LinePresenceRecord,
  type RemoteActivityRecord,
  type RemoteCursorEntry,
} from './lineLock'
import GitHubImportModal, { type GitHubImportSubmitPayload } from './GitHubImportModal'
import {
  fetchGitHubSession,
  importGitHubFile,
  type GitHubSessionState,
} from './githubApi'

export interface RoomPageProps {
  /**
   * Optional ref to expose the active Y.Doc instance.
   * Enables US-01/US-02 integration and StrictMode regression testing.
   */
  docRef?: RefObject<Y.Doc | null>
  /**
   * Optional ref to expose the active Awareness instance.
   * Enables tests and downstream US-03 live cursor / awareness integration.
   */
  awarenessRef?: RefObject<Awareness | null>
  /** Called once a guest has supplied a valid name and joined; ready for awareness integration. */
  onDisplayNameAccepted?: (displayName: string, userColor?: string) => void
  /**
   * Optional document ID to bind. In Pair mode, defaults to 'main'.
   * In Open mode, must be a valid registered module_id (US-05 / T-17 V2.5).
   */
  docId?: string
  /** Other registered Open-mode Yjs documents to keep synchronized while inactive. */
  moduleDocs?: ReadonlyMap<string, Y.Doc>
  /**
   * Optional resolver function to determine document ID from joined message in Open mode.
   */
  resolveDocId?: (joined: JoinedMessage) => Promise<string | null> | string | null
  /**
   * Optional WebSocket relay configuration or custom WebSocket implementation for testing.
   */
  wsOptions?: {
    syncWsUrl?: string
    sessionId?: string
    WebSocketClass?: typeof WebSocket
    joinTimeoutMs?: number
    executionApiUrl?: string
    fetchFn?: typeof fetch
    githubFetchFn?: typeof fetch
    navigateExternal?: (url: string) => void
  }
  /**
   * Opens another page (default: a full page load). Used after the Host regenerates the link
   * (US-28); a test can pass a spy instead.
   */
  navigate?: (path: string) => void
}

export type RoomJoinStatus = 'prompt' | 'joining' | 'joined' | 'refused' | 'error'

function readOwnerToken(roomId: string): string | undefined {
  try {
    return localStorage.getItem(ownerTokenKey(roomId)) || undefined
  } catch {
    // Storage access may be disabled. The join can proceed without a token.
    return undefined
  }
}

function writeOwnerToken(roomId: string, token: string): boolean {
  try {
    localStorage.setItem(ownerTokenKey(roomId), token)
    return true
  } catch {
    return false
  }
}

function dropOwnerToken(roomId: string): void {
  try {
    localStorage.removeItem(ownerTokenKey(roomId))
  } catch {
    // Storage access may be disabled; there is nothing stored to drop.
  }
}

// Messages for the signals that end a session for good (V2.18, "Client reconnect").
const REMOVED_MESSAGE = 'The Host has removed you from this room.'
const LINK_REGENERATED_MESSAGE =
  'The Host changed the room link. Ask the Host for the new link to rejoin.'

function formatLanguageLabel(lang?: string): string {
  const labels: Record<string, string> = { cpp: 'C++', javascript: 'JavaScript', java: 'Java', c: 'C', python: 'Python' }
  return labels[(lang || 'python').toLowerCase()] ?? 'Python'
}

// Reads the room id from the URL (T-06 section 3.2: /room/{room_id}).
// Manages the Y.Doc lifecycle inside effect setup/cleanup (T-01).
// Manages the Yjs Awareness lifecycle and user presence colour assignment (US-05 / FR14).
export default function RoomPage(props: RoomPageProps = {}) {
  const {
    docRef: externalDocRef,
    awarenessRef: externalAwarenessRef,
    onDisplayNameAccepted,
    docId: propDocId,
    moduleDocs,
    resolveDocId,
    wsOptions,
    navigate = (path: string) => window.location.assign(path),
  } = props
  const roomId = getRoomIdFromPath(window.location.pathname)
  const isInvalidRoomId = !roomId || !/^[A-Za-z0-9_-]{1,64}$/.test(roomId)

  const [displayName, setDisplayName] = useState<string | null>(null)
  const [userColor, setUserColor] = useState<string | null>(null)
  const [joinStatus, setJoinStatus] = useState<RoomJoinStatus>('prompt')
  const [edgeKind, setEdgeKind] = useState<RoomEdgeKind | null>(null)
  const [retryNonce, setRetryNonce] = useState(0)
  const [serverError, setServerError] = useState<string | null>(null)
  const [docError, setDocError] = useState<string | null>(null)
  const [reconnecting, setReconnecting] = useState(false)
  const [uiTheme, setUiTheme] = useState<'light' | 'dark'>(() =>
    typeof document !== 'undefined' && document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark',
  )
  useEffect(() => {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return
    const sync = () =>
      setUiTheme(document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark')
    sync()
    const obs = new MutationObserver(sync)
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] })
    return () => obs.disconnect()
  }, [])
  const [pendingName, setPendingName] = useState<string | null>(null)
  const [currentLanguage, setCurrentLanguage] = useState<SupportedLanguage>('python')
  const currentLanguageRef = useRef<SupportedLanguage>('python')
  const [runOutput, setRunOutput] = useState<RunResponseData | null>(null)
  const latestRunRequestIdRef = useRef<string | null>(null)
  const [analysisResults, setAnalysisResults] = useState<Record<string, AnalysisResultMessage>>({})
  const crashSnapshotRef = useRef<{ requestId: string; code: string; language: string; runRequestId: string | null } | null>(null)
  // Role from the server's `joined` or `roster` message (T-10 Host badge / US-27 Observer mode)
  const [roomMode, setRoomMode] = useState<{ mode: string; detail?: string } | null>(null)
  const roomModeRef = useRef<{ mode: string; detail?: string } | null>(null)
  // Open mode workspace modules (US-39, V2.6)
  const [workspaceModules, setWorkspaceModules] = useState<WorkspaceModule[]>([])
  const workspaceModulesRef = useRef<WorkspaceModule[]>([])
  useEffect(() => {
    currentLanguageRef.current = currentLanguage
  }, [currentLanguage])
  useEffect(() => {
    roomModeRef.current = roomMode
    authorsEnabledRef.current = roomMode?.mode === 'open'
  }, [roomMode])
  useEffect(() => {
    workspaceModulesRef.current = workspaceModules
  }, [workspaceModules])
  const [activeModuleId, setActiveModuleId] = useState<string | null>(propDocId ?? null)
  const activeModuleIdRef = useRef<string | null>(propDocId ?? null)
  const [workspaceError, setWorkspaceError] = useState<string | null>(null)
  const [isCreatingModule, setIsCreatingModule] = useState(false)
  const [savingModuleId, setSavingModuleId] = useState<string | null>(null)
  const [workspaceLanguage, setWorkspaceLanguage] = useState<string | undefined>(undefined)
  const [role, setRole] = useState<string | null>(null)
  const [myMemberId, setMyMemberId] = useState<string | null>(null)
  const [roster, setRoster] = useState<RosterMember[]>([])
  const rosterRef = useRef<RosterMember[]>([])
  const [activePresence, setActivePresence] = useState<
    Array<{ member: RosterMember; color: string }>
  >([])
  const [roleChangeError, setRoleChangeError] = useState<string | null>(null)
  const [changingRoleFor, setChangingRoleFor] = useState<string | null>(null)
  const [expandedMemberId, setExpandedMemberId] = useState<string | null>(null)
  const isObserver = role?.toLowerCase() === 'observer'
  // In Open mode, editing requires being the owner or in the writers set (US-43, FR22.2)
  const activeModule = workspaceModules.find((m) => m.module_id === activeModuleId)
  const isModuleWriter = roomMode?.mode === 'open'
    ? Boolean(
      activeModule &&
      !activeModule.pending &&
      (activeModule.owner_member_id === myMemberId ||
        (activeModule.writers || []).includes(myMemberId || ''))
    )
    : true
  // Run permission (US-60, V2.20): the server's answer for this member, from joined / roster.
  // Unknown (older server) is treated as allowed; the server still checks every run (FR41.4).
  const [myCanRun, setMyCanRun] = useState<boolean | null>(null)
  const [myRunDeniedReason, setMyRunDeniedReason] = useState<RunDeniedReason | null>(null)
  const [hostOnlyRun, setHostOnlyRun] = useState(false)
  const [roomAiEnabled, setRoomAiEnabled] = useState<boolean | null>(null)
  const [aiConsent, setAiConsent] = useState(false)
  const [pairStdin, setPairStdin] = useState('')
  const [changingAiSwitch, setChangingAiSwitch] = useState(false)
  const [aiSwitchError, setAiSwitchError] = useState<string | null>(null)
  const [runControlError, setRunControlError] = useState<string | null>(null)
  const [changingRunFor, setChangingRunFor] = useState<string | null>(null)
  const [changingHostOnly, setChangingHostOnly] = useState(false)
  // Edit permission in Pair mode (US-36, V2.21): from joined / roster.
  const [myCanEdit, setMyCanEdit] = useState<boolean | null>(null)
  const [changingEditFor, setChangingEditFor] = useState<string | null>(null)
  const [editAccessError, setEditAccessError] = useState<string | null>(null)
  const [pendingEditRequests, setPendingEditRequests] = useState<PendingEditRequest[]>([])
  const [editRequestPending, setEditRequestPending] = useState(false)
  const editRequestPendingRef = useRef(false)
  const [editRequestStatusMessage, setEditRequestStatusMessage] = useState<string | null>(null)
  const [editRequestError, setEditRequestError] = useState<string | null>(null)
  const [respondingEditRequestFor, setRespondingEditRequestFor] = useState<string | null>(null)
  const [auditLogOpen, setAuditLogOpen] = useState(false)
  const [auditEntries, setAuditEntries] = useState<AuditLogEntry[]>([])
  const [auditLogLoading, setAuditLogLoading] = useState(false)
  const [auditLogError, setAuditLogError] = useState<string | null>(null)
  const isHost = role?.toLowerCase() === 'host'
  const isEditorReadOnly =
    isObserver ||
    (roomMode?.mode === 'pair' && !isHost && myCanEdit === false) ||
    (roomMode?.mode === 'open' && !isModuleWriter)
  const isEditorReadOnlyRef = useRef(isEditorReadOnly)
  isEditorReadOnlyRef.current = isEditorReadOnly
  const runDisabled = isObserver || myCanRun === false
  const runDisabledReason = runDisabled
    ? isObserver
      ? 'Observers cannot run code' // unchanged US-27 wording
      : runNotAllowedMessage(myRunDeniedReason ?? undefined)
    : undefined
  // Host controls (US-28 remove / re-admit / regenerate link, US-54 make Host).
  const [blocked, setBlocked] = useState<BlockedMember[]>([])
  const [hostActionError, setHostActionError] = useState<string | null>(null)
  const [busyHostAction, setBusyHostAction] = useState<string | null>(null)
  // Bumped to reload the removed-members list (after a change, or once new credentials arrive).
  const [hostDataVersion, setHostDataVersion] = useState(0)
  const roleRef = useRef<string | null>(null)
  // Set while this tab is the one moving the room to a new link, so its own 4411 close is not an error.
  const regeneratingRef = useRef(false)

  // One Y.Doc is created inside effect setup and destroyed in its cleanup (T-01).
  const { docRef } = useRoomDoc(roomId, { docRef: externalDocRef })

  const awarenessInstanceRef = useRef<Awareness | null>(null)
  const connRef = useRef<AwarenessWsConnection | null>(null)
  const moduleDocsRef = useRef<Map<string, Y.Doc>>(new Map())

  const getModuleDoc = useCallback(
    (id: string): Y.Doc => {
      if (moduleDocs?.has(id)) {
        const doc = moduleDocs.get(id)!
        ensureLineAttribution(doc, () => myMemberIdRef.current)
        return doc
      }
      let existing = moduleDocsRef.current.get(id)
      if (!existing) {
        existing = new Y.Doc()
        moduleDocsRef.current.set(id, existing)
      }
      ensureLineAttribution(existing, () => myMemberIdRef.current)
      return existing
    },
    [moduleDocs],
  )

  const getActiveDoc = useCallback((): Y.Doc | null => {
    if (roomMode?.mode === 'open' && activeModuleIdRef.current) {
      return getModuleDoc(activeModuleIdRef.current)
    }
    return docRef.current
  }, [getModuleDoc, roomMode?.mode, docRef])

  const pendingNameRef = useRef<string | null>(null)
  // A room-specific name is safe to retain; the session ID remains stable separately.
  const resumeNameKey = roomId ? `collab_room_name:${roomId}:${wsOptions?.sessionId ?? getCollabSessionId()}` : null
  const joinStatusRef = useRef<RoomJoinStatus>('prompt')
  const onDisplayNameAcceptedRef = useRef(onDisplayNameAccepted)
  const bindingRef = useRef<MonacoBinding | null>(null)
  const editorRef = useRef<MonacoEditor.IStandaloneCodeEditor | null>(null)
  const monacoRef = useRef<typeof import('monaco-editor') | null>(null)
  const moduleBindingsRef = useRef<
    Map<string, { model: MonacoEditor.ITextModel; binding: MonacoBinding }>
  >(new Map())
  const moduleViewStatesRef = useRef<Map<string, MonacoEditor.ICodeEditorViewState | null>>(new Map())
  const currentBoundModuleIdRef = useRef<string | null>(null)
  const authorDocRef = useRef<Y.Doc | null>(null)
  const authorDecorationsRef = useRef<string[]>([])
  const authorHoverDisposablesRef = useRef<Array<{ dispose(): void }>>([])
  const authorsEnabledRef = useRef(false)
  const remoteCursorDecorationsRef = useRef<string[]>([])
  const remoteCursorWidgetsRef = useRef<
    Map<
      number,
      {
        widget: MonacoEditor.IContentWidget
        domNode: HTMLDivElement
        caretNode: HTMLSpanElement
        labelNode: HTMLSpanElement
        position: { lineNumber: number; column: number }
      }
    >
  >(new Map())
  const lastRemoteCursorSignatureRef = useRef<string>('')
  const pendingRemoteCursorTimerRef = useRef<number | null>(null)
  const isApplyingDecorationsRef = useRef(false)
  const remoteCursorsRef = useRef<RemoteCursorEntry[]>([])
  const localLinePresenceRef = useRef<LinePresenceRecord>({ line: 1, since: Date.now() })
  const localLastActiveAtRef = useRef<number>(Date.now())
  const remoteLinePresenceRef = useRef<Map<number, LinePresenceRecord>>(new Map())
  const remoteActivityStatesRef = useRef<Map<number, RemoteActivityRecord>>(new Map())
  const [lineLockPeer, setLineLockPeer] = useState<LineLockPeer | null>(null)
  const lineLockPeerRef = useRef<LineLockPeer | null>(null)
  lineLockPeerRef.current = lineLockPeer
  const isRedirectingCursorRef = useRef(false)
  const lineLockNoticeTimerRef = useRef<number | null>(null)
  const sessionIdRef = useRef<string | null>(null)
  // request_ids already shown: a result can arrive twice (own HTTP response and the room frame), first one wins
  const shownRunIdsRef = useRef<string[]>([])
  const myMemberIdRef = useRef<string | null>(null)

  const evaluateLineLock = useCallback(() => {
    const editor = editorRef.current
    const awareness = awarenessInstanceRef.current
    const doc = getActiveDoc()
    const model = editor?.getModel()
    if (!editor || !awareness || !doc || !model || isEditorReadOnlyRef.current) {
      if (lineLockPeerRef.current !== null) {
        lineLockPeerRef.current = null
        setLineLockPeer(null)
      }
      if (editor) {
        editor.updateOptions({ readOnly: isEditorReadOnlyRef.current })
      }
      return
    }
    if (isRedirectingCursorRef.current) return

    // Always re-resolve remote cursor positions against the current Y.Text/model so
    // an Enter keystroke on line N sees that a peer on line N+1 has already shifted to N+2.
    const freshRemoteCursors = collectRemoteCursors({
      awareness,
      doc,
      model,
      roster: rosterRef.current,
      mode: roomModeRef.current?.mode,
      activeModuleId: activeModuleIdRef.current,
      openModules: workspaceModulesRef.current,
    })
    remoteCursorsRef.current = freshRemoteCursors

    const now = Date.now()
    const activeLockCursors = filterActiveLockCursors(
      freshRemoteCursors,
      remoteActivityStatesRef.current,
      now,
    )

    const selections =
      typeof editor.getSelections === 'function'
        ? editor.getSelections() ?? []
        : typeof editor.getSelection === 'function' && editor.getSelection()
          ? [editor.getSelection()!]
          : typeof editor.getPosition === 'function' && editor.getPosition()
            ? [{ startLineNumber: editor.getPosition()!.lineNumber, endLineNumber: editor.getPosition()!.lineNumber }]
            : []

    const prevLine = localLinePresenceRef.current.line
    const nextLock = resolveLineLock(
      activeLockCursors,
      selections,
      awareness.clientID,
      localLinePresenceRef.current,
      remoteLinePresenceRef.current,
      now,
      localLastActiveAtRef.current,
    )

    if (nextLock !== null) {
      const totalLines = typeof model.getLineCount === 'function' ? model.getLineCount() : 1
      let targetLine = findNearestUnlockedLine(
        nextLock.lineNumber,
        totalLines,
        activeLockCursors,
        prevLine !== nextLock.lineNumber ? prevLine : undefined,
      )

      isRedirectingCursorRef.current = true
      try {
        if (targetLine === null && typeof model.applyEdits === 'function' && typeof model.getLineMaxColumn === 'function') {
          const lastCol = model.getLineMaxColumn(totalLines)
          model.applyEdits([
            {
              range: {
                startLineNumber: totalLines,
                startColumn: lastCol,
                endLineNumber: totalLines,
                endColumn: lastCol,
              },
              text: '\n',
            },
          ])
          targetLine = totalLines + 1
        }
        if (targetLine !== null && typeof editor.setPosition === 'function') {
          const targetCol = typeof model.getLineMaxColumn === 'function' ? model.getLineMaxColumn(targetLine) : 1
          editor.setPosition({ lineNumber: targetLine, column: targetCol })
          localLinePresenceRef.current = { line: targetLine, since: now }
          localLastActiveAtRef.current = now
          awareness.setLocalStateField('line_lock', {
            startLine: targetLine,
            endLine: targetLine,
            since: now,
            lastActiveAt: now,
          })
        }
      } finally {
        isRedirectingCursorRef.current = false
      }

      lineLockPeerRef.current = nextLock
      setLineLockPeer(nextLock)
      if (lineLockNoticeTimerRef.current !== null) {
        window.clearTimeout(lineLockNoticeTimerRef.current)
      }
      lineLockNoticeTimerRef.current = window.setTimeout(() => {
        lineLockNoticeTimerRef.current = null
        lineLockPeerRef.current = null
        setLineLockPeer(null)
      }, 2500)
      editor.updateOptions({ readOnly: isEditorReadOnlyRef.current })
      return
    }

    if (selections.length > 0) {
      const selStart = Math.min(selections[0].startLineNumber, selections[0].endLineNumber)
      const selEnd = Math.max(selections[0].startLineNumber, selections[0].endLineNumber)
      const localState = awareness.getLocalState() as { line_lock?: { startLine?: number; endLine?: number; since?: number; lastActiveAt?: number } } | null
      if (
        prevLine !== localLinePresenceRef.current.line ||
        localState?.line_lock?.startLine !== selStart ||
        localState?.line_lock?.endLine !== selEnd ||
        localState?.line_lock?.lastActiveAt !== localLastActiveAtRef.current
      ) {
        awareness.setLocalStateField('line_lock', {
          startLine: selStart,
          endLine: selEnd,
          since: localLinePresenceRef.current.since,
          lastActiveAt: localLastActiveAtRef.current,
        })
      }
    }

    editor.updateOptions({ readOnly: isEditorReadOnlyRef.current })
  }, [getActiveDoc])

  const renderRemoteCursorLabels = useCallback(() => {
    if (isApplyingDecorationsRef.current) return
    const editor = editorRef.current
    const doc = getActiveDoc()
    const awareness = awarenessInstanceRef.current
    const model = editor?.getModel()

    if (!editor || !doc || !awareness || !model) return

    const remoteCursors = collectRemoteCursors({
      awareness,
      doc,
      model,
      roster: rosterRef.current,
      mode: roomModeRef.current?.mode,
      activeModuleId: activeModuleIdRef.current,
      openModules: workspaceModulesRef.current,
    })
    remoteCursorsRef.current = remoteCursors

    const decorations: MonacoEditor.IModelDeltaDecoration[] = remoteCursors.map((cursor) => ({
      range: {
        startLineNumber: cursor.headLine,
        startColumn: cursor.headColumn,
        endLineNumber: cursor.headLine,
        endColumn: cursor.headColumn,
      },
      options: {
        before: {
          content: '\u200B',
          inlineClassName: `remote-cursor-caret remote-cursor-caret-${cursor.colorIndex}`,
        },
        after: {
          content: cursor.displayName,
          inlineClassName: `remote-cursor-label remote-cursor-label-${cursor.colorIndex}${cursor.isWriting ? '' : ' is-idle'}`,
        },
        hoverMessage: {
          value: `${cursor.displayName} · ${rosterRef.current.find((m) => m.member_id === cursor.memberId)?.role.toLowerCase() ?? 'participant'}`,
        },
      },
    }))

    const signature = remoteCursors
      .map((c) => `${c.clientId}:${c.headLine}:${c.headColumn}:${c.colorIndex}:${c.isWriting ? 1 : 0}:${c.displayName}`)
      .join('|')

    if (typeof editor.addContentWidget === 'function' && typeof editor.layoutContentWidget === 'function') {
      const CARET_PALETTE = ['#5b86ff', '#ff8a55', '#34d399', '#a78bfa', '#f472b6', '#22d3ee', '#fbbf24', '#818cf8', '#f87171', '#2dd4bf']
      const LABEL_PALETTE = ['#2f5fe0', '#c2410c', '#059669', '#7c3aed', '#db2777', '#0891b2', '#d97706', '#4f46e5', '#dc2626', '#0d9488']
      const activeIds = new Set<number>()

      for (const cursor of remoteCursors) {
        if (!cursor.isWriting) continue
        activeIds.add(cursor.clientId)
        const caretColor = CARET_PALETTE[cursor.colorIndex] ?? '#5b86ff'
        const labelColor = LABEL_PALETTE[cursor.colorIndex] ?? '#2f5fe0'
        const existing = remoteCursorWidgetsRef.current.get(cursor.clientId)
        if (existing) {
          const posChanged =
            existing.position.lineNumber !== cursor.headLine ||
            existing.position.column !== cursor.headColumn
          existing.position = { lineNumber: cursor.headLine, column: cursor.headColumn }
          if (existing.labelNode.textContent !== cursor.displayName) {
            existing.labelNode.textContent = cursor.displayName
          }
          existing.caretNode.style.backgroundColor = caretColor
          existing.labelNode.style.backgroundColor = labelColor
          if (posChanged) {
            editor.layoutContentWidget(existing.widget)
          }
        } else {
          const domNode = document.createElement('div')
          domNode.className = 'remote-cursor-widget'
          const caretNode = document.createElement('span')
          caretNode.className = `remote-cursor-widget-caret remote-cursor-caret-${cursor.colorIndex}`
          caretNode.style.backgroundColor = caretColor
          const labelNode = document.createElement('span')
          labelNode.className = `remote-cursor-widget-label remote-cursor-label-${cursor.colorIndex}`
          labelNode.style.backgroundColor = labelColor
          labelNode.textContent = cursor.displayName
          domNode.appendChild(caretNode)
          domNode.appendChild(labelNode)

          const entry: {
            domNode: HTMLDivElement
            caretNode: HTMLSpanElement
            labelNode: HTMLSpanElement
            position: { lineNumber: number; column: number }
            widget: MonacoEditor.IContentWidget
          } = {
            domNode,
            caretNode,
            labelNode,
            position: { lineNumber: cursor.headLine, column: cursor.headColumn },
            widget: {
              getId: () => `remote-cursor-widget-${cursor.clientId}`,
              getDomNode: () => domNode,
              getPosition: () => ({
                position: entry.position,
                preference: [monacoRef.current?.editor?.ContentWidgetPositionPreference?.EXACT ?? 0],
              }),
              allowEditorOverflow: false,
            },
          }
          remoteCursorWidgetsRef.current.set(cursor.clientId, entry)
          editor.addContentWidget(entry.widget)
          editor.layoutContentWidget(entry.widget)
          if (typeof requestAnimationFrame === 'function') {
            requestAnimationFrame(() => {
              if (remoteCursorWidgetsRef.current.get(cursor.clientId) === entry) {
                editor.layoutContentWidget(entry.widget)
              }
            })
          }
        }
      }

      for (const [clientId, entry] of Array.from(remoteCursorWidgetsRef.current.entries())) {
        if (!activeIds.has(clientId)) {
          editor.removeContentWidget?.(entry.widget)
          remoteCursorWidgetsRef.current.delete(clientId)
        }
      }

      if (remoteCursorDecorationsRef.current.length > 0 && typeof editor.deltaDecorations === 'function') {
        remoteCursorDecorationsRef.current = editor.deltaDecorations(remoteCursorDecorationsRef.current, [])
      }
    } else if (signature !== lastRemoteCursorSignatureRef.current) {
      lastRemoteCursorSignatureRef.current = signature
      isApplyingDecorationsRef.current = true
      try {
        remoteCursorDecorationsRef.current = editor.deltaDecorations(
          remoteCursorDecorationsRef.current,
          decorations,
        )
      } finally {
        isApplyingDecorationsRef.current = false
      }
    }

    evaluateLineLock()
  }, [evaluateLineLock, getActiveDoc])

  const renderRemoteCursorLabelsRef = useRef(renderRemoteCursorLabels)
  useEffect(() => {
    renderRemoteCursorLabelsRef.current = renderRemoteCursorLabels
  }, [renderRemoteCursorLabels])

  // Defer cursor label decoration updates outside synchronous awareness/Monaco callbacks
  // to prevent recursive editor.deltaDecorations() invocation in Chromium and Firefox.
  const scheduleRemoteCursorLabels = useCallback(() => {
    if (pendingRemoteCursorTimerRef.current !== null) return
    pendingRemoteCursorTimerRef.current = window.setTimeout(() => {
      pendingRemoteCursorTimerRef.current = null
      renderRemoteCursorLabelsRef.current()
    }, 0)
  }, [])

  const updateActivePresence = useCallback(() => {
    const awareness = awarenessInstanceRef.current

    if (!awareness) {
      setActivePresence([])
      return
    }

    const seenByMemberId = new Map<string, { member: RosterMember; color: string }>()

    awareness.getStates().forEach((state) => {
      const user = (state as AwarenessUserState)?.user

      if (!user?.member_id || !user.color) return

      const member = rosterRef.current.find(
        (entry) => entry.member_id === user.member_id,
      )

      if (!member || seenByMemberId.has(member.member_id)) return

      seenByMemberId.set(member.member_id, {
        member,
        color: user.color,
      })
    })

    setActivePresence(Array.from(seenByMemberId.values()))
  }, [])

  const cleanupModuleEditorState = useCallback((moduleId: string) => {
    const entry = moduleBindingsRef.current.get(moduleId)
    if (entry) {
      entry.binding.destroy()
      const editor = editorRef.current
      if (editor && typeof editor.getModel === 'function' && editor.getModel() === entry.model && typeof editor.setModel === 'function') {
        editor.setModel(null)
      }
      if (typeof entry.model.isDisposed === 'function' ? !entry.model.isDisposed() : true) {
        // Defer disposal one macrotask so Monaco cancels in-flight language tasks via setModel cleanly.
        window.setTimeout(() => {
          if (typeof entry.model.isDisposed === 'function' ? !entry.model.isDisposed() : true) {
            entry.model.dispose()
          }
        }, 50)
      }
      moduleBindingsRef.current.delete(moduleId)
    }
    moduleViewStatesRef.current.delete(moduleId)
    if (currentBoundModuleIdRef.current === moduleId) {
      currentBoundModuleIdRef.current = null
    }
  }, [])

  const bindEditorToDoc = useCallback(
    (targetDoc: Y.Doc | null, moduleId?: string | null) => {
      const editor = editorRef.current
      const awareness = awarenessInstanceRef.current
      if (!editor || !targetDoc || !awareness) return

      const effectiveModuleId =
        moduleId ?? (roomModeRef.current?.mode === 'open' ? activeModuleIdRef.current : null)

      const prevModuleId = currentBoundModuleIdRef.current
      if (
        prevModuleId &&
        prevModuleId !== effectiveModuleId &&
        typeof editor.saveViewState === 'function'
      ) {
        moduleViewStatesRef.current.set(prevModuleId, editor.saveViewState())
      }

      if (
        roomModeRef.current?.mode === 'open' &&
        effectiveModuleId &&
        monacoRef.current?.editor?.createModel &&
        typeof editor.setModel === 'function'
      ) {
        const oldModel = editor.getModel()
        let entry = moduleBindingsRef.current.get(effectiveModuleId)
        if (!entry || (typeof entry.model.isDisposed === 'function' && entry.model.isDisposed())) {
          if (entry) {
            entry.binding.destroy()
          }
          const createdModel = monacoRef.current.editor.createModel(
            targetDoc.getText('monaco').toString(),
            currentLanguageRef.current,
          )
          createdModel.setEOL?.(monacoRef.current.editor.EndOfLineSequence?.LF ?? 0)
          const createdBinding = new MonacoBinding(
            targetDoc.getText('monaco'),
            createdModel,
            new Set([editor]),
            createModuleScopedAwareness(awareness, effectiveModuleId),
          )
          entry = { model: createdModel, binding: createdBinding }
          moduleBindingsRef.current.set(effectiveModuleId, entry)
        } else if (monacoRef.current.editor.setModelLanguage) {
          monacoRef.current.editor.setModelLanguage(entry.model, currentLanguageRef.current)
        }

        authorDocRef.current = targetDoc
        ensureLineAttribution(targetDoc, () => myMemberIdRef.current)
        if (bindingRef.current) {
          // The binding made before any module existed (default model + main doc) is not used in
          // Open mode. Left alive, it keeps publishing selections for the wrong document.
          const placeholderModel = bindingRef.current.monacoModel
          bindingRef.current.destroy()
          bindingRef.current = null
          clearYMonacoRemoteDecorations(placeholderModel)
        }
        if (oldModel !== entry.model) {
          if (
            oldModel &&
            remoteCursorDecorationsRef.current.length > 0 &&
            typeof oldModel.deltaDecorations === 'function'
          ) {
            oldModel.deltaDecorations(remoteCursorDecorationsRef.current, [])
          }
          remoteCursorDecorationsRef.current = []
          lastRemoteCursorSignatureRef.current = ''
          if (typeof editor.removeContentWidget === 'function') {
            remoteCursorWidgetsRef.current.forEach((w) => editor.removeContentWidget(w.widget))
          }
          remoteCursorWidgetsRef.current.clear()
          if (authorDecorationsRef.current.length > 0) {
            if (oldModel && typeof oldModel.deltaDecorations === 'function') {
              oldModel.deltaDecorations(authorDecorationsRef.current, [])
            }
            authorDecorationsRef.current = []
          }
          // Leaving a module: take our cursor out of it, and wipe the remote carets y-monaco left on it.
          awareness.setLocalStateField('selection', null)
          clearYMonacoRemoteDecorations(oldModel)
          clearYMonacoRemoteDecorations(entry.model)
          editor.setModel(entry.model)
          // y-monaco redraws remote carets only on an awareness change; fire one so the module
          // just opened shows its current collaborators straight away.
          awareness.emit('change', [{ added: [], updated: [], removed: [] }, 'module-switch'])
        }

        const savedViewState = moduleViewStatesRef.current.get(effectiveModuleId)
        if (savedViewState && typeof editor.restoreViewState === 'function') {
          editor.restoreViewState(savedViewState)
        }
        currentBoundModuleIdRef.current = effectiveModuleId
        scheduleRemoteCursorLabels()
        return
      }

      const model = editor.getModel()
      if (!model) return

      model.setEOL?.(monacoRef.current?.editor?.EndOfLineSequence?.LF ?? 0)
      lastRemoteCursorSignatureRef.current = ''
      bindingRef.current?.destroy()
      bindingRef.current = null
      authorDocRef.current = targetDoc
      ensureLineAttribution(targetDoc, () => myMemberIdRef.current)
      if (authorDecorationsRef.current.length && typeof editor.deltaDecorations === 'function') {
        authorDecorationsRef.current = editor.deltaDecorations(authorDecorationsRef.current, [])
      }

      bindingRef.current = new MonacoBinding(
        targetDoc.getText('monaco'),
        model,
        new Set([editor]),
        awareness,
      )
      if (effectiveModuleId) {
        const savedViewState = moduleViewStatesRef.current.get(effectiveModuleId)
        if (savedViewState && typeof editor.restoreViewState === 'function') {
          editor.restoreViewState(savedViewState)
        }
        currentBoundModuleIdRef.current = effectiveModuleId
      }
      scheduleRemoteCursorLabels()
    },
    [scheduleRemoteCursorLabels],
  )

  // One place for role changes (joined, roster). A role that is not Host means any stored owner
  // token is retired, so the previous Host drops it after a transfer (V2.19) and the Host
  // controls follow the role.
  const applyRole = useCallback(
    (nextRole: string) => {
      roleRef.current = nextRole
      setRole(nextRole)
      if (roomId && nextRole.toLowerCase() !== 'host') dropOwnerToken(roomId)
    },
    [roomId],
  )

  const clearTaskAnalysisResults = useCallback((task: string) => {
    if (task === 'crash_explanation') {
      crashSnapshotRef.current = null
    }
    setAnalysisResults((prev) => {
      const hasTask = Object.values(prev).some((item) => item.task === task)
      if (!hasTask) return prev
      const next: Record<string, AnalysisResultMessage> = {}
      for (const [k, v] of Object.entries(prev)) {
        if (v.task !== task) next[k] = v
      }
      return next
    })
  }, [])

  const showRunResult = useCallback((data: RunResponseData) => {
    // Run history lists every result this client is shown, including runs started by
    // other people (the run-result frame), not only the ones started here.
    if (latestRunRequestIdRef.current !== data.request_id) {
      latestRunRequestIdRef.current = data.request_id
      clearTaskAnalysisResults('crash_explanation')
    }
    const passed = !data.timed_out && !data.oom_killed && data.exit_code === 0
    const runnerId = data.runner?.member_id
    const rosterName = runnerId
      ? rosterRef.current.find((m) => m.member_id === runnerId)?.display_name
      : undefined
    const ranAt = data.ran_at ? new Date(data.ran_at) : null
    const historyTime = new Date(ranAt && !Number.isNaN(ranAt.getTime()) ? ranAt : Date.now())
      .toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
    setRunHistory((prev) => {
      if (prev.some((h) => h.id === data.request_id)) return prev
      return [{
        id: data.request_id,
        who: rosterName || data.runner?.display_name || 'Someone',
        ok: passed,
        time: historyTime,
        detail: passed
          ? (data.stdout?.trim() || 'Passed (exit 0)')
          : (data.stderr?.trim() || `Failed (exit ${data.exit_code})`),
        ms: Math.round(data.execution_time_ms),
      }, ...prev]
    })
    setRunOutput((prev) => {
      if (prev && prev.request_id === data.request_id) {
        if (prev.visibility !== data.visibility && data.visibility === 'room') {
          return { ...prev, visibility: 'room' }
        }
        return prev
      }
      return data
    })
    const shown = shownRunIdsRef.current
    if (!shown.includes(data.request_id)) {
      shown.push(data.request_id)
      if (shown.length > 50) shown.shift()
    }
  }, [clearTaskAnalysisResults])

  useEffect(() => {
    const latestCrash = Object.values(analysisResults).reverse().find((item) => item.task === 'crash_explanation')
    if (!latestCrash) {
      crashSnapshotRef.current = null
      return
    }
    if (crashSnapshotRef.current?.requestId !== latestCrash.request_id) {
      crashSnapshotRef.current = {
        requestId: latestCrash.request_id,
        code: getActiveDoc()?.getText('monaco').toString() ?? '',
        language: roomMode?.mode === 'open' ? (workspaceLanguage ?? currentLanguage) : currentLanguage,
        runRequestId: runOutput?.request_id ?? null,
      }
    }
  }, [analysisResults, currentLanguage, getActiveDoc, roomMode?.mode, runOutput?.request_id, workspaceLanguage])

  useEffect(() => {
    onDisplayNameAcceptedRef.current = onDisplayNameAccepted
  }, [onDisplayNameAccepted])

  // Dynamically update Monaco Editor readOnly state if role, edit permissions (Pair, US-36), or write access (Open, US-43) change while editor is mounted
  useEffect(() => {
    if (editorRef.current) {
      editorRef.current.updateOptions({ readOnly: isEditorReadOnly })
    }
  }, [isEditorReadOnly])

  // Keep Monaco model language synced when Pair mode language changes
  useEffect(() => {
    const model = editorRef.current?.getModel()
    if (model && monacoRef.current?.editor?.setModelLanguage) {
      monacoRef.current.editor.setModelLanguage(model, currentLanguage)
    }
  }, [currentLanguage])

  // Clear stale "not_module_writer" permission errors when the user becomes a writer or switches modules
  useEffect(() => {
    if (roomMode?.mode === 'open' && isModuleWriter) {
      setDocError((prev) =>
        prev === 'You are not a registered writer for this module.' ? null : prev,
      )
    }
  }, [roomMode?.mode, isModuleWriter, activeModuleId])

  // Manage Awareness instance lifecycle tied to active Y.Doc and WebSocket relay
  useEffect(() => {
    const doc = docRef.current
    if (!doc || isInvalidRoomId) return

    const awareness = createAwareness(doc)
    awarenessInstanceRef.current = awareness
    if (externalAwarenessRef) {
      externalAwarenessRef.current = awareness
    }

    // Expose awareness on window for browser console inspection (US-05 DoD #5)
    if (typeof window !== 'undefined') {
      ; (window as unknown as { awareness?: Awareness }).awareness = awareness
    }

    // Listen to remote awareness changes to automatically avoid color collisions once document socket connects
    const handleAwarenessChange = () => {
      // Projection is applied again after each incoming remote update.
      // Do not trust peer-supplied awareness.name for cursor labels.
      applyRosterNamesToAwareness(awareness, rosterRef.current)
      const localState = awareness.getLocalState() as AwarenessUserState | null
      const myColor = localState?.user?.color
      const myName = localState?.user?.name
      if (!myColor || !myName) return

      const otherColors: string[] = []
      let collisionWithLowerClientId = false

      awareness.getStates().forEach((peerState, peerClientId) => {
        if (peerClientId === awareness.clientID) return
        const peer = (peerState as AwarenessUserState)?.user
        if (peer?.color) {
          otherColors.push(peer.color)
          if (peer.color.toLowerCase() === myColor.toLowerCase()) {
            if (peerClientId < awareness.clientID) {
              collisionWithLowerClientId = true
            }
          }
        }
      })

      if (collisionWithLowerClientId) {
        const newColor = pickUserColor(otherColors, awareness.clientID)
        if (newColor !== myColor) {
          setUserAwareness(awareness, {
            name: myName,
            color: newColor,
            member_id: localState?.user?.member_id,
          })
          setUserColor(newColor)
        }
      }
    }

    awareness.on('change', handleAwarenessChange)

    const handleRemoteCursorChange = () => {
      scheduleRemoteCursorLabels()
      updateActivePresence()
    }

    awareness.on('change', handleRemoteCursorChange)

    const metaMap = doc.getMap<string>('room-meta')
    const applySyncedPairLanguage = () => {
      if (roomModeRef.current?.mode === 'open') return
      const syncedLang = metaMap.get('language')
      if (syncedLang && isLanguageSupported(syncedLang) && syncedLang !== currentLanguageRef.current) {
        setCurrentLanguage(syncedLang as SupportedLanguage)
      }
    }
    applySyncedPairLanguage()
    metaMap.observe(applySyncedPairLanguage)

    const inactivitySweepTimer = window.setInterval(() => {
      if (remoteCursorsRef.current.length > 0) {
        evaluateLineLock()
      }
    }, 1000)

    // Connect awareness and Yjs document sync to room WebSocket relay if in a room (US-02 / US-05 / T-20)
    let wsCleanup: (() => void) | undefined
    if (roomId) {
      const sessionId = wsOptions?.sessionId ?? getCollabSessionId()
      sessionIdRef.current = sessionId
      const conn = connectAwarenessWs({
        roomId,
        doc,
        docId: propDocId,
        moduleDocs: moduleDocs ?? moduleDocsRef.current,
        resolveDocId,
        awareness,
        syncWsUrl: wsOptions?.syncWsUrl,
        sessionId,
        WebSocketClass: wsOptions?.WebSocketClass,
        joinTimeoutMs: wsOptions?.joinTimeoutMs,
        onReconnecting: () => setReconnecting(true),
        onReconnected: () => {
          setReconnecting(false)
          setDocError(null)
        },
        onJoined: (joined) => {
          myMemberIdRef.current = joined.member_id ?? null
          setEditRequestPending(false)
          editRequestPendingRef.current = false
          setMyMemberId(joined.member_id ?? null)
          applyRole(joined.role)
          setMyCanRun(typeof joined.permissions?.can_run === 'boolean' ? joined.permissions.can_run : null)
          setMyRunDeniedReason(joined.permissions?.run_denied_reason ?? null)
          setMyCanEdit(typeof joined.permissions?.can_edit === 'boolean' ? joined.permissions.can_edit : null)
          setRoomAiEnabled(typeof joined.ai_enabled === 'boolean' ? joined.ai_enabled : null)
          const openLang = typeof joined.language === 'string' ? joined.language : undefined
          setWorkspaceLanguage(openLang)
          if (openLang) {
            currentLanguageRef.current = openLang as SupportedLanguage
            setCurrentLanguage(openLang as SupportedLanguage)
          }
          const nextRoomMode = {
            mode: joined.mode,
            detail: joined.mode === 'pair' ? joined.preset : openLang,
          }
          roomModeRef.current = nextRoomMode
          authorsEnabledRef.current = joined.mode === 'open'
          setRoomMode(nextRoomMode)
          if (joined.mode === 'open') {
            const syncBase = wsOptions?.syncWsUrl
              ? wsOptions.syncWsUrl.replace(/^ws/, 'http').replace(/\/ws\/rooms.*$/, '')
              : undefined
            void listModules({
              roomId,
              sessionId,
              baseUrl: syncBase,
              fetchFn: wsOptions?.fetchFn,
            }).then(async (res) => {
              if (res.ok) {
                let allMods = res.data
                const token = readOwnerToken(roomId)
                if (token || isHost) {
                  const pendingRes = await listPendingModules({
                    roomId,
                    sessionId,
                    ownerToken: token,
                    baseUrl: syncBase,
                    fetchFn: wsOptions?.fetchFn,
                  })
                  if (pendingRes.ok) {
                    const existingIds = new Set(allMods.map((m) => m.module_id))
                    const additions = pendingRes.data.filter((m) => !existingIds.has(m.module_id))
                    allMods = [...allMods, ...additions]
                  }
                }
                if (allMods.filter((m) => !m.pending).length === 0 && joined.role?.toLowerCase() === 'host') {
                  const defaultName = getEntryFileName((openLang || currentLanguageRef.current) as SupportedLanguage)
                  const created = await createModule(
                    { roomId, sessionId, ownerToken: token, baseUrl: syncBase, fetchFn: wsOptions?.fetchFn },
                    defaultName,
                  )
                  if (created.ok && created.data?.module_id) {
                    let defaultMod = created.data
                    if (!defaultMod.is_entry) {
                      const entryRes = await setModuleEntry(
                        { roomId, sessionId, ownerToken: token, baseUrl: syncBase, fetchFn: wsOptions?.fetchFn },
                        defaultMod.module_id,
                        true,
                      )
                      if (entryRes.ok && entryRes.data?.module_id) defaultMod = entryRes.data
                    }
                    allMods = allMods.some((m) => m.module_id === defaultMod.module_id)
                      ? allMods.map((m) => (m.module_id === defaultMod.module_id ? defaultMod : m))
                      : [defaultMod, ...allMods]
                  }
                }
                setWorkspaceModules(allMods)
                const approved = allMods.filter((m) => !m.pending)
                if (approved.length > 0 && !activeModuleIdRef.current) {
                  const entry = approved.find((m) => m.is_entry) ?? approved[0]
                  setActiveModuleId(entry.module_id)
                  activeModuleIdRef.current = entry.module_id
                  const targetDoc = getModuleDoc(entry.module_id)
                  bindEditorToDoc(targetDoc, entry.module_id)
                  conn.switchDoc?.(entry.module_id, targetDoc)
                  setDocError(null)
                }
              }
            })
          }
          const name = pendingNameRef.current
          if (!name) return

          const existingColors = getExistingUserColors(awareness)
          const fallbackIndex = doc.clientID ?? 0
          const color = pickUserColor(existingColors, fallbackIndex)

          setUserAwareness(awareness, { name, color, member_id: joined.member_id })
          setDisplayName(name)
          setUserColor(color)
          setServerError(null)
          setJoinStatus('joined')
          joinStatusRef.current = 'joined'
          if (resumeNameKey) {
            try { sessionStorage.setItem(resumeNameKey, name) } catch { /* storage disabled */ }
          }
          onDisplayNameAcceptedRef.current?.(name, color)
        },
        onEditAccessRequested: (msg: EditAccessRequestedMessage) => {
          setPendingEditRequests((prev) => {
            const filtered = prev.filter((item) => item.member_id !== msg.member_id)
            return [
              ...filtered,
              {
                member_id: msg.member_id,
                display_name: msg.display_name,
                requested_at: msg.requested_at,
              },
            ]
          })
        },
        onEditAccessResponded: (msg: EditAccessRespondedMessage) => {
          setEditRequestPending(false)
          editRequestPendingRef.current = false
          setEditRequestError(null)
          setEditRequestStatusMessage(
            msg.approved
              ? 'The Host approved your request'
              : msg.message || 'The Host declined your edit access request.',
          )
        },
        onEditAccessRequestCleared: (msg: EditAccessRequestClearedMessage) => {
          setPendingEditRequests((prev) => prev.filter((item) => item.member_id !== msg.member_id))
        },
        onControlError: (msg: ControlErrorMessage) => {
          editRequestPendingRef.current = false
          setEditRequestPending(false)
          setEditRequestError(msg.message || 'Could not complete request.')
        },
        onAuditEntry: (msg: AuditEntryMessage) => {
          setAuditEntries((prev) => {
            if (prev.some((e) => e.id === msg.entry.id)) return prev
            return [msg.entry, ...prev]
          })
        },
        onModuleUpdated: (msg) => {
          if (msg.deleted) {
            const remaining = workspaceModulesRef.current.filter((m) => m.module_id !== msg.module_id)
            setWorkspaceModules(remaining)
            if (activeModuleIdRef.current === msg.module_id) {
              const next = remaining.find((m) => !m.pending)?.module_id ?? null
              setActiveModuleId(next)
              activeModuleIdRef.current = next
              if (next) {
                const targetDoc = getModuleDoc(next)
                bindEditorToDoc(targetDoc, next)
                conn.switchDoc?.(next, targetDoc)
              }
            }
            cleanupModuleEditorState(msg.module_id)
          } else {
            setWorkspaceModules((prev) => {
              const idx = prev.findIndex((m) => m.module_id === msg.module_id)
              if (idx >= 0) {
                const copy = [...prev]
                copy[idx] = { ...copy[idx], ...msg }
                return copy
              } else {
                return [...prev, msg]
              }
            })
            if (!activeModuleIdRef.current && !msg.pending) {
              setDocError(null)
              setActiveModuleId(msg.module_id)
              activeModuleIdRef.current = msg.module_id
              const targetDoc = getModuleDoc(msg.module_id)
              bindEditorToDoc(targetDoc, msg.module_id)
              conn.switchDoc?.(msg.module_id, targetDoc)
            }
          }
        },
        onRoomState: (message) => {
          if (typeof message.ai_enabled === 'boolean') setRoomAiEnabled(message.ai_enabled)
        },
        onRoster: (roster) => {
          if (typeof roster.ai_enabled === 'boolean') setRoomAiEnabled(roster.ai_enabled)
          rosterRef.current = roster.members ?? []
          setRoster(rosterRef.current)
          applyRosterNamesToAwareness(awareness, rosterRef.current)
          scheduleRemoteCursorLabels()
          updateActivePresence()
          if (myMemberIdRef.current) {
            const me = roster.members?.find((m) => m.member_id === myMemberIdRef.current)
            if (me?.role) {
              applyRole(me.role)
            }
            // The roster (V2.4), not the submitted name or awareness, is
            // authoritative for what teammates see. This also handles a
            // second tab rejoining a session with a differently cased name.
            if (me?.display_name && joinStatusRef.current === 'joined') {
              setDisplayName(me.display_name)
              const current = awareness.getLocalState() as AwarenessUserState | null
              if (current?.user?.color) {
                setUserAwareness(awareness, {
                  ...current.user,
                  name: me.display_name,
                  member_id: me.member_id,
                })
              }
              if (resumeNameKey) {
                try { sessionStorage.setItem(resumeNameKey, me.display_name) } catch { /* storage disabled */ }
              }
            }
            if (me?.permissions && typeof me.permissions.can_run === 'boolean') {
              setMyCanRun(me.permissions.can_run)
              setMyRunDeniedReason(me.permissions.run_denied_reason ?? null)
            }
            if (me?.permissions && typeof me.permissions.can_edit === 'boolean') {
              setMyCanEdit(me.permissions.can_edit)
              if (me.permissions.can_edit) {
                setEditRequestPending(false)
                editRequestPendingRef.current = false
              }
            }
          }
          setHostOnlyRun(roster.host_only_run === true)
        },
        onHostGranted: (granted) => {
          // V2.19: only the new Host gets this. Store the new token; it replaces the old one
          // for every owner action. The token is never logged or shown.
          if (!roomId || granted.member_id !== myMemberIdRef.current) return
          if (typeof granted.owner_token !== 'string' || granted.owner_token === '') return
          if (!writeOwnerToken(roomId, granted.owner_token)) {
            setHostActionError('Could not save the Host credentials in this browser.')
            return
          }
          roleRef.current = 'host'
          setRole('host')
          setHostActionError(null)
          setHostDataVersion((v) => v + 1)
        },
        onJoinRefused: (msg) => {
          let message = msg.message
          if (msg.reason === 'USER_BLOCKED') {
            // V2.18: the exact wording, and no retry (the socket layer already stopped).
            message = REMOVED_MESSAGE
            setEdgeKind('removed')
          } else if (!message) {
            if (msg.reason === 'NAME_TAKEN') {
              message = `The display name "${pendingNameRef.current ?? ''}" is already taken in this room. Please choose another name.`
              setEdgeKind(null)
            } else if (msg.reason === 'ROOM_FULL') {
              message = 'This room has reached maximum capacity.'
              setEdgeKind('full')
            } else {
              message = `Join refused: ${msg.reason}`
              setEdgeKind(null)
            }
          } else {
            setEdgeKind(msg.reason === 'ROOM_FULL' ? 'full' : null)
          }
          setServerError(message)
          setReconnecting(false)
          setJoinStatus('refused')
          joinStatusRef.current = 'refused'
          if (resumeNameKey) {
            try { sessionStorage.removeItem(resumeNameKey) } catch { /* storage disabled */ }
          }
        },
        onJoinTimeout: () => {
          if (joinStatusRef.current === 'joining') {
            setEdgeKind(null)
            setServerError('Join request timed out. The server did not respond. Please try again.')
            setJoinStatus('error')
            joinStatusRef.current = 'error'
          }
        },
        onError: () => {
          if (joinStatusRef.current !== 'joined' && joinStatusRef.current !== 'refused') {
            setEdgeKind(joinStatusRef.current === 'prompt' ? 'connection' : null)
            setServerError('Failed to connect to the room server. Please check your network connection.')
            setJoinStatus('error')
            joinStatusRef.current = 'error'
          }
        },
        onClose: (event) => {
          if ([CLOSE_REMOVED, CLOSE_UNKNOWN_ROOM, CLOSE_ROOM_CLOSED, CLOSE_LINK_REGENERATED].includes(event.code)) {
            // None of these can ever succeed on a retry (V2.18); the socket layer has stopped.
            if (event.code === CLOSE_LINK_REGENERATED && regeneratingRef.current) return
            setReconnecting(false)
            setEdgeKind(
              event.code === CLOSE_REMOVED
                ? 'removed'
                : event.code === CLOSE_UNKNOWN_ROOM
                  ? 'not_found'
                  : event.code === CLOSE_LINK_REGENERATED
                    ? 'link_changed'
                    : 'closed',
            )
            setServerError(
              event.code === CLOSE_REMOVED
                ? REMOVED_MESSAGE
                : event.code === CLOSE_UNKNOWN_ROOM
                  ? 'Room not found (4404). Please verify the room link.'
                  : event.code === CLOSE_LINK_REGENERATED
                    ? LINK_REGENERATED_MESSAGE
                    : 'This room has been closed.',
            )
            setJoinStatus('error')
            joinStatusRef.current = 'error'
            if (event.code !== CLOSE_UNKNOWN_ROOM && event.code !== CLOSE_ROOM_CLOSED && resumeNameKey) {
              // No automatic rejoin of the old id on the next load.
              try { sessionStorage.removeItem(resumeNameKey) } catch { /* storage disabled */ }
            }
            return
          }
          if (joinStatusRef.current === 'refused') {
            // Keep the refusal message intact
            return
          }
          if (joinStatusRef.current === 'joining') {
            let msg = 'Connection closed before joining the room.'
            if (event.code === 4404) {
              msg = 'Room not found (4404). Please verify the room link.'
              setEdgeKind('not_found')
            } else if (event.code === 4410) {
              msg = 'This room has been closed.'
              setEdgeKind('closed')
            } else {
              setEdgeKind(null)
            }
            setServerError(msg)
            setJoinStatus('error')
            joinStatusRef.current = 'error'
          } else if (joinStatusRef.current === 'prompt') {
            setEdgeKind('connection')
            setServerError('Unable to connect to the room server. Please check your connection.')
            setJoinStatus('error')
            joinStatusRef.current = 'error'
          }
        },
        onDocError: () => {
          setDocError('Presence connection error. Remote presence synchronization may be degraded.')
        },
        onDocClose: (event) => {
          if (event.code === 4405) {
            if (event.reason === 'No registered module document found for Open room') {
              setDocError(null)
            } else {
              setDocError('Document sync error (4405): unknown document or unregistered module.')
            }
          } else if (event.code === 4406) {
            setDocError('Document sync error (4406): document socket opened before room join.')
          } else if (event.code !== 1000) {
            setDocError(`Presence connection closed (${event.code}). Remote presence synchronization stopped.`)
          }
        },
        onRunResult: (msg) => {
          const parsed = parseRunResultFrame(msg, roomId)
          if (parsed.valid) showRunResult(parsed.data)
        },
        onAnalysisResult: (msg) => {
          setAnalysisResults((prev) => ({
            ...prev,
            [msg.request_id]: msg,
          }))
        },
        onEditRejected: (msg) => {
          if (roomModeRef.current?.mode === 'open') {
            if (msg.doc_id && msg.doc_id !== activeModuleIdRef.current) {
              return
            }
            const mod = workspaceModulesRef.current.find((m) => m.module_id === activeModuleIdRef.current)
            const myId = myMemberIdRef.current
            if (
              msg.reason === 'not_module_writer' &&
              mod &&
              myId &&
              (mod.owner_member_id === myId || (mod.writers || []).includes(myId))
            ) {
              return
            }
          }
          let reasonText = 'You do not have permission to edit this document.'
          if (msg.reason === 'observer') {
            reasonText = 'Observers cannot edit in this room.'
          } else if (msg.reason === 'not_module_writer') {
            reasonText = 'You are not a registered writer for this module.'
          } else if (msg.reason === 'no_edit_access') {
            reasonText = 'You do not have edit access in this Pair room.'
          }
          setDocError(reasonText)
        },
      })
      connRef.current = conn
      // A refresh creates a new document, but must rejoin with the same identity
      // before opening document sockets. Never restore a name for another room.
      if (resumeNameKey && !pendingNameRef.current) {
        let savedName: string | null = null
        try {
          savedName = sessionStorage.getItem(resumeNameKey)
        } catch {
          // Storage may be disabled; the manual join flow remains available.
        }

        if (savedName) {
          const ownerToken = readOwnerToken(roomId)
          pendingNameRef.current = savedName
          setPendingName(savedName)
          setJoinStatus('joining')
          joinStatusRef.current = 'joining'
          conn.join(savedName, ownerToken)
        }
      }
      wsCleanup = () => {
        conn.destroy()
        if (connRef.current === conn) {
          connRef.current = null
        }
      }
    }

    return () => {
      if (pendingRemoteCursorTimerRef.current !== null) {
        window.clearTimeout(pendingRemoteCursorTimerRef.current)
        pendingRemoteCursorTimerRef.current = null
      }
      awareness.off('change', handleAwarenessChange)
      awareness.off('change', handleRemoteCursorChange)
      metaMap.unobserve(applySyncedPairLanguage)
      window.clearInterval(inactivitySweepTimer)

      const editor = editorRef.current
      if (editor && typeof editor.deltaDecorations === 'function') {
        editor.deltaDecorations(remoteCursorDecorationsRef.current, [])
      }
      if (editor && typeof editor.removeContentWidget === 'function') {
        remoteCursorWidgetsRef.current.forEach((w) => editor.removeContentWidget(w.widget))
      }
      remoteCursorWidgetsRef.current.clear()

      remoteCursorDecorationsRef.current = []
      authorDocRef.current = null
      authorHoverDisposablesRef.current.forEach((d) => d.dispose())
      authorHoverDisposablesRef.current = []
      authorDecorationsRef.current = []
      setActivePresence([])

      wsCleanup?.()

      bindingRef.current?.destroy()
      bindingRef.current = null
      moduleBindingsRef.current.forEach(({ binding, model }) => {
        binding.destroy()
        if (typeof model.isDisposed === 'function' ? !model.isDisposed() : true) {
          model.dispose()
        }
      })
      moduleBindingsRef.current.clear()
      moduleViewStatesRef.current.clear()
      currentBoundModuleIdRef.current = null

      awareness.destroy()

      if (awarenessInstanceRef.current === awareness) {
        awarenessInstanceRef.current = null
      }

      if (externalAwarenessRef && externalAwarenessRef.current === awareness) {
        externalAwarenessRef.current = null
      }

      if (
        typeof window !== 'undefined' &&
        (window as unknown as { awareness?: Awareness }).awareness === awareness
      ) {
        delete (window as unknown as { awareness?: Awareness }).awareness
      }
    }
  }, [roomId, isInvalidRoomId, docRef, externalAwarenessRef, propDocId, moduleDocs, resolveDocId, wsOptions, showRunResult, applyRole, resumeNameKey, updateActivePresence, retryNonce])

  // Keep presence updated in awareness whenever displayName and userColor are set or change
  useEffect(() => {
    const awareness = awarenessInstanceRef.current
    if (awareness && displayName && userColor && joinStatus === 'joined') {
      setUserAwareness(awareness, {
        name: displayName,
        color: userColor,
        member_id: myMemberIdRef.current ?? undefined,
      })
    }
  }, [displayName, userColor, joinStatus])

  function handleDisplayNameAccepted(name: string) {
    if (joinStatus === 'joining') return
    setPendingName(name)
    pendingNameRef.current = name
    setEdgeKind(null)
    setServerError(null)
    setDocError(null)
    setJoinStatus('joining')
    joinStatusRef.current = 'joining'

    connRef.current?.join(name, roomId ? readOwnerToken(roomId) : undefined)
  }

  // Host credentials for a REST call, or null if this browser has no session or owner token.
  const getHostContext = useCallback((): HostCallContext | null => {
    if (!roomId) return null
    const sessionId = sessionIdRef.current
    const ownerToken = readOwnerToken(roomId)
    if (!sessionId || !ownerToken) return null
    return { roomId, sessionId, ownerToken, fetchFn: wsOptions?.fetchFn }
  }, [roomId, wsOptions?.fetchFn])

  // Keep the removed-members list (the re-admit UI) current for the Host, also after a refresh.
  useEffect(() => {
    if (!isHost) return // the list is only rendered for the Host
    const ctx = getHostContext()
    if (!ctx) return // credentials not stored yet (host-granted reloads this)
    let cancelled = false
    void listBlockedMembers(ctx).then((result) => {
      if (cancelled) return
      if (result.ok) setBlocked(result.data)
      else setHostActionError(result.error)
    })
    return () => {
      cancelled = true
    }
  }, [isHost, getHostContext, hostDataVersion])

  useEffect(() => {
    if (!isHost || roomMode?.mode !== 'pair' || joinStatus !== 'joined' || reconnecting) return
    const ctx = getHostContext()
    if (!ctx) return
    let cancelled = false
    void listEditRequests(ctx).then((res) => {
      if (cancelled) return
      if (res.ok) setPendingEditRequests(res.data)
    })
    return () => {
      cancelled = true
    }
  }, [isHost, roomMode?.mode, joinStatus, reconnecting, getHostContext])

  function handleRequestEditAccess() {
    if (editRequestPendingRef.current) return
    setEditRequestError(null)
    setEditRequestStatusMessage(null)
    const sent = connRef.current?.requestEditAccess()
    if (sent) {
      editRequestPendingRef.current = true
      setEditRequestPending(true)
    } else {
      setEditRequestError('Not connected to the room. Please try again.')
    }
  }

  async function handleRespondEditRequest(memberId: string, approve: boolean) {
    const ctx = getHostContext()
    if (!ctx) {
      setEditRequestError('Missing Host credentials. Please rejoin the room.')
      return
    }
    setRespondingEditRequestFor(memberId)
    setEditRequestError(null)
    const res = approve
      ? await approveEditRequest(ctx, memberId)
      : await declineEditRequest(ctx, memberId)
    setRespondingEditRequestFor(null)
    if (res.ok) {
      setPendingEditRequests((prev) => prev.filter((item) => item.member_id !== memberId))
    } else {
      setEditRequestError(res.error)
    }
  }

  async function handleToggleAuditLog() {
    const nextOpen = !auditLogOpen
    setAuditLogOpen(nextOpen)
    if (!nextOpen) return
    await loadAuditLog()
  }

  // Fetch the full log and merge it with entries that already arrived live. Opening the
  // Log tab always calls this, so a failed or stale first load is retried.
  async function loadAuditLog() {
    if (!roomId) return
    const sessionId = sessionIdRef.current ?? wsOptions?.sessionId ?? getCollabSessionId()
    setAuditLogLoading(true)
    setAuditLogError(null)
    const res = await fetchAuditLog({
      roomId,
      sessionId,
      fetchFn: wsOptions?.fetchFn,
    })
    setAuditLogLoading(false)
    if (res.ok) {
      setAuditEntries((prev) => {
        const seen = new Set<string>()
        const merged: AuditLogEntry[] = []
        for (const entry of [...res.entries, ...prev]) {
          if (!seen.has(entry.id)) {
            seen.add(entry.id)
            merged.push(entry)
          }
        }
        merged.sort((a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp))
        return merged
      })
    } else {
      setAuditLogError(res.error)
    }
  }

  async function runHostAction<T>(
    key: string,
    call: (ctx: HostCallContext) => Promise<HostApiResult<T>>,
    onSuccess?: (data: T) => void,
  ) {
    if (!isHost) return
    setHostActionError(null)
    setBusyHostAction(key)
    try {
      const ctx = getHostContext()
      if (!ctx) {
        setHostActionError('Missing Host credentials. Please rejoin the room.')
        return
      }
      const result = await call(ctx)
      if (!result.ok) {
        setHostActionError(result.error)
        return
      }
      onSuccess?.(result.data)
    } finally {
      setBusyHostAction(null)
    }
  }

  function handleRemove(member: RosterMember) {
    if (member.member_id === myMemberIdRef.current) return
    // The roster follows from the server; the blocked list is reloaded for the re-admit UI.
    void runHostAction(`remove:${member.member_id}`, (ctx) => removeMember(ctx, member.member_id), () =>
      setHostDataVersion((v) => v + 1),
    )
  }

  function handleReadmit(entry: BlockedMember) {
    void runHostAction(`readmit:${entry.member_id}`, (ctx) => readmitMember(ctx, entry.member_id), () =>
      setHostDataVersion((v) => v + 1),
    )
  }

  function handleMakeHost(member: RosterMember) {
    if (member.member_id === myMemberIdRef.current) return
    if (member.role.toLowerCase() !== 'participant') return
    if (!window.confirm(`Make ${member.display_name} the Host? You will lose the Host controls.`)) return
    // No role change here: the new roster says who is Host, and this browser drops its token then.
    void runHostAction(`make-host:${member.member_id}`, (ctx) => makeHost(ctx, member.member_id))
  }

  function handleRegenerateLink() {
    if (!roomId) return
    if (
      !window.confirm(
        'Regenerate the room link? The old link stops working for everyone, and you will have to share the new link yourself.',
      )
    ) {
      return
    }
    void runHostAction('regenerate', (ctx) => regenerateLink(ctx), ({ room_id: newRoomId }) => {
      // The Host keeps the same owner token; only the room id changes (V2.18). Carry the token and
      // the name over, then open the new link, so this tab returns with the same member_id.
      const token = readOwnerToken(roomId)
      if (token) writeOwnerToken(newRoomId, token)
      dropOwnerToken(roomId)
      if (displayName && sessionIdRef.current) {
        try {
          sessionStorage.setItem(`collab_room_name:${newRoomId}:${sessionIdRef.current}`, displayName)
        } catch {
          // Storage disabled: the Host is asked for the name again on the new link.
        }
      }
      regeneratingRef.current = true
      navigate(`/room/${encodeURIComponent(newRoomId)}`)
    })
  }

  async function handleMakeObserver(member: RosterMember) {
    if (!roomId || role?.toLowerCase() !== 'host') return
    if (member.member_id === myMemberIdRef.current) return
    if (member.role.toLowerCase() === 'observer') return

    setRoleChangeError(null)
    setChangingRoleFor(member.member_id)

    try {
      const ownerToken = localStorage.getItem(ownerTokenKey(roomId))
      const sessionId = sessionIdRef.current

      if (!ownerToken || !sessionId) {
        setRoleChangeError('Missing Host credentials. Please rejoin the room.')
        return
      }

      const fetchFn = wsOptions?.fetchFn ?? fetch
      const response = await fetchFn(
        `${config.platformApiUrl}/v1/rooms/${encodeURIComponent(roomId)}/members/${encodeURIComponent(member.member_id)}`,
        {
          method: 'PATCH',
          headers: {
            'Content-Type': 'application/json',
            'X-Session-Id': sessionId,
            'X-Owner-Token': ownerToken,
          },
          body: JSON.stringify({ role: 'observer' }),
        },
      )

      if (!response.ok) {
        let errorMessage = `Could not change role (HTTP ${response.status}).`

        try {
          const errorBody = await response.json() as { code?: string; message?: string }
          errorMessage = errorBody.message || errorBody.code || errorMessage
        } catch {
          // Keep the HTTP status message when the response has no JSON body.
        }

        setRoleChangeError(errorMessage)
      }
    } catch {
      setRoleChangeError('Could not connect to the room server. Please try again.')
    } finally {
      setChangingRoleFor(null)
    }
  }

  /**
   * A Host-only run-permission request (US-60, V2.20). Returns an error text, or null on
   * success; the change itself comes back to every client as a new `roster`.
   */
  async function sendRunPermissionRequest(path: string, body: Record<string, boolean>): Promise<string | null> {
    if (!roomId || !isHost) return 'Only the Host can change who can run.'
    try {
      const ownerToken = localStorage.getItem(ownerTokenKey(roomId))
      const sessionId = sessionIdRef.current
      if (!ownerToken || !sessionId) {
        return 'Missing Host credentials. Please rejoin the room.'
      }
      const fetchFn = wsOptions?.fetchFn ?? fetch
      const response = await fetchFn(`${config.platformApiUrl}/v1/rooms/${encodeURIComponent(roomId)}${path}`, {
        method: 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'X-Session-Id': sessionId,
          'X-Owner-Token': ownerToken,
        },
        body: JSON.stringify(body),
      })
      if (response.ok) return null
      let message = `Could not change run permission (HTTP ${response.status}).`
      try {
        const errorBody = (await response.json()) as { error?: { message?: string; code?: string } }
        message = errorBody.error?.message || errorBody.error?.code || message
      } catch {
        // Keep the HTTP status message when the response has no JSON body.
      }
      return message
    } catch {
      return 'Could not connect to the room server. Please try again.'
    }
  }

  async function handleToggleMemberRun(member: RosterMember, allow: boolean) {
    setRunControlError(null)
    setChangingRunFor(member.member_id)
    try {
      const error = await sendRunPermissionRequest(
        `/members/${encodeURIComponent(member.member_id)}/run-permission`,
        { can_run: allow },
      )
      if (error) setRunControlError(error)
    } finally {
      setChangingRunFor(null)
    }
  }

  async function handleToggleAiSwitch(next: boolean) {
    if (!isHost) return
    setAiSwitchError(null)
    setChangingAiSwitch(true)
    try {
      const ctx = getHostContext()
      if (!ctx) {
        setAiSwitchError('Missing Host credentials. Please rejoin the room.')
        return
      }
      const result = await setAiSwitch(ctx, next)
      if (result.ok) {
        // REST response is authoritative, as is the room-state control message.
        setRoomAiEnabled(result.data.ai_enabled)
      } else {
        setAiSwitchError(result.error)
      }
    } finally {
      setChangingAiSwitch(false)
    }
  }

  async function handleToggleHostOnly(next: boolean) {
    setRunControlError(null)
    setChangingHostOnly(true)
    try {
      const error = await sendRunPermissionRequest('/run-policy', { host_only_run: next })
      if (error) setRunControlError(error)
    } finally {
      setChangingHostOnly(false)
    }
  }

  async function handleToggleEditAccess(member: RosterMember, allow: boolean) {
    if (!roomId || !isHost) return
    setEditAccessError(null)
    setChangingEditFor(member.member_id)
    try {
      const ctx = getHostContext()
      if (!ctx) {
        setEditAccessError('Missing Host credentials. Please rejoin the room.')
        return
      }
      const result = await setEditAccess(ctx, member.member_id, allow)
      if (!result.ok) {
        setEditAccessError(result.error)
      }
    } finally {
      setChangingEditFor(null)
    }
  }

  useEffect(() => {
    if (roomMode?.mode === 'open' && editorRef.current) {
      scheduleRemoteCursorLabels()
    }
  }, [activeModuleId, roomMode?.mode, scheduleRemoteCursorLabels, workspaceModules])

  const handleSelectModule = useCallback(
    (moduleId: string) => {
      setDocError(null)
      setActiveModuleId(moduleId)
      activeModuleIdRef.current = moduleId
      const targetDoc = getModuleDoc(moduleId)
      bindEditorToDoc(targetDoc, moduleId)
      connRef.current?.switchDoc?.(moduleId, targetDoc)
    },
    [getModuleDoc, bindEditorToDoc],
  )

  const handleCreateModule = useCallback(
    async (name: string) => {
      if (!roomId) return
      const validation = validateModuleName(name, workspaceLanguage)
      if (!validation.valid) {
        setWorkspaceError(validation.error ?? 'Invalid module name.')
        return
      }
      setWorkspaceError(null)
      setIsCreatingModule(true)
      const token = readOwnerToken(roomId)
      const currentSessionId = sessionIdRef.current ?? wsOptions?.sessionId ?? getCollabSessionId()
      const syncBase = wsOptions?.syncWsUrl
        ? wsOptions.syncWsUrl.replace(/^ws/, 'http').replace(/\/ws\/rooms.*$/, '')
        : undefined
      const res = await createModule(
        {
          roomId,
          sessionId: currentSessionId,
          ownerToken: token,
          baseUrl: syncBase,
          fetchFn: wsOptions?.fetchFn,
        },
        name,
      )
      setIsCreatingModule(false)
      if (!res.ok) {
        setWorkspaceError(res.error)
      } else {
        setWorkspaceModules((prev) => {
          if (prev.some((m) => m.module_id === res.data.module_id)) return prev
          return [...prev, res.data]
        })
        if (!activeModuleIdRef.current && !res.data.pending) {
          setDocError(null)
          setActiveModuleId(res.data.module_id)
          activeModuleIdRef.current = res.data.module_id
          const targetDoc = getModuleDoc(res.data.module_id)
          bindEditorToDoc(targetDoc, res.data.module_id)
          connRef.current?.switchDoc?.(res.data.module_id, targetDoc)
        }
      }
    },
    [roomId, workspaceLanguage, wsOptions?.fetchFn, wsOptions?.syncWsUrl, getModuleDoc, bindEditorToDoc],
  )

  const handleSaveModule = useCallback(
    async (moduleId: string) => {
      if (!roomId) return
      setWorkspaceError(null)
      setSavingModuleId(moduleId)
      const currentSessionId =
        sessionIdRef.current ?? wsOptions?.sessionId ?? getCollabSessionId()
      const syncBase = wsOptions?.syncWsUrl
        ? wsOptions.syncWsUrl.replace(/^ws/, 'http').replace(/\/ws\/rooms.*$/, '')
        : undefined
      const text = getModuleDoc(moduleId).getText('monaco').toString()
      const res = await saveModule(
        {
          roomId,
          sessionId: currentSessionId,
          baseUrl: syncBase,
          fetchFn: wsOptions?.fetchFn,
        },
        moduleId,
        text,
      )
      setSavingModuleId(null)
      if (res.ok) {
        setWorkspaceModules((prev) =>
          prev.map((m) => (m.module_id === moduleId ? { ...m, ...res.data } : m)),
        )
      } else {
        setWorkspaceError(res.error)
      }
    },
    [roomId, wsOptions, getModuleDoc],
  )

  // Ctrl+S / Cmd+S saves the open module (Open mode only), like the Save button. The browser's own
  // "Save page" dialog is suppressed in Open mode even when there is nothing to save, so a habitual
  // Ctrl+S never pops it up in the middle of a session. Read through a ref so the listener is
  // attached once and always sees the current module, permissions and saving state.
  const saveShortcutRef = useRef<{ active: boolean; moduleId: string | null }>({
    active: false,
    moduleId: null,
  })
  const saveShortcutHandlerRef = useRef(handleSaveModule)
  useEffect(() => {
    saveShortcutHandlerRef.current = handleSaveModule
    saveShortcutRef.current = {
      active: joinStatus === 'joined' && roomMode?.mode === 'open',
      moduleId:
        !isObserver &&
          isModuleWriter &&
          activeModule &&
          !activeModule.pending &&
          activeModule.dirty &&
          savingModuleId === null
          ? activeModule.module_id
          : null,
    }
  }, [handleSaveModule, joinStatus, roomMode?.mode, isObserver, isModuleWriter, activeModule, savingModuleId])
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return
      if (event.key?.toLowerCase() !== 's' && event.code !== 'KeyS') return
      const { active, moduleId } = saveShortcutRef.current
      if (!active) return
      event.preventDefault()
      if (event.repeat || !moduleId) return
      void saveShortcutHandlerRef.current(moduleId)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  const handleRequestModule = useCallback(
    async (name: string) => {
      if (!roomId) return
      const validation = validateModuleName(name, workspaceLanguage)
      if (!validation.valid) {
        setWorkspaceError(validation.error ?? 'Invalid module name.')
        return
      }
      setWorkspaceError(null)
      setIsCreatingModule(true)
      const currentSessionId = sessionIdRef.current ?? wsOptions?.sessionId ?? getCollabSessionId()
      const syncBase = wsOptions?.syncWsUrl
        ? wsOptions.syncWsUrl.replace(/^ws/, 'http').replace(/\/ws\/rooms.*$/, '')
        : undefined
      const res = await requestModule(
        {
          roomId,
          sessionId: currentSessionId,
          baseUrl: syncBase,
          fetchFn: wsOptions?.fetchFn,
        },
        name,
      )
      setIsCreatingModule(false)
      if (!res.ok) {
        setWorkspaceError(res.error)
      } else {
        setWorkspaceModules((prev) => {
          if (prev.some((m) => m.module_id === res.data.module_id)) return prev
          return [...prev, res.data]
        })
      }
    },
    [roomId, workspaceLanguage, wsOptions?.fetchFn, wsOptions?.syncWsUrl],
  )

  const handleApproveModule = useCallback(
    async (moduleId: string, ownerMemberId?: string) => {
      if (!roomId) return
      setWorkspaceError(null)
      const token = readOwnerToken(roomId)
      const currentSessionId = sessionIdRef.current ?? wsOptions?.sessionId ?? getCollabSessionId()
      const syncBase = wsOptions?.syncWsUrl
        ? wsOptions.syncWsUrl.replace(/^ws/, 'http').replace(/\/ws\/rooms.*$/, '')
        : undefined
      const res = await approveModule(
        {
          roomId,
          sessionId: currentSessionId,
          ownerToken: token,
          baseUrl: syncBase,
          fetchFn: wsOptions?.fetchFn,
        },
        moduleId,
        ownerMemberId,
      )
      if (!res.ok) {
        setWorkspaceError(res.error)
      } else {
        setWorkspaceModules((prev) => {
          const idx = prev.findIndex((m) => m.module_id === moduleId)
          if (idx >= 0) {
            const copy = [...prev]
            copy[idx] = res.data
            return copy
          }
          return [...prev, res.data]
        })
      }
    },
    [roomId, wsOptions?.fetchFn, wsOptions?.syncWsUrl],
  )

  const handleDeclineModule = useCallback(
    async (moduleId: string) => {
      if (!roomId) return
      setWorkspaceError(null)
      const token = readOwnerToken(roomId)
      const currentSessionId = sessionIdRef.current ?? wsOptions?.sessionId ?? getCollabSessionId()
      const syncBase = wsOptions?.syncWsUrl
        ? wsOptions.syncWsUrl.replace(/^ws/, 'http').replace(/\/ws\/rooms.*$/, '')
        : undefined
      const res = await declineModule(
        {
          roomId,
          sessionId: currentSessionId,
          ownerToken: token,
          baseUrl: syncBase,
          fetchFn: wsOptions?.fetchFn,
        },
        moduleId,
      )
      if (!res.ok) {
        setWorkspaceError(res.error)
      } else {
        setWorkspaceModules((prev) => prev.filter((m) => m.module_id !== moduleId))
      }
    },
    [roomId, wsOptions?.fetchFn, wsOptions?.syncWsUrl],
  )

  const handleGrantWriteAccess = useCallback(
    async (moduleId: string, memberId: string) => {
      if (!roomId) return
      setWorkspaceError(null)
      const token = readOwnerToken(roomId)
      const currentSessionId = sessionIdRef.current ?? wsOptions?.sessionId ?? getCollabSessionId()
      const syncBase = wsOptions?.syncWsUrl
        ? wsOptions.syncWsUrl.replace(/^ws/, 'http').replace(/\/ws\/rooms.*$/, '')
        : undefined
      const res = await grantWriteAccess(
        {
          roomId,
          sessionId: currentSessionId,
          ownerToken: token,
          baseUrl: syncBase,
          fetchFn: wsOptions?.fetchFn,
        },
        moduleId,
        memberId,
      )
      if (!res.ok) {
        setWorkspaceError(res.error)
      } else {
        setWorkspaceModules((prev) => {
          const idx = prev.findIndex((m) => m.module_id === moduleId)
          if (idx >= 0) {
            const copy = [...prev]
            copy[idx] = res.data
            return copy
          }
          return [...prev, res.data]
        })
      }
    },
    [roomId, wsOptions?.fetchFn, wsOptions?.syncWsUrl],
  )

  const handleRevokeWriteAccess = useCallback(
    async (moduleId: string, memberId: string) => {
      if (!roomId) return
      setWorkspaceError(null)
      const token = readOwnerToken(roomId)
      const currentSessionId = sessionIdRef.current ?? wsOptions?.sessionId ?? getCollabSessionId()
      const syncBase = wsOptions?.syncWsUrl
        ? wsOptions.syncWsUrl.replace(/^ws/, 'http').replace(/\/ws\/rooms.*$/, '')
        : undefined
      const res = await revokeWriteAccess(
        {
          roomId,
          sessionId: currentSessionId,
          ownerToken: token,
          baseUrl: syncBase,
          fetchFn: wsOptions?.fetchFn,
        },
        moduleId,
        memberId,
      )
      if (!res.ok) {
        setWorkspaceError(res.error)
      } else {
        setWorkspaceModules((prev) => {
          const idx = prev.findIndex((m) => m.module_id === moduleId)
          if (idx >= 0) {
            const copy = [...prev]
            copy[idx] = res.data
            return copy
          }
          return [...prev, res.data]
        })
      }
    },
    [roomId, wsOptions?.fetchFn, wsOptions?.syncWsUrl],
  )

  const handleToggleRunnable = useCallback(
    async (moduleId: string, runnable: boolean) => {
      if (!roomId) return
      setWorkspaceError(null)
      const currentSessionId = sessionIdRef.current ?? wsOptions?.sessionId ?? getCollabSessionId()
      const syncBase = wsOptions?.syncWsUrl
        ? wsOptions.syncWsUrl.replace(/^ws/, 'http').replace(/\/ws\/rooms.*$/, '')
        : undefined
      const res = await setModuleRunnable(
        {
          roomId,
          sessionId: currentSessionId,
          baseUrl: syncBase,
          fetchFn: wsOptions?.fetchFn,
        },
        moduleId,
        runnable,
      )
      if (!res.ok) {
        setWorkspaceError(res.error)
      } else {
        setWorkspaceModules((prev) => {
          const idx = prev.findIndex((m) => m.module_id === moduleId)
          if (idx >= 0) {
            const copy = [...prev]
            copy[idx] = res.data
            return copy
          }
          return [...prev, res.data]
        })
      }
    },
    [roomId, wsOptions?.fetchFn, wsOptions?.syncWsUrl],
  )

  const handleSetEntry = useCallback(
    async (moduleId: string) => {
      if (!roomId) return
      setWorkspaceError(null)
      const token = readOwnerToken(roomId)
      const currentSessionId = sessionIdRef.current ?? wsOptions?.sessionId ?? getCollabSessionId()
      const syncBase = wsOptions?.syncWsUrl
        ? wsOptions.syncWsUrl.replace(/^ws/, 'http').replace(/\/ws\/rooms.*$/, '')
        : undefined
      const res = await setModuleEntry(
        {
          roomId,
          sessionId: currentSessionId,
          ownerToken: token,
          baseUrl: syncBase,
          fetchFn: wsOptions?.fetchFn,
        },
        moduleId,
        true,
      )
      if (!res.ok) {
        setWorkspaceError(res.error)
      } else {
        setWorkspaceModules((prev) =>
          prev.map((m) => {
            if (m.module_id === moduleId) {
              return res.data
            }
            if (m.is_entry) {
              return { ...m, is_entry: false }
            }
            return m
          }),
        )
      }
    },
    [roomId, wsOptions?.fetchFn, wsOptions?.syncWsUrl],
  )

  const getModuleManageContext = useCallback(() => {
    const currentSessionId = sessionIdRef.current ?? wsOptions?.sessionId ?? getCollabSessionId()
    const syncBase = wsOptions?.syncWsUrl
      ? wsOptions.syncWsUrl.replace(/^ws/, 'http').replace(/\/ws\/rooms.*$/, '')
      : undefined
    return {
      roomId: roomId || '',
      sessionId: currentSessionId,
      baseUrl: syncBase,
      fetchFn: wsOptions?.fetchFn,
    }
  }, [roomId, wsOptions])

  const upsertWorkspaceModule = useCallback((updated: WorkspaceModule) => {
    setWorkspaceModules((prev) => {
      const idx = prev.findIndex((m) => m.module_id === updated.module_id)
      if (idx >= 0) {
        const copy = [...prev]
        copy[idx] = updated
        return copy
      }
      return [...prev, updated]
    })
  }, [])

  const isProtectedDefaultMain = useCallback(
    (moduleId: string) => {
      const mod = workspaceModulesRef.current.find((m) => m.module_id === moduleId)
      return Boolean(mod && mod.name === getEntryFileName(workspaceLanguage ?? currentLanguageRef.current))
    },
    [workspaceLanguage],
  )

  const handleRenameModule = useCallback(
    async (moduleId: string, newName: string): Promise<boolean> => {
      if (!roomId) return false
      if (isProtectedDefaultMain(moduleId)) {
        setWorkspaceError('Default main module cannot be renamed.')
        return false
      }
      setWorkspaceError(null)
      const res = await renameModule(getModuleManageContext(), moduleId, newName)
      if (!res.ok) {
        setWorkspaceError(res.error)
        return false
      }
      upsertWorkspaceModule(res.data)
      return true
    },
    [getModuleManageContext, isProtectedDefaultMain, roomId, upsertWorkspaceModule],
  )

  const handleDeleteModule = useCallback(
    async (moduleId: string): Promise<boolean> => {
      if (!roomId) return false
      if (isProtectedDefaultMain(moduleId)) {
        setWorkspaceError('Default main module cannot be deleted.')
        return false
      }
      setWorkspaceError(null)
      const res = await deleteModule(getModuleManageContext(), moduleId)
      if (!res.ok) {
        setWorkspaceError(res.error)
        return false
      }
      const remaining = workspaceModulesRef.current.filter((m) => m.module_id !== moduleId)
      setWorkspaceModules(remaining)
      if (activeModuleIdRef.current === moduleId) {
        const next = remaining.find((m) => !m.pending)?.module_id ?? null
        setActiveModuleId(next)
        activeModuleIdRef.current = next
        if (next) {
          const targetDoc = getModuleDoc(next)
          bindEditorToDoc(targetDoc, next)
          connRef.current?.switchDoc?.(next, targetDoc)
        }
      }
      cleanupModuleEditorState(moduleId)
      return true
    },
    [bindEditorToDoc, cleanupModuleEditorState, getModuleDoc, getModuleManageContext, isProtectedDefaultMain, roomId],
  )

  const handleTransferModule = useCallback(
    async (moduleId: string, toMemberId: string): Promise<boolean> => {
      if (!roomId) return false
      setWorkspaceError(null)
      const res = await transferModule(getModuleManageContext(), moduleId, toMemberId)
      if (!res.ok) {
        setWorkspaceError(res.error)
        return false
      }
      upsertWorkspaceModule(res.data)
      return true
    },
    [getModuleManageContext, roomId, upsertWorkspaceModule],
  )

  // A run-result frame can carry a stale or untrusted display_name. Only the
  // server roster's member_id -> display_name mapping may label the runner.
  const runnerMember = runOutput?.runner?.member_id
    ? roster.find((member) => member.member_id === runOutput.runner?.member_id)
    : undefined
  const displayRunOutput = runOutput
    ? {
      ...runOutput,
      runner: runOutput.runner
        ? { ...runOutput.runner, display_name: runnerMember?.display_name }
        : undefined,
    }
    : null

  const [isExporting, setIsExporting] = useState(false)
  const [exportError, setExportError] = useState<string | null>(null)
  const [runHistory, setRunHistory] = useState<Array<{
    id: string
    who: string
    ok: boolean
    time: string
    detail: string
    ms?: number
  }>>([])
  const [githubSession, setGithubSession] = useState<GitHubSessionState>({
    authenticated: false,
    github_username: null,
    avatar_url: null,
  })
  const [importModalOpen, setImportModalOpen] = useState(false)
  const [importModalKey, setImportModalKey] = useState(0)
  const [importHasExistingText, setImportHasExistingText] = useState(false)
  const [importBusy, setImportBusy] = useState(false)
  const [importError, setImportError] = useState<string | null>(null)

  const canImportCode = !isObserver && !isEditorReadOnly

  useEffect(() => {
    if (joinStatus !== 'joined') return
    let cancelled = false
    const sessionFetch = wsOptions?.githubFetchFn ?? fetch
    void fetchGitHubSession({
      syncWsUrl: wsOptions?.syncWsUrl,
      fetchFn: sessionFetch,
    }).then((res) => {
      if (!cancelled && res.ok) {
        setGithubSession(res.data)
      }
    })
    return () => {
      cancelled = true
    }
  }, [joinStatus, wsOptions?.githubFetchFn, wsOptions?.syncWsUrl])

  const handleOpenImportModal = () => {
    const targetDoc = getActiveDoc() ?? docRef.current
    setImportHasExistingText((targetDoc?.getText('monaco').toString() ?? '').trim().length > 0)
    setImportError(null)
    setImportModalKey((k) => k + 1)
    setImportModalOpen(true)
  }

  const handleSubmitGitHubImport = useCallback(
    async (payload: GitHubImportSubmitPayload) => {
      const sessionId = sessionIdRef.current
      if (!roomId || !sessionId || !canImportCode) {
        setImportError('You do not have permission to import into this editor.')
        return
      }
      setImportError(null)
      setImportBusy(true)
      try {
        const res = await importGitHubFile(
          {
            roomId,
            sessionId,
            url: payload.url,
            owner: payload.owner,
            repo: payload.repo,
            path: payload.path,
            ref: payload.ref,
            moduleId: roomMode?.mode === 'open' ? activeModuleIdRef.current ?? undefined : undefined,
          },
          {
            syncWsUrl: wsOptions?.syncWsUrl,
            fetchFn: wsOptions?.githubFetchFn ?? wsOptions?.fetchFn,
          },
        )
        if (!res.ok) {
          setImportError(res.error)
          return
        }
        const targetDoc = getActiveDoc() ?? docRef.current
        if (targetDoc) {
          targetDoc.transact(() => {
            const ytext = targetDoc.getText('monaco')
            if (ytext.length > 0) {
              ytext.delete(0, ytext.length)
            }
            if (res.data.content.length > 0) {
              ytext.insert(0, res.data.content)
            }
          })
        }
        setImportModalOpen(false)
      } finally {
        setImportBusy(false)
      }
    },
    [canImportCode, docRef, getActiveDoc, roomId, roomMode?.mode, wsOptions?.fetchFn, wsOptions?.githubFetchFn, wsOptions?.syncWsUrl],
  )

  const approvedWorkspaceModules = workspaceModules.filter((m) => !m.pending)
  const isOpenModeEmpty = roomMode?.mode === 'open' && approvedWorkspaceModules.length === 0

  const handleExportZip = useCallback(async () => {
    if (joinStatus !== 'joined') return
    setExportError(null)
    setIsExporting(true)
    try {
      const mode = roomMode?.mode ?? 'pair'
      const lang = workspaceLanguage ?? currentLanguage ?? 'python'

      let files: ExportZipFileEntry[] = []
      if (mode === 'pair') {
        const entryName = getEntryFileName(lang)
        const activeDoc = getActiveDoc() ?? docRef.current
        const content = activeDoc?.getText('monaco').toString() ?? ''
        files = [{ name: entryName, content }]
      } else {
        const approved = workspaceModules.filter((m) => !m.pending)
        if (approved.length === 0) {
          setIsExporting(false)
          return
        }
        files = approved.map((m) => {
          const mDoc = connRef.current?.getModuleDoc?.(m.module_id) ?? getModuleDoc(m.module_id)
          return {
            name: m.name,
            content: mDoc.getText('monaco').toString(),
          }
        })
      }

      const blob = createZipBlob(files, lang)
      triggerZipDownload(blob, EXPORT_ZIP_FILENAME)
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err)
      setExportError(msg)
    } finally {
      setIsExporting(false)
    }
  }, [
    joinStatus,
    roomMode,
    workspaceLanguage,
    currentLanguage,
    getActiveDoc,
    docRef,
    workspaceModules,
    getModuleDoc,
  ])

  const [openRunning, setOpenRunning] = useState(false)
  const [insightsOpen, setInsightsOpen] = useState(false)
  const [openRunMenuOpen, setOpenRunMenuOpen] = useState(false)
  const [openStdin, setOpenStdin] = useState('')
  const [openUntickedIds, setOpenUntickedIds] = useState<Record<string, boolean>>({})
  const [openRunError, setOpenRunError] = useState<string | null>(null)
  const [pendingApproveOwners, setPendingApproveOwners] = useState<Record<string, string>>({})
  const openRunMenuRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!openRunMenuOpen) return
    const onDown = (e: MouseEvent) => {
      if (openRunMenuRef.current && !openRunMenuRef.current.contains(e.target as Node)) setOpenRunMenuOpen(false)
    }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpenRunMenuOpen(false) }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey) }
  }, [openRunMenuOpen])

  const memberColorMap = useMemo(() => {
    const map: Record<string, string> = {}
    roster.forEach((m, idx) => {
      map[m.member_id] = activePresence.find((p) => p.member.member_id === m.member_id)?.color ?? USER_COLORS[idx % USER_COLORS.length]
    })
    return map
  }, [activePresence, roster])

  const entryWorkspaceModule = approvedWorkspaceModules.find((m) => m.is_entry)
  const nonEntryWorkspaceModules = approvedWorkspaceModules.filter((m) => !m.is_entry)
  const pendingWorkspaceModules = workspaceModules.filter((m) => m.pending)

  const handleOpenModeRun = useCallback(
    async (target: 'entry' | 'module') => {
      if (!roomId || runDisabled || openRunning) return
      let savedSource: SavedSource
      if (target === 'entry') {
        if (!entryWorkspaceModule) { setOpenRunError('Set an entry file first.'); setOpenRunMenuOpen(false); return }
        savedSource = {
          kind: 'saved',
          target: 'entry',
          module_ids: [entryWorkspaceModule.module_id, ...nonEntryWorkspaceModules.filter((m) => !openUntickedIds[m.module_id]).map((m) => m.module_id)],
        }
      } else {
        if (!activeModule || activeModule.pending) { setOpenRunError('Select a module first.'); setOpenRunMenuOpen(false); return }
        savedSource = { kind: 'saved', target: 'module', module_id: activeModule.module_id }
      }

      setOpenRunMenuOpen(false)
      setOpenRunError(null)
      setOpenRunning(true)
      try {
        const result = await executeRun({
          roomId,
          savedSource,
          language: (workspaceLanguage ?? currentLanguage ?? 'python') as SupportedLanguage,
          stdin: openStdin,
          sessionId: sessionIdRef.current ?? wsOptions?.sessionId ?? getCollabSessionId(),
          executionApiUrl: wsOptions?.executionApiUrl,
          fetchFn: wsOptions?.fetchFn,
        })
        const time = new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
        if (result.ok) {
          // showRunResult also adds the run to the history, once per request_id.
          showRunResult(result.data)
        } else {
          setOpenRunError(result.error || 'Execution failed')
          setRunHistory((prev) => [{ id: String(Date.now()), who: displayName || 'You', ok: false, time, detail: result.error || 'Execution failed' }, ...prev])
        }
      } finally {
        setOpenRunning(false)
      }
    },
    [activeModule, currentLanguage, displayName, entryWorkspaceModule, nonEntryWorkspaceModules, openRunning, openStdin, openUntickedIds, roomId, runDisabled, showRunResult, workspaceLanguage, wsOptions?.executionApiUrl, wsOptions?.fetchFn, wsOptions?.sessionId],
  )

  if (isInvalidRoomId) {
    return <RoomStatusCard kind="invalid_link" onHome={() => navigate('/')} />
  }

  if (joinStatus !== 'joined') {
    if (edgeKind) {
      return (
        <RoomStatusCard
          kind={edgeKind}
          message={serverError}
          onHome={() => navigate('/')}
          onRetry={() => {
            setEdgeKind(null)
            setServerError(null)
            setJoinStatus('prompt')
            joinStatusRef.current = 'prompt'
            setRetryNonce((n) => n + 1)
          }}
        />
      )
    }
    return (
      <DisplayNamePrompt
        onSubmit={handleDisplayNameAccepted}
        serverError={serverError}
        submitting={joinStatus === 'joining'}
        initialValue={pendingName ?? ''}
      />
    )
  }

  const isOpenMode = roomMode?.mode === 'open'
  const activeOwnerName = activeModule ? (roster.find((p) => p.member_id === activeModule.owner_member_id)?.display_name || activeModule.owner_member_id) : ''
  const activeAccessLabel = !activeModule ? '' : !isObserver && activeModule.owner_member_id === myMemberId ? 'Yours' : !isObserver && isModuleWriter ? `${activeOwnerName}'s, you can write` : `${activeOwnerName}'s, read only`
  const canRunActiveStandalone = Boolean(activeModule && !activeModule.pending && activeModule.runnable !== false && (!entryWorkspaceModule || !activeModule.is_entry))
  const firstPending = isOpenMode && isHost ? pendingWorkspaceModules[0] : undefined
  const selectedPendingOwner = firstPending ? (pendingApproveOwners[firstPending.module_id] || firstPending.owner_member_id) : ''
  const eligiblePendingOwners = firstPending ? roster.filter((p) => p.role.toLowerCase() !== 'observer') : []
  const openPassed = Boolean(displayRunOutput && !displayRunOutput.timed_out && !displayRunOutput.oom_killed && displayRunOutput.exit_code === 0)
  const openFailureModule = displayRunOutput?.failure
    ? approvedWorkspaceModules.find((m) => m.module_id === displayRunOutput.failure?.module_id || m.name === displayRunOutput.failure?.name)
    : undefined

  const runOutputNode = displayRunOutput ? (
    <RunOutputPanel
      key={displayRunOutput.request_id}
      result={displayRunOutput}
      analysisResult={analysisResults[displayRunOutput.request_id] ?? null}
      currentViewerMemberId={myMemberId ?? undefined}
      onShareRun={async () => {
        const sessionId = sessionIdRef.current
        if (!sessionId || !displayRunOutput) return
        const res = await shareRun({ executionApiUrl: wsOptions?.executionApiUrl, requestId: displayRunOutput.request_id, sessionId, fetchFn: wsOptions?.fetchFn })
        if (!res.ok) throw new Error(res.error || 'Could not share run result')
        setRunOutput((prev) => (prev && prev.request_id === displayRunOutput.request_id ? { ...prev, visibility: 'room' } : prev))
      }}
      onSaveTestCase={async (testCase) => {
        const sessionId = sessionIdRef.current
        if (!roomId || !sessionId) throw new Error('Not joined to a room')
        const response = await (wsOptions?.fetchFn ?? fetch)(
          `${config.platformApiUrl}/v1/rooms/${encodeURIComponent(roomId)}/saved-tests`,
          { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Session-Id': sessionId }, body: JSON.stringify(testCase) },
        )
        if (!response.ok) throw new Error('Could not save test case')
      }}
    />
  ) : null

  return (
    <>
      <div style={insightsOpen ? { display: 'none' } : { display: 'contents' }}>
        <PairRoomShell
          roomTitle={roomId ?? ''}
          subtitle={isOpenMode ? `Open room, ${formatLanguageLabel(workspaceLanguage ?? currentLanguage)}` : 'Pair room'}
          defaultDrawer={isOpenMode ? null : 'people'}
          onOpenInsights={() => {
            const snap = crashSnapshotRef.current
            if (snap) {
              const currentCode = getActiveDoc()?.getText('monaco').toString() ?? ''
              const currentLang = isOpenMode ? (workspaceLanguage ?? currentLanguage) : currentLanguage
              const currentRunId = runOutput?.request_id ?? null
              if (snap.code !== currentCode || snap.language !== currentLang || snap.runRequestId !== currentRunId) {
                clearTaskAnalysisResults('crash_explanation')
              }
            }
            setInsightsOpen(true)
          }}
          onLogoClick={() => navigate('/')}
          onInvite={async () => {
            if (!navigator.clipboard?.writeText) {
              throw new Error('Clipboard API unavailable')
            }
            await navigator.clipboard.writeText(window.location.href)
          }}
          onOpenLog={() => { setAuditLogOpen(true); void loadAuditLog() }}
          topActions={
            joinStatus === 'joined' && (canImportCode || (githubSession.authenticated && githubSession.github_username)) ? (
              <div className="github-auth-controls" data-testid="github-auth-controls">
                {githubSession.authenticated && githubSession.github_username && (
                  <span className="github-user-badge" data-testid="github-user-badge">
                    GitHub: @{githubSession.github_username}
                  </span>
                )}
                {canImportCode && (
                  <button
                    type="button"
                    className="github-import-open-button"
                    data-testid="github-import-button"
                    title="Import from GitHub"
                    aria-label="Import from GitHub"
                    onClick={handleOpenImportModal}
                  >
                    <svg className="cc-mobile-only" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M12 3v12" />
                      <polyline points="8 11 12 15 16 11" />
                      <path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" />
                    </svg>
                    <span className="cc-desktop-only">Import from GitHub</span>
                  </button>
                )}
              </div>
            ) : null
          }
          participants={roster.map((m) => ({ id: m.member_id, name: m.display_name, color: memberColorMap[m.member_id] }))}
          onExportZip={joinStatus === 'joined' ? () => void handleExportZip() : undefined}
          exportDisabled={isOpenModeEmpty}
          exportTitle={
            isOpenModeEmpty
              ? 'No modules to export'
              : isOpenMode
                ? 'Exports the live text as you see it now; the saved version may be older.'
                : 'Export the room file as a zip archive'
          }
          isExporting={isExporting}
          modulesPane={
            isOpenMode ? (
              <WorkspacePanel
                roomId={roomId || ''}
                isHost={isHost}
                isObserver={isObserver}
                language={workspaceLanguage}
                modules={workspaceModules}
                activeModuleId={activeModuleId}
                onSelectModule={handleSelectModule}
                onCreateModule={handleCreateModule}
                onRequestModule={handleRequestModule}
                onApproveModule={handleApproveModule}
                onDeclineModule={handleDeclineModule}
                onToggleRunnable={handleToggleRunnable}
                onSetEntry={handleSetEntry}
                onGrantWriteAccess={handleGrantWriteAccess}
                onRevokeWriteAccess={handleRevokeWriteAccess}
                onRenameModule={handleRenameModule}
                onDeleteModule={handleDeleteModule}
                onTransferModule={handleTransferModule}
                creationError={workspaceError}
                isCreating={isCreatingModule}
                roster={roster}
                myMemberId={myMemberId}
                onSaveModule={handleSaveModule}
                savingModuleId={savingModuleId}
                sidebarMode
                hidePendingPanel={isHost}
                memberColorMap={memberColorMap}
              />
            ) : undefined
          }
          modulePane={
            isOpenMode ? (
              <OpenModuleDrawer
                key={activeModule?.module_id ?? 'none'}
                module={activeModule}
                language={workspaceLanguage}
                isHost={isHost}
                isObserver={isObserver}
                myMemberId={myMemberId}
                roster={roster}
                memberColorMap={memberColorMap}
                onGrantWriteAccess={handleGrantWriteAccess}
                onRevokeWriteAccess={handleRevokeWriteAccess}
                onToggleRunnable={handleToggleRunnable}
                onSetEntry={handleSetEntry}
                onRenameModule={handleRenameModule}
                onTransferModule={handleTransferModule}
                onDeleteModule={handleDeleteModule}
                error={workspaceError}
              />
            ) : undefined
          }
          historyPane={
            runHistory.length === 0 ? (
              isOpenMode ? (
                <div style={{ padding: '10px 0', borderBottom: '1px solid var(--line)' }}>
                  <strong style={{ display: 'block' }}>No runs yet</strong>
                  <div style={{ fontSize: 13, color: 'var(--muted)' }}>Your runs will be listed here.</div>
                </div>
              ) : (
                <p style={{ margin: 0, fontSize: 13, color: 'var(--muted)' }}>No runs yet in this session.</p>
              )
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: isOpenMode ? 0 : 8 }}>
                {runHistory.map((h) => (
                  <div
                    key={h.id}
                    style={
                      isOpenMode
                        ? { padding: '10px 0', borderBottom: '1px solid var(--line)' }
                        : {
                          padding: 12,
                          borderRadius: 14,
                          background: h.ok ? 'var(--soft)' : 'var(--dangersoft)',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 4,
                        }
                    }
                  >
                    {isOpenMode ? (
                      <>
                        <strong style={{ color: h.ok ? 'var(--run)' : 'var(--danger)' }}>
                          {h.ok ? 'Passed' : 'Failed'}{h.detail ? ` — ${h.detail}` : ''}
                        </strong>
                        <div style={{ fontSize: 13, color: 'var(--muted)' }}>
                          {h.who} · {h.time}{typeof h.ms === 'number' ? ` · ${h.ms} ms` : ''}
                        </div>
                      </>
                    ) : (
                      <>
                        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12 }}>
                          <strong>{h.who}</strong>
                          <span style={{ fontWeight: 700, color: h.ok ? 'var(--run)' : 'var(--danger)' }}>
                            {h.ok ? 'Passed' : 'Failed'} · {h.time}
                          </span>
                        </div>
                        <pre className="mono" style={{ margin: 0, fontSize: 12, whiteSpace: 'pre-wrap' }}>
                          {h.detail}
                        </pre>
                      </>
                    )}
                  </div>
                ))}
              </div>
            )
          }
          bannerPane={
            isHost && roomMode?.mode === 'pair' && pendingEditRequests.length > 0 ? (
              <div className="banner" data-testid="edit-access-requests-panel">
                <span data-testid={`edit-request-${pendingEditRequests[0].member_id}`}>
                  <strong>{pendingEditRequests[0].display_name}</strong> is asking to edit.
                </span>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button
                    type="button"
                    className="btn tonal"
                    style={{ height: 34 }}
                    data-testid={`approve-edit-request-${pendingEditRequests[0].member_id}`}
                    disabled={respondingEditRequestFor === pendingEditRequests[0].member_id}
                    onClick={() => void handleRespondEditRequest(pendingEditRequests[0].member_id, true)}
                  >
                    Approve
                  </button>
                  <button
                    type="button"
                    className="btn quiet"
                    style={{ height: 34 }}
                    data-testid={`decline-edit-request-${pendingEditRequests[0].member_id}`}
                    disabled={respondingEditRequestFor === pendingEditRequests[0].member_id}
                    onClick={() => void handleRespondEditRequest(pendingEditRequests[0].member_id, false)}
                  >
                    Not now
                  </button>
                </div>
              </div>
            ) : null
          }
          codePane={
            <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', gap: 10 }}>
              {reconnecting && <RoomStatusCard kind="reconnecting" variant="banner" />}
              {docError && (
                <span
                  className="room-doc-error-badge"
                  data-testid="room-doc-error"
                  role="alert"
                  style={{ color: 'var(--danger)', fontSize: 13, fontWeight: 600 }}
                >
                  ⚠️ {docError}
                </span>
              )}
              <div className={`editor-wrap${isOpenMode ? ' open-editor-wrap' : ''}`} style={{ position: 'relative' }}>
                <div className="editor-bar">
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                    <strong className="mono" style={{ color: isOpenMode ? 'var(--text)' : '#fff' }}>
                      {isOpenMode ? activeModule?.name ?? getEntryFileName(workspaceLanguage ?? currentLanguage) : getEntryFileName(currentLanguage)}
                    </strong>
                    {isOpenMode ? (
                      activeModule && (
                        <span className="open-editor-access">
                          <span className="av sm" style={{ background: memberColorMap[activeModule.owner_member_id] || '#5740d9' }} aria-hidden="true">
                            {(activeOwnerName || '?')[0].toUpperCase()}
                          </span>
                          <span>{activeAccessLabel}</span>
                        </span>
                      )
                    ) : (
                      <select
                        aria-label="Language"
                        value={currentLanguage}
                        onChange={(e) => {
                          const nextLang = e.target.value as typeof currentLanguage
                          setCurrentLanguage(nextLang)
                          if (docRef.current && roomModeRef.current?.mode !== 'open') {
                            docRef.current.getMap<string>('room-meta').set('language', nextLang)
                          }
                        }}
                        style={{
                          background: '#2b2345',
                          color: '#fff',
                          border: '1px solid rgba(255,255,255,0.14)',
                          borderRadius: 8,
                          padding: '4px 10px',
                          fontSize: 12.5,
                        }}
                      >
                        <option value="python">Python</option>
                        <option value="cpp">C++</option>
                        <option value="c">C</option>
                        <option value="java">Java</option>
                        <option value="javascript">JavaScript</option>
                      </select>
                    )}
                    {lineLockPeer && !isEditorReadOnly && (
                      <span
                        data-testid="line-lock-indicator"
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 6,
                          padding: '2px 9px',
                          borderRadius: 999,
                          backgroundColor: 'rgba(251, 191, 36, 0.16)',
                          border: '1px solid rgba(251, 191, 36, 0.55)',
                          color: isOpenMode ? '#92400e' : '#fde68a',
                          fontSize: 12,
                          fontWeight: 600,
                        }}
                      >
                        Line {lineLockPeer.lineNumber} is being edited by {lineLockPeer.displayName} — moved to an unlocked line
                      </span>
                    )}
                    {isOpenMode && activePresence
                      .filter(({ member }) => member.member_id !== myMemberId)
                      .map(({ member, color }) => (
                        <span key={member.member_id} style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '2px 9px', borderRadius: 999, backgroundColor: `${color}24`, border: `1px solid ${color}`, color: '#f6f3ff', fontSize: 12, fontWeight: 600 }}>
                          <span style={{ width: 7, height: 7, borderRadius: '50%', backgroundColor: color }} />
                          {member.display_name}
                        </span>
                      ))}
                  </div>
                  {isOpenMode ? (
                    <div className="open-editor-actions" ref={openRunMenuRef}>
                      {activeModuleId && (
                        <span className={`room-edit-status-badge cc-visually-hidden ${!isEditorReadOnly ? 'can-edit' : 'read-only'}`} data-testid="room-edit-status-badge">
                          {!isEditorReadOnly ? 'You can edit' : 'Read only'}
                        </span>
                      )}
                      {!isObserver && isModuleWriter && activeModule && !activeModule.pending && (
                        <button
                          type="button"
                          className={`btn editor-save-pill ${activeModule.dirty ? 'is-dirty' : 'is-clean'}`}
                          data-testid="editor-save-button"
                          title="Save (Ctrl+S)"
                          disabled={!activeModule.dirty || savingModuleId === activeModule.module_id}
                          onClick={() => void handleSaveModule(activeModule.module_id)}
                        >
                          {savingModuleId === activeModule.module_id ? 'Saving...' : activeModule.dirty ? 'Save' : 'Saved'}
                        </button>
                      )}
                      <div className="open-run-split">
                        <button
                          type="button"
                          className="open-run-main"
                          data-testid="open-run-button"
                          disabled={runDisabled || openRunning || approvedWorkspaceModules.length === 0}
                          onClick={() => void handleOpenModeRun('entry')}
                        >
                          <svg width="11" height="11" viewBox="0 0 12 12" aria-hidden="true"><path d="M2 1l9 5-9 5z" fill="currentColor" /></svg>
                          <span>{openRunning ? 'Running' : 'Run'}</span>
                        </button>
                        <button
                          type="button"
                          className="open-run-caret"
                          data-testid="open-run-menu-toggle"
                          aria-label="Choose what to run"
                          aria-expanded={openRunMenuOpen}
                          disabled={runDisabled || approvedWorkspaceModules.length === 0}
                          onClick={() => setOpenRunMenuOpen((v) => !v)}
                        >
                          <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M3 5l4 4 4-4" /></svg>
                        </button>
                      </div>
                      {openRunMenuOpen && (
                        <div className="open-run-dropdown" data-testid="open-run-dropdown" role="dialog" aria-label="Run options">
                          {entryWorkspaceModule ? (
                            <>
                              <strong style={{ fontSize: 13 }}>Run <span className="mono">{entryWorkspaceModule.name}</span> with</strong>
                              {nonEntryWorkspaceModules.map((mod) => (
                                <label key={mod.module_id} className="open-run-mod-row">
                                  <input
                                    type="checkbox"
                                    checked={!openUntickedIds[mod.module_id]}
                                    onChange={() => setOpenUntickedIds((p) => ({ ...p, [mod.module_id]: !p[mod.module_id] }))}
                                  />
                                  <span className="mono" style={{ fontSize: 13.5, flex: 1 }}>{mod.name}</span>
                                </label>
                              ))}
                            </>
                          ) : (
                            <p style={{ margin: 0, fontSize: 12.5, color: 'var(--muted)' }}>No entry file set yet.</p>
                          )}
                          {canRunActiveStandalone && activeModule && (
                            <button type="button" className="btn tonal" data-testid="open-run-only-active" style={{ width: '100%', height: 36, marginTop: 8 }} disabled={openRunning} onClick={() => void handleOpenModeRun('module')}>
                              Run only {activeModule.name}
                            </button>
                          )}
                          <div className="open-run-stdin-block">
                            <label htmlFor="open-run-stdin" style={{ fontSize: 12, fontWeight: 600, color: 'var(--muted)' }}>Program input (stdin)</label>
                            <textarea id="open-run-stdin" data-testid="open-stdin-textarea" className="open-run-stdin mono" rows={2} placeholder="Optional input lines..." value={openStdin} onChange={(e) => setOpenStdin(e.target.value)} />
                          </div>
                        </div>
                      )}
                    </div>
                  ) : (
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                      {activePresence
                        .filter(({ member }) => member.member_id !== myMemberId)
                        .map(({ member, color }) => (
                          <span
                            key={member.member_id}
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 6,
                              padding: '2px 9px',
                              borderRadius: 999,
                              backgroundColor: `${color}24`,
                              border: `1px solid ${color}`,
                              color: '#f6f3ff',
                              fontSize: 12,
                              fontWeight: 600,
                            }}
                          >
                            <span style={{ width: 7, height: 7, borderRadius: '50%', backgroundColor: color }} />
                            {member.display_name}
                          </span>
                        ))}

                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, color: !isEditorReadOnly ? '#34d399' : '#a59bc2', fontWeight: 600 }}>
                        <span aria-hidden="true">●</span>
                        <span
                          className={`room-edit-status-badge ${!isEditorReadOnly ? 'can-edit' : 'read-only'}`}
                          data-testid="room-edit-status-badge"
                        >
                          {!isEditorReadOnly ? 'You can edit' : 'Read only'}
                        </span>
                      </span>
                    </div>
                  )}
                </div>
              <div className="room-editor">
                <Editor
                  height="100%"
                  theme={uiTheme === 'light' ? 'velvet-light' : 'velvet-dark'}
                  beforeMount={(monaco) => {
                    monacoRef.current = monaco
                    monaco.editor.defineTheme('velvet-dark', {
                      base: 'vs-dark',
                      inherit: true,
                      rules: [],
                      colors: {
                        'editor.background': '#161224',
                        'editorLineNumber.foreground': '#6f658f',
                        'editorLineNumber.activeForeground': '#c9bfe6',
                      },
                    });
                    monaco.editor.defineTheme('velvet-light', {
                      base: 'vs',
                      inherit: true,
                      rules: [],
                      colors: {
                        'editor.background': '#f8f5fe',
                        'editorLineNumber.foreground': '#8e84ad',
                        'editorLineNumber.activeForeground': '#171126',
                      },
                    });
                  }}
                  language={currentLanguage}
                  defaultLanguage="python"
                  defaultValue=""
                  options={{
                    readOnly: isEditorReadOnly,
                    fontFamily: "'JetBrains Mono', ui-monospace, monospace",
                    fontSize: isOpenMode ? 15 : 14,
                    lineHeight: isOpenMode ? 28 : 22,
                    fontLigatures: false,
                    minimap: { enabled: false },
                    occurrencesHighlight: 'off',
                    padding: { top: 8, bottom: 16 },
                    hover: { enabled: 'on' as const, above: false, delay: 200, sticky: false },
                    ...(isOpenMode ? { fixedOverflowWidgets: true } : {}),
                  }}
                  onMount={(editor: MonacoEditor.IStandaloneCodeEditor, monacoArg) => {
                    if (monacoArg) monacoRef.current = monacoArg
                    editorRef.current = editor
                    editor.getModel()?.setEOL?.(monacoArg?.editor?.EndOfLineSequence?.LF ?? 0)
                    editor.updateOptions({ readOnly: isEditorReadOnlyRef.current })
                    const doc = getActiveDoc()
                    bindEditorToDoc(doc)
                    if (typeof editor.onDidChangeModelContent === 'function') {
                      authorHoverDisposablesRef.current.push(editor.onDidChangeModelContent(() => scheduleRemoteCursorLabels()))
                    }
                    if (typeof editor.onDidChangeCursorSelection === 'function') {
                      authorHoverDisposablesRef.current.push(
                        editor.onDidChangeCursorSelection(() => {
                          if (!isRedirectingCursorRef.current) {
                            localLastActiveAtRef.current = Date.now()
                          }
                          evaluateLineLock()
                        }),
                      )
                    }
                    if (typeof editor.onKeyDown === 'function') {
                      authorHoverDisposablesRef.current.push(
                        editor.onKeyDown((e) => {
                          if (isEditorReadOnlyRef.current) return
                          localLastActiveAtRef.current = Date.now()
                          evaluateLineLock()
                          const model = editor.getModel()
                          const pos = typeof editor.getPosition === 'function' ? editor.getPosition() : null
                          if (!model || !pos) return
                          const keyCode = e.keyCode
                          const backspaceKey = monacoArg?.KeyCode?.Backspace ?? 1
                          const deleteKey = monacoArg?.KeyCode?.Delete ?? 20
                          const activeLockCursors = filterActiveLockCursors(
                            remoteCursorsRef.current,
                            remoteActivityStatesRef.current,
                          )

                          if (keyCode === backspaceKey && pos.column === 1 && pos.lineNumber > 1) {
                            const prevPeer = findEditingPeerOnLine(activeLockCursors, pos.lineNumber - 1)
                            if (prevPeer) {
                              e.preventDefault()
                              e.stopPropagation()
                              return
                            }
                          }

                          if (keyCode === deleteKey && pos.column === model.getLineMaxColumn(pos.lineNumber) && pos.lineNumber < model.getLineCount()) {
                            const nextPeer = findEditingPeerOnLine(activeLockCursors, pos.lineNumber + 1)
                            if (nextPeer) {
                              e.preventDefault()
                              e.stopPropagation()
                            }
                          }
                        }),
                      )
                    }
                    const monaco = monacoRef.current
                    if (!monaco?.languages?.registerHoverProvider || typeof editor.onMouseMove !== 'function' || typeof editor.onMouseLeave !== 'function') return
                    const provideHover = (model: MonacoEditor.ITextModel, position: { lineNumber: number }) => {
                      const source = authorDocRef.current
                      if (!authorsEnabledRef.current || !source || editor.getModel() !== model) return null
                      const line = model.getLineContent(position.lineNumber)
                      const tracker = ensureLineAttribution(source, () => myMemberIdRef.current)
                      const start = model.getOffsetAt({ lineNumber: position.lineNumber, column: 1 })
                      const memberId = tracker.getLineAuthor(start, line)
                      const member = rosterRef.current.find((m) => m.member_id === memberId)
                      const label = (member?.display_name ?? 'Author unknown')
                      // Escape Markdown punctuation in user-controlled display names.
                      const safeLabel = label.replace(/([\\`*_{ }[\]()#+.!|>~-])/g, '\\$1')
                      const updatedAt = tracker.getLineUpdatedAt(start, line)
                      const updatedLabel = updatedAt === null ? 'Unknown' : new Date(updatedAt).toLocaleString('en-IN', {
                        day: '2-digit', month: 'short', year: 'numeric',
                        hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true,
                      })
                      return {
                        contents: [{
                          value: '**Written by:** ' + safeLabel + '\n\n**Last updated:** ' + updatedLabel,
                          isTrusted: false,
                        }],
                        range: new monaco.Range(position.lineNumber, 1, position.lineNumber, model.getLineMaxColumn(position.lineNumber))
                      }
                    }
                    for (const language of ['python', 'cpp', 'c', 'java', 'javascript']) {
                      authorHoverDisposablesRef.current.push(monaco.languages.registerHoverProvider(language, { provideHover }))
                    }
                    authorHoverDisposablesRef.current.push(editor.onMouseMove((event) => {
                      const line = authorsEnabledRef.current ? event.target.position?.lineNumber : undefined
                      const source = authorDocRef.current
                      const model = editor.getModel()
                      const text = line && model ? model.getLineContent(line) : ''
                      const start = line && model ? model.getOffsetAt({ lineNumber: line, column: 1 }) : 0
                      const author = source && line
                        ? ensureLineAttribution(source, () => myMemberIdRef.current).getLineAuthor(start, text)
                        : null
                      const index = rosterRef.current.findIndex((m) => m.member_id === author)
                      authorDecorationsRef.current = editor.deltaDecorations(authorDecorationsRef.current, line ? [{
                        range: new monaco.Range(line, 1, line, 1),
                        options: {
                          isWholeLine: true,
                          className: 'us53-hover-line',
                          linesDecorationsClassName: index >= 0 ? 'us53-author-color-' + (index % 5) : undefined,
                        },
                      }] : [])
                    }))
                    authorHoverDisposablesRef.current.push(editor.onMouseLeave(() => {
                      authorDecorationsRef.current = editor.deltaDecorations(authorDecorationsRef.current, [])
                    }))
                  }}
                />
              </div>
              {firstPending && (
                <div className="open-pending-overlay">
                  <div role="alertdialog" aria-label="Module request" className="pending-request-toast" data-testid={`floating-pending-${firstPending.module_id}`}>
                    <span className="av" style={{ background: memberColorMap[firstPending.owner_member_id] || '#a21caf' }} aria-hidden="true">
                      {(roster.find((p) => p.member_id === firstPending.owner_member_id)?.display_name || '?')[0].toUpperCase()}
                    </span>
                    <span style={{ fontSize: 13.5 }}>
                      <strong>{roster.find((p) => p.member_id === firstPending.owner_member_id)?.display_name || firstPending.owner_member_id}</strong> wants a module <span className="mono">{firstPending.name}</span>
                    </span>
                    {eligiblePendingOwners.length > 0 && (
                      <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 13 }}>
                        Owner
                        <select
                          className="open-field"
                          style={{ height: 34, width: 'auto' }}
                          aria-label="Assign owner"
                          value={selectedPendingOwner}
                          onChange={(e) => setPendingApproveOwners((p) => ({ ...p, [firstPending.module_id]: e.target.value }))}
                        >
                          {eligiblePendingOwners.map((o) => <option key={o.member_id} value={o.member_id}>{o.display_name}</option>)}
                        </select>
                      </label>
                    )}
                    <button type="button" className="btn primary" style={{ height: 34, fontSize: 13.5, borderRadius: 10 }} data-testid={`floating-approve-${firstPending.module_id}`} onClick={() => void handleApproveModule(firstPending.module_id, selectedPendingOwner)}>
                      Approve
                    </button>
                    <button type="button" className="btn quiet" style={{ height: 34, padding: '0 10px' }} data-testid={`floating-decline-${firstPending.module_id}`} onClick={() => void handleDeclineModule(firstPending.module_id)}>
                      Not now
                    </button>
                  </div>
                </div>
              )}
            </div>
            </div>
          }
      outputPane={
        isOpenMode ? (
          <section className="open-output-card" aria-label="Console" aria-live="polite">
            <div className="open-output-head">
              <strong>Output</strong>
              {displayRunOutput ? (
                <span className={`open-output-pill ${openPassed ? 'is-pass' : 'is-fail'}`}>
                  {displayRunOutput.timed_out ? 'Timed out' : displayRunOutput.oom_killed ? 'Out of memory' : openPassed ? 'Passed, exit 0' : `Failed, exit ${displayRunOutput.exit_code}`}
                </span>
              ) : openRunError ? (
                <span className="open-output-pill is-fail">Run blocked</span>
              ) : null}
            </div>
            <div className="open-output-body">
              {runDisabledReason && <p data-testid="run-disabled-reason" role="status" style={{ margin: '0 0 8px' }}>{runDisabledReason}</p>}
              {openRunError && (/busy|too many runs|queue/i.test(openRunError) ? (
                <RoomStatusCard kind="sandbox_busy" variant="banner" message={openRunError} />
              ) : /only the host|observers cannot run|turned off/i.test(openRunError) ? (
                <RoomStatusCard kind="run_locked" variant="banner" message={openRunError} />
              ) : (
                <p className="open-run-error-banner" data-testid="open-run-error" role="alert">{openRunError}</p>
              ))}
              {openRunning ? (
                <span style={{ color: '#a9a4cc' }}>Running saved versions in a fresh container.</span>
              ) : !displayRunOutput ? (
                <span style={{ color: '#a9a4cc' }}>Runs use the last saved versions. Your result stays private until you share it.</span>
              ) : (
                <>
                  {displayRunOutput.failure?.name && (
                    <div className="open-failure-attribution">
                      <span>
                        The error is in <strong className="mono">{displayRunOutput.failure.name}</strong>
                        {(displayRunOutput.failure.last_saved_by?.display_name ?? displayRunOutput.failure.owner?.display_name)
                          ? `, owned and last saved by ${displayRunOutput.failure.last_saved_by?.display_name ?? displayRunOutput.failure.owner?.display_name}`
                          : ''}.
                      </span>
                      {openFailureModule && (
                        <button type="button" className="open-failure-jump" onClick={() => handleSelectModule(openFailureModule.module_id)}>Open it</button>
                      )}
                    </div>
                  )}
                  {runOutputNode}
                </>
              )}
            </div>
          </section>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {runDisabledReason && (
              <p data-testid="run-disabled-reason" role="status">
                {runDisabledReason}
              </p>
            )}
            <RunPanel
              roomId={roomId || ''}
              onRunComplete={(result) => {
                const time = new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
                if (result.ok) {
                  // showRunResult also adds the run to the history, once per request_id.
                  showRunResult(result.data)
                } else {
                  setRunHistory((prev) => [
                    {
                      id: String(Date.now()),
                      who: displayName || 'You',
                      ok: false,
                      time,
                      detail: result.error || 'Execution failed',
                    },
                    ...prev,
                  ])
                }
              }}
              getCode={() => getActiveDoc()?.getText('monaco').toString() ?? ''}
              initialLanguage={currentLanguage}
              onLanguageChange={(lang) => {
                setCurrentLanguage(lang)
                if (docRef.current && roomModeRef.current?.mode !== 'open') {
                  docRef.current.getMap<string>('room-meta').set('language', lang)
                }
              }}
              onStdinChange={(next) => setPairStdin(next)}
              executionApiUrl={wsOptions?.executionApiUrl}
              fetchFn={wsOptions?.fetchFn}
              disabled={runDisabled}
              disabledReason={runDisabledReason}
            >
              {runOutputNode}
            </RunPanel>
          </div>
        )
      }
      peoplePane={
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <section className="room-participants" aria-label="Room participants">
            <h3 className="cc-visually-hidden">Participants ({roster.length})</h3>
            {roster.length === 0 ? (
              <p>No participant information available.</p>
            ) : (
              <ul>
                {roster.map((member, idx) => {
                  const isSelf = member.member_id === myMemberId
                  const isMemberObserver = member.role.toLowerCase() === 'observer'
                  const isExpanded = expandedMemberId === member.member_id
                  const canShowActions = isHost && !isSelf && member.role.toLowerCase() !== 'host'
                  const presenceColor =
                    activePresence.find((p) => p.member.member_id === member.member_id)?.color ??
                    ['#2f5fe0', '#c2410c', '#0f7a55', '#7c3aed', '#db2777'][idx % 5]
                  const roleLabel = member.role.toLowerCase()

                  return (
                    <li
                      key={member.member_id}
                      data-testid={`participant-${member.member_id}`}
                      style={{
                        padding: '8px 0',
                        background: 'transparent',
                        border: 0,
                        borderRadius: 0,
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'stretch',
                        gap: 8,
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                        <span className="av" style={{ background: presenceColor }} aria-hidden="true">
                          {(member.display_name || '?')[0].toUpperCase()}
                        </span>
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div style={{ fontWeight: 600 }}>
                            {member.display_name}
                            {isSelf ? ' (you)' : ''}
                          </div>
                          <div style={{ fontSize: 13, color: 'var(--muted)', textTransform: 'capitalize' }}>
                            {roleLabel}{isMemberObserver ? ' · Read-only' : ''}
                          </div>
                        </div>

                        {canShowActions && (
                          <button
                            type="button"
                            className="participant-toggle"
                            aria-expanded={isExpanded}
                            aria-label={
                              isExpanded
                                ? `Hide actions for ${member.display_name}`
                                : `Show actions for ${member.display_name}`
                            }
                            onClick={() =>
                              setExpandedMemberId((prev) => (prev === member.member_id ? null : member.member_id))
                            }
                          >
                            {isExpanded ? '−' : '+'}
                          </button>
                        )}
                      </div>

                      {canShowActions && (
                        <div className={isExpanded ? 'participant-actions' : 'participant-actions is-collapsed'}>
                          {role?.toLowerCase() === 'host' && !isMemberObserver && (
                            <button
                              type="button"
                              className="btn quiet"
                              style={{ height: 30, fontSize: 12, padding: '0 10px' }}
                              onClick={() => void handleMakeObserver(member)}
                              disabled={changingRoleFor === member.member_id}
                            >
                              {changingRoleFor === member.member_id ? 'Changing...' : 'Make Observer'}
                            </button>
                          )}

                          {roomMode?.mode === 'pair' && !isMemberObserver && member.role.toLowerCase() === 'participant' && (
                            member.permissions?.can_edit ? (
                              <button
                                type="button"
                                className="btn tonal"
                                style={{ height: 30, fontSize: 12, padding: '0 10px' }}
                                data-testid={`toggle-edit-access-${member.member_id}`}
                                onClick={() => void handleToggleEditAccess(member, false)}
                                disabled={changingEditFor === member.member_id}
                              >
                                {changingEditFor === member.member_id ? 'Changing...' : 'Revoke Edit'}
                              </button>
                            ) : (
                              <button
                                type="button"
                                className="btn quiet"
                                style={{ height: 30, fontSize: 12, padding: '0 10px' }}
                                data-testid={`toggle-edit-access-${member.member_id}`}
                                onClick={() => void handleToggleEditAccess(member, true)}
                                disabled={changingEditFor === member.member_id}
                              >
                                {changingEditFor === member.member_id ? 'Changing...' : 'Grant Edit'}
                              </button>
                            )
                          )}

                          {!isMemberObserver && (
                            member.permissions?.run_denied_reason === 'run_revoked' ? (
                              <button
                                type="button"
                                className="btn quiet"
                                style={{ height: 30, fontSize: 12, padding: '0 10px' }}
                                data-testid={`run-on-${member.member_id}`}
                                onClick={() => void handleToggleMemberRun(member, true)}
                                disabled={changingRunFor === member.member_id}
                              >
                                {changingRunFor === member.member_id ? 'Changing...' : 'Turn on Run'}
                              </button>
                            ) : (
                              <button
                                type="button"
                                className="btn quiet"
                                style={{ height: 30, fontSize: 12, padding: '0 10px' }}
                                data-testid={`run-off-${member.member_id}`}
                                onClick={() => void handleToggleMemberRun(member, false)}
                                disabled={changingRunFor === member.member_id}
                              >
                                {changingRunFor === member.member_id ? 'Changing...' : 'Turn off Run'}
                              </button>
                            )
                          )}

                          {member.role.toLowerCase() === 'participant' && (
                            <button
                              type="button"
                              className="btn quiet"
                              style={{ height: 30, fontSize: 12, padding: '0 10px' }}
                              data-testid={`make-host-${member.member_id}`}
                              onClick={() => handleMakeHost(member)}
                              disabled={busyHostAction !== null}
                            >
                              {busyHostAction === `make-host:${member.member_id}` ? 'Changing...' : 'Make Host'}
                            </button>
                          )}

                          <button
                            type="button"
                            className="btn danger-btn"
                            style={{ height: 30, fontSize: 12, padding: '0 10px' }}
                            data-testid={`remove-${member.member_id}`}
                            onClick={() => handleRemove(member)}
                            disabled={busyHostAction !== null}
                          >
                            {busyHostAction === `remove:${member.member_id}` ? 'Removing...' : 'Remove'}
                          </button>
                        </div>
                      )}
                    </li>
                  )
                })}
              </ul>
            )}

            <div className="active-presence cc-visually-hidden" data-testid="active-presence">
              <h4>Active now ({activePresence.length})</h4>
              {activePresence.length === 0 ? (
                <p>No active collaborators.</p>
              ) : (
                <ul>
                  {activePresence.map(({ member, color }) => (
                    <li key={member.member_id} data-testid={`active-presence-${member.member_id}`}>
                      <span aria-hidden="true" className="active-presence-color" style={{ backgroundColor: color }} />
                      <span>{member.display_name}</span>
                      <span>{member.role.toLowerCase()}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            {roleChangeError && <p role="alert" data-testid="role-change-error">{roleChangeError}</p>}
            {editAccessError && <p role="alert" data-testid="edit-access-error">{editAccessError}</p>}

            {roomMode?.mode === 'pair' && role?.toLowerCase() === 'participant' && myCanEdit === false && !isHost && !isObserver && (
              <button
                type="button"
                data-testid="request-edit-access-button"
                onClick={handleRequestEditAccess}
                disabled={editRequestPending}
              >
                {editRequestPending ? 'Request sent, waiting for the Host' : 'Request edit access'}
              </button>
            )}
            {roomMode?.mode === 'pair' && editRequestStatusMessage && (
              <p role="status" data-testid="edit-request-status">{editRequestStatusMessage}</p>
            )}
            {roomMode?.mode === 'pair' && editRequestError && (
              <p role="alert" data-testid="edit-request-error">{editRequestError}</p>
            )}

            {isHost && blocked.length > 0 && (
              <div data-testid="blocked-members" aria-label="Removed members">
                <h4>Removed ({blocked.length})</h4>
                <ul>
                  {blocked.map((entry) => (
                    <li key={entry.member_id} data-testid={`blocked-${entry.member_id}`}>
                      <span>{entry.display_name}</span>
                      <button
                        type="button"
                        data-testid={`readmit-${entry.member_id}`}
                        onClick={() => handleReadmit(entry)}
                        disabled={busyHostAction !== null}
                      >
                        {busyHostAction === `readmit:${entry.member_id}` ? 'Re-admitting...' : 'Re-admit'}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </section>
        </div>
      }
      logPane={
        <>
          <button
            type="button"
            className={isOpenMode ? 'btn tonal cc-visually-hidden' : 'btn tonal'}
            data-testid="audit-log-toggle"
            onClick={() => void handleToggleAuditLog()}
          >
            {auditLogOpen ? 'Hide Audit Log' : 'Audit Log'}
          </button>
          <section className="audit-log-panel" data-testid="audit-log-panel" aria-label="Audit Log">
            {auditLogLoading && <p data-testid="audit-log-loading">Loading audit log...</p>}
            {auditLogError && <p role="alert" data-testid="audit-log-error">{auditLogError}</p>}
            {!auditLogLoading && !auditLogError && auditEntries.length === 0 && (
              <p data-testid="audit-log-empty" style={isOpenMode ? { margin: 0, color: 'var(--muted)', fontSize: 14 } : undefined}>
                No permission or role changes yet.
              </p>
            )}
            {auditEntries.length > 0 && (
              <ul className="audit-log-list" data-testid="audit-log-list">
                {auditEntries.map((entry) => (
                  <li key={entry.id} data-testid={`audit-entry-${entry.id}`}>
                    <span className="audit-log-message">{formatAuditEntry(entry)}</span>
                    <span className={`audit-log-meta${isOpenMode ? ' cc-visually-hidden' : ''}`}>
                      {' '}({entry.property}: {String(entry.old_value)} -&gt; {String(entry.new_value)})
                    </span>
                    {entry.timestamp && (
                      <time className="audit-log-time" dateTime={entry.timestamp}>
                        {' '}{formatAuditTimestamp(entry.timestamp)}
                      </time>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      }
      settingsPane={
        <div style={{ display: 'flex', flexDirection: 'column', gap: 0 }}>
          {isHost && roomAiEnabled !== null && (
            <label data-testid="host-ai-switch-label" className="setting-row">
              <div>
                <strong>AI help</strong>
                <span>Allow analyses that use AI</span>
              </div>
              <span className="cc-switch">
                <input
                  type="checkbox"
                  data-testid="host-ai-switch-toggle"
                  checked={roomAiEnabled}
                  disabled={changingAiSwitch}
                  onChange={(e) => void handleToggleAiSwitch(e.target.checked)}
                />
                <span className="cc-slider" />
              </span>
            </label>
          )}
          {aiSwitchError && <p role="alert" data-testid="ai-switch-error">{aiSwitchError}</p>}

          {isHost && (
            <label data-testid="host-only-run-label" className="setting-row">
              <div>
                <strong>Only the Host runs</strong>
                <span>Others can still read results</span>
              </div>
              <span className="cc-switch">
                <input
                  type="checkbox"
                  data-testid="host-only-run-toggle"
                  checked={hostOnlyRun}
                  disabled={changingHostOnly}
                  onChange={(e) => void handleToggleHostOnly(e.target.checked)}
                />
                <span className="cc-slider" />
              </span>
            </label>
          )}
          {!isHost && hostOnlyRun && (
            <p data-testid="host-only-run-notice">Only the Host can run code in this room right now.</p>
          )}

          {isHost && (
            <button
              type="button"
              className="btn tonal"
              style={{ marginTop: 14, width: '100%', height: 44, borderRadius: 14 }}
              data-testid="regenerate-link-button"
              onClick={handleRegenerateLink}
              disabled={busyHostAction !== null}
            >
              {busyHostAction === 'regenerate' ? 'Regenerating...' : 'Get a new room link'}
            </button>
          )}

          {/* Preserved metadata & error hooks for tests */}
          <div className={isOpenMode ? 'cc-visually-hidden' : undefined} style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 12 }}>
            {roomMode && (
              <span className="room-mode-badge" data-testid="room-mode-badge">
                {roomMode.mode === 'pair' ? 'Pair' : 'Open'}{roomMode.detail ? ` · ${roomMode.detail}` : ''}
              </span>
            )}
            {roomMode?.mode === 'pair' && roomMode.detail && (
              <span className="room-preset-badge" data-testid="room-preset-badge">
                {roomMode.detail === 'teach_interview' ? 'Teach / Interview' : roomMode.detail === 'debug_together' ? 'Debug together' : roomMode.detail}
              </span>
            )}
            {roomAiEnabled !== null && (
              <span data-testid="room-ai-status" role="status" style={{ fontSize: 12, color: 'var(--muted)' }}>
                AI {roomAiEnabled ? 'on' : 'off'}
              </span>
            )}
            {displayName && (
              <span className="room-user-badge" data-testid="room-user-badge">
                {userColor && <span className="room-user-color-dot" data-testid="room-user-color-dot" style={{ backgroundColor: userColor }} aria-hidden="true" />}
                <span>You: {displayName}</span>
              </span>
            )}
            {role?.toLowerCase() === 'host' && <span className="room-host-badge" data-testid="room-host-badge">Host</span>}
            {isObserver && <span className="room-observer-badge" data-testid="room-observer-badge">Observer</span>}
            {roomMode?.mode === 'open' && (
              <span className={`room-export-note${isOpenModeEmpty ? ' empty' : ''}`} data-testid="room-export-note">
                {isOpenModeEmpty ? 'No modules to export' : 'Exports live text; saved version may be older'}
              </span>
            )}
          </div>

          {docError && <p role="alert" data-testid="room-doc-error">{docError}</p>}
          {exportError && <p role="alert" data-testid="room-export-error">{exportError}</p>}
          {runControlError && <p role="alert" data-testid="run-control-error">{runControlError}</p>}
          {hostActionError && <p role="alert" data-testid="host-action-error">{hostActionError}</p>}
        </div>
      }
        />
    </div >
      { insightsOpen && (
        <InsightsView
          roomId={roomId || ''}
          language={isOpenMode ? (workspaceLanguage ?? currentLanguage) : currentLanguage}
          getCode={() => getActiveDoc()?.getText('monaco').toString() ?? ''}
          failingInputSource={isOpenMode ? { kind: 'saved', target: 'entry', module_ids: 'all' } : undefined}
          stdin={isOpenMode ? openStdin : pairStdin}
          consent={aiConsent}
          onConsentChange={setAiConsent}
          roomAiEnabled={roomAiEnabled}
          activeRun={displayRunOutput}
          analysisResults={analysisResults}
          runDurationsMs={runHistory
            .map((r) => r.ms)
            .filter((x): x is number => typeof x === 'number')
            .slice(0, 6)
            .reverse()}
          executionApiUrl={wsOptions?.executionApiUrl}
          fetchFn={wsOptions?.fetchFn}
          getSessionId={() => sessionIdRef.current ?? wsOptions?.sessionId ?? getCollabSessionId()}
          onBack={() => setInsightsOpen(false)}
          onClearTaskResult={clearTaskAnalysisResults}
          onRunSlowdownCheck={async (consent) => {
            const sid = sessionIdRef.current ?? wsOptions?.sessionId ?? getCollabSessionId()
            if (!roomId || !sid) throw new Error('Not joined to a room')
            const lang = isOpenMode ? (workspaceLanguage ?? currentLanguage) : currentLanguage
            const activeStdin = isOpenMode ? openStdin : pairStdin
            const openSavedSource: SavedSource = entryWorkspaceModule
              ? {
                  kind: 'saved',
                  target: 'entry',
                  module_ids: [
                    entryWorkspaceModule.module_id,
                    ...nonEntryWorkspaceModules
                      .filter((m) => !openUntickedIds[m.module_id])
                      .map((m) => m.module_id),
                  ],
                }
              : activeModule && !activeModule.pending
                ? { kind: 'saved', target: 'module', module_id: activeModule.module_id }
                : { kind: 'saved', target: 'entry', module_ids: 'all' }
            const res = await executeRun(
              isOpenMode
                ? {
                    roomId,
                    savedSource: openSavedSource,
                    language: lang,
                    stdin: activeStdin,
                    task: 'slowdown',
                    consent,
                    sessionId: sid,
                    executionApiUrl: wsOptions?.executionApiUrl,
                    fetchFn: wsOptions?.fetchFn,
                  }
                : {
                  roomId,
                  code: getActiveDoc()?.getText('monaco').toString() ?? '',
                  language: lang,
                  stdin: activeStdin,
                  task: 'slowdown',
                  consent,
                  sessionId: sid,
                  executionApiUrl: wsOptions?.executionApiUrl,
                  fetchFn: wsOptions?.fetchFn,
                },
            )
            if (!res.ok) throw new Error(res.error)
            showRunResult(res.data)
            return res.data.request_id
          }}
          onVerifyFixInSandbox={async (fixedCode) => {
            if (isOpenMode) {
              return { ok: false, message: 'Apply the fix to a saved module in your Open room and press Run to measure it.' }
            }
            const sid = sessionIdRef.current ?? wsOptions?.sessionId ?? getCollabSessionId()
            if (!roomId || !sid) return { ok: false, message: 'Not joined to a room.' }
            const res = await executeRun({
              roomId,
              code: fixedCode,
              language: currentLanguage,
              stdin: pairStdin,
              sessionId: sid,
              executionApiUrl: wsOptions?.executionApiUrl,
              fetchFn: wsOptions?.fetchFn,
            })
            return res.ok
              ? { ok: res.data.exit_code === 0, ms: res.data.execution_time_ms, message: res.data.exit_code === 0 ? undefined : `Exited with code ${res.data.exit_code}` }
              : { ok: false, message: res.error }
          }}
          onSaveTestCase={async (testCase) => {
            const sessionId = sessionIdRef.current
            if (!roomId || !sessionId) throw new Error('Not joined to a room')
            const response = await (wsOptions?.fetchFn ?? fetch)(
              `${config.platformApiUrl}/v1/rooms/${encodeURIComponent(roomId)}/saved-tests`,
              { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Session-Id': sessionId }, body: JSON.stringify(testCase) },
            )
            if (!response.ok) throw new Error('Could not save test case')
          }}
        />
      )
}
<GitHubImportModal
  key={importModalKey}
  open={importModalOpen}
  hasExistingText={importHasExistingText}
  targetLabel={
    roomMode?.mode === 'open'
      ? activeModule?.name ?? 'Active module'
      : getEntryFileName(currentLanguage)
  }
  busy={importBusy}
  error={importError}
  onClose={() => {
    setImportModalOpen(false)
    setImportError(null)
  }}
  onSubmit={handleSubmitGitHubImport}
/>
    </>
  )
}
