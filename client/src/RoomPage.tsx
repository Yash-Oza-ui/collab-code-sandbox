import { useCallback, useEffect, useRef, useState } from 'react'
import type { RefObject } from 'react'
import type { editor as MonacoEditor } from 'monaco-editor'
import type { Awareness } from 'y-protocols/awareness'
import * as Y from 'yjs'
import Editor from '@monaco-editor/react'
import { MonacoBinding } from 'y-monaco'
import PairRoomShell from './PairRoomShell'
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
import { getEntryFileName, parseRunResultFrame, runNotAllowedMessage, shareRun } from './runCode'
import type { RunResponseData, SupportedLanguage } from './runCode'
import {
  createZipBlob,
  triggerZipDownload,
  EXPORT_ZIP_FILENAME,
  type ExportZipFileEntry,
} from './exportZip'
import { pickUserColor, USER_COLORS } from './userColor'
import { config } from './config'
import GitHubImportModal, { type GitHubImportSubmitPayload } from './GitHubImportModal'
import {
  fetchGitHubSession,
  GITHUB_OAUTH_RETURN_KEY,
  importGitHubFile,
  logoutGitHub,
  startGitHubLogin,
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
  const [serverError, setServerError] = useState<string | null>(null)
  const [docError, setDocError] = useState<string | null>(null)
  const [reconnecting, setReconnecting] = useState(false)
  const [pendingName, setPendingName] = useState<string | null>(null)
  const [currentLanguage, setCurrentLanguage] = useState<SupportedLanguage>('python')
  const [runOutput, setRunOutput] = useState<RunResponseData | null>(null)
  const [analysisResults, setAnalysisResults] = useState<Record<string, AnalysisResultMessage>>({})
  // Role from the server's `joined` or `roster` message (T-10 Host badge / US-27 Observer mode)
  const [roomMode, setRoomMode] = useState<{ mode: string; detail?: string } | null>(null)
  // Open mode workspace modules (US-39, V2.6)
  const [workspaceModules, setWorkspaceModules] = useState<WorkspaceModule[]>([])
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
        return moduleDocs.get(id)!
      }
      let existing = moduleDocsRef.current.get(id)
      if (!existing) {
        existing = new Y.Doc()
        moduleDocsRef.current.set(id, existing)
      }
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
  const remoteCursorDecorationsRef = useRef<string[]>([])
  const sessionIdRef = useRef<string | null>(null)
  // request_ids already shown: a result can arrive twice (own HTTP response and the room frame), first one wins
  const shownRunIdsRef = useRef<string[]>([])
  const myMemberIdRef = useRef<string | null>(null)

  const renderRemoteCursorLabels = useCallback(() => {
    const editor = editorRef.current
    const doc = getActiveDoc()
    const awareness = awarenessInstanceRef.current
    const model = editor?.getModel()

    if (!editor || !doc || !awareness || !model) return

    const ytext = doc.getText('monaco')
    const decorations: MonacoEditor.IModelDeltaDecoration[] = []

    awareness.getStates().forEach((state, clientID) => {
      if (clientID === awareness.clientID) return

      const user = (state as AwarenessUserState)?.user
      const selection = (
        state as AwarenessUserState & {
          selection?: { head?: Y.RelativePosition }
        }
      ).selection

      if (!user?.name || !user.color || !selection?.head) return

      const member = rosterRef.current.find(
        (entry) => entry.member_id === user.member_id,
      )

      if (!member) return

      const colorIndex = USER_COLORS.findIndex(
        (color) => color.toLowerCase() === user.color.toLowerCase(),
      )

      if (colorIndex === -1) return

      const absolutePosition = Y.createAbsolutePositionFromRelativePosition(
        selection.head,
        doc,
      )

      if (!absolutePosition || absolutePosition.type !== ytext) return

      const position = model.getPositionAt(absolutePosition.index)

      decorations.push({
        range: {
          startLineNumber: position.lineNumber,
          startColumn: position.column,
          endLineNumber: position.lineNumber,
          endColumn: position.column,
        },
        options: {
          after: {
            content: ` ${member.display_name} · ${member.role.toLowerCase()}`,
            inlineClassName: `remote-cursor-label remote-cursor-label-${colorIndex}`,
          },
        },
      })
    })

    remoteCursorDecorationsRef.current = editor.deltaDecorations(
      remoteCursorDecorationsRef.current,
      decorations,
    )
  }, [getActiveDoc])

  const renderRemoteCursorLabelsRef = useRef(renderRemoteCursorLabels)
  useEffect(() => {
    renderRemoteCursorLabelsRef.current = renderRemoteCursorLabels
  }, [renderRemoteCursorLabels])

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

  const bindEditorToDoc = useCallback(
    (targetDoc: Y.Doc | null) => {
      if (!editorRef.current || !targetDoc || !awarenessInstanceRef.current) return
      const model = editorRef.current.getModel()
      if (!model) return

      bindingRef.current?.destroy()
      bindingRef.current = null

      bindingRef.current = new MonacoBinding(
        targetDoc.getText('monaco'),
        model,
        new Set([editorRef.current]),
        awarenessInstanceRef.current,
      )
      renderRemoteCursorLabels()
    },
    [renderRemoteCursorLabels],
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

  const showRunResult = useCallback((data: RunResponseData) => {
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
  }, [])

  useEffect(() => {
    onDisplayNameAcceptedRef.current = onDisplayNameAccepted
  }, [onDisplayNameAccepted])

  // Dynamically update Monaco Editor readOnly state if role, edit permissions (Pair, US-36), or write access (Open, US-43) change while editor is mounted
  useEffect(() => {
    if (editorRef.current) {
      editorRef.current.updateOptions({ readOnly: isEditorReadOnly })
    }
  }, [isEditorReadOnly])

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
      ;(window as unknown as { awareness?: Awareness }).awareness = awareness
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
      renderRemoteCursorLabelsRef.current()
      updateActivePresence()
    }

    awareness.on('change', handleRemoteCursorChange)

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
            setCurrentLanguage(openLang as SupportedLanguage)
          }
          setRoomMode({
            mode: joined.mode,
            detail: joined.mode === 'pair' ? joined.preset : openLang,
          })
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
                setWorkspaceModules(allMods)
                const approved = allMods.filter((m) => !m.pending)
                if (approved.length > 0 && !activeModuleIdRef.current) {
                  const entry = approved.find((m) => m.is_entry) ?? approved[0]
                  setActiveModuleId(entry.module_id)
                  activeModuleIdRef.current = entry.module_id
                  const targetDoc = getModuleDoc(entry.module_id)
                  bindEditorToDoc(targetDoc)
                  conn.switchDoc?.(entry.module_id, targetDoc)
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
            setWorkspaceModules((prev) => prev.filter((m) => m.module_id !== msg.module_id))
            if (activeModuleIdRef.current === msg.module_id) {
              setWorkspaceModules((current) => {
                const remaining = current.filter((m) => m.module_id !== msg.module_id && !m.pending)
                const next = remaining[0]?.module_id ?? null
                setActiveModuleId(next)
                activeModuleIdRef.current = next
                if (next) {
                  const targetDoc = getModuleDoc(next)
                  bindEditorToDoc(targetDoc)
                  conn.switchDoc?.(next, targetDoc)
                }
                return current.filter((m) => m.module_id !== msg.module_id)
              })
            }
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
              setActiveModuleId(msg.module_id)
              activeModuleIdRef.current = msg.module_id
              const targetDoc = getModuleDoc(msg.module_id)
              bindEditorToDoc(targetDoc)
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
          renderRemoteCursorLabelsRef.current()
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
          } else if (!message) {
            if (msg.reason === 'NAME_TAKEN') {
              message = `The display name "${pendingNameRef.current ?? ''}" is already taken in this room. Please choose another name.`
            } else if (msg.reason === 'ROOM_FULL') {
              message = 'This room has reached maximum capacity.'
            } else {
              message = `Join refused: ${msg.reason}`
            }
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
            setServerError('Join request timed out. The server did not respond. Please try again.')
            setJoinStatus('error')
            joinStatusRef.current = 'error'
          }
        },
        onError: () => {
          if (joinStatusRef.current !== 'joined' && joinStatusRef.current !== 'refused') {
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
            } else if (event.code === 4410) {
              msg = 'This room has been closed.'
            }
            setServerError(msg)
            setJoinStatus('error')
            joinStatusRef.current = 'error'
          } else if (joinStatusRef.current === 'prompt') {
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
            setDocError('Document sync error (4405): unknown document or unregistered module.')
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
      awareness.off('change', handleAwarenessChange)
      awareness.off('change', handleRemoteCursorChange)

      const editor = editorRef.current
      if (editor && typeof editor.deltaDecorations === 'function') {
        editor.deltaDecorations(remoteCursorDecorationsRef.current, [])
      }

      remoteCursorDecorationsRef.current = []
      setActivePresence([])

      wsCleanup?.()

      bindingRef.current?.destroy()
      bindingRef.current = null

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
  }, [roomId, isInvalidRoomId, docRef, externalAwarenessRef, propDocId, moduleDocs, resolveDocId, wsOptions, showRunResult, applyRole, resumeNameKey, updateActivePresence])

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
    if (!nextOpen || !roomId) return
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
      renderRemoteCursorLabels()
    }
  }, [activeModuleId, roomMode?.mode, renderRemoteCursorLabels])

  const handleSelectModule = useCallback(
    (moduleId: string) => {
      setActiveModuleId(moduleId)
      activeModuleIdRef.current = moduleId
      const targetDoc = getModuleDoc(moduleId)
      bindEditorToDoc(targetDoc)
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
          setActiveModuleId(res.data.module_id)
          activeModuleIdRef.current = res.data.module_id
          const targetDoc = getModuleDoc(res.data.module_id)
          bindEditorToDoc(targetDoc)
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

  const handleRenameModule = useCallback(
    async (moduleId: string, newName: string): Promise<boolean> => {
      if (!roomId) return false
      setWorkspaceError(null)
      const res = await renameModule(getModuleManageContext(), moduleId, newName)
      if (!res.ok) {
        setWorkspaceError(res.error)
        return false
      }
      upsertWorkspaceModule(res.data)
      return true
    },
    [getModuleManageContext, roomId, upsertWorkspaceModule],
  )

  const handleDeleteModule = useCallback(
    async (moduleId: string): Promise<boolean> => {
      if (!roomId) return false
      setWorkspaceError(null)
      const res = await deleteModule(getModuleManageContext(), moduleId)
      if (!res.ok) {
        setWorkspaceError(res.error)
        return false
      }
      setWorkspaceModules((prev) => {
        const remaining = prev.filter((m) => m.module_id !== moduleId)
        if (activeModuleIdRef.current === moduleId) {
          const next = remaining.find((m) => !m.pending)?.module_id ?? null
          setActiveModuleId(next)
          activeModuleIdRef.current = next
          if (next) {
            const targetDoc = getModuleDoc(next)
            bindEditorToDoc(targetDoc)
            connRef.current?.switchDoc?.(next, targetDoc)
          }
        }
        return remaining
      })
      return true
    },
    [bindEditorToDoc, getModuleDoc, getModuleManageContext, roomId],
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
  }>>([])
  const [githubSession, setGithubSession] = useState<GitHubSessionState>({
    authenticated: false,
    github_username: null,
    avatar_url: null,
  })
  const [githubAuthBusy, setGithubAuthBusy] = useState(false)
  const [githubAuthError, setGithubAuthError] = useState<string | null>(null)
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

  const handleGitHubSignIn = useCallback(async () => {
    setGithubAuthError(null)
    setGithubAuthBusy(true)
    try {
      const res = await startGitHubLogin({
        syncWsUrl: wsOptions?.syncWsUrl,
        fetchFn: wsOptions?.githubFetchFn ?? wsOptions?.fetchFn,
      })
      if (!res.ok) {
        setGithubAuthError(res.error)
        return
      }
      try {
        sessionStorage.setItem(
          GITHUB_OAUTH_RETURN_KEY,
          `${window.location.pathname}${window.location.search}`,
        )
      } catch {
        // Storage may be disabled
      }
      const goExternal = wsOptions?.navigateExternal ?? ((url: string) => window.location.assign(url))
      goExternal(res.data.authorization_url)
    } finally {
      setGithubAuthBusy(false)
    }
  }, [wsOptions?.fetchFn, wsOptions?.githubFetchFn, wsOptions?.navigateExternal, wsOptions?.syncWsUrl])

  const handleGitHubSignOut = useCallback(async () => {
    setGithubAuthError(null)
    setGithubAuthBusy(true)
    try {
      const res = await logoutGitHub({
        syncWsUrl: wsOptions?.syncWsUrl,
        fetchFn: wsOptions?.githubFetchFn ?? wsOptions?.fetchFn,
      })
      if (!res.ok) {
        setGithubAuthError(res.error)
        return
      }
      setGithubSession(res.data)
    } finally {
      setGithubAuthBusy(false)
    }
  }, [wsOptions?.fetchFn, wsOptions?.githubFetchFn, wsOptions?.syncWsUrl])

  const handleOpenImportModal = useCallback(() => {
    const targetDoc = getActiveDoc() ?? docRef.current
    setImportHasExistingText((targetDoc?.getText('monaco').toString() ?? '').trim().length > 0)
    setImportError(null)
    setImportModalKey((k) => k + 1)
    setImportModalOpen(true)
  }, [docRef, getActiveDoc])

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

  if (isInvalidRoomId) {
    return (
      <div className="room-page">
        <header className="room-header">
          {roomId ? `Room: ${roomId}` : 'No room id in the URL (expected /room/{room_id})'}
        </header>
        <div className="room-editor" style={{ position: 'relative' }}>
          <div
            role="alert"
            style={{
              position: 'absolute',
              inset: 0,
              zIndex: 10,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              background: '#ffffff',
              padding: '24px',
              textAlign: 'center',
            }}
          >
            <div>
              <h2>Invalid room link</h2>
              <p>Please check the room URL and try again.</p>
            </div>
          </div>
        </div>
      </div>
    )
  }

  if (joinStatus !== 'joined') {
    return (
      <DisplayNamePrompt
        onSubmit={handleDisplayNameAccepted}
        serverError={serverError}
        submitting={joinStatus === 'joining'}
        initialValue={pendingName ?? ''}
      />
    )
  }

  return (
    <>
    <PairRoomShell
      roomTitle={roomId ?? ''}
      subtitle={roomMode?.mode === 'open' ? 'Open room' : 'Pair room'}
      onLogoClick={() => navigate('/')}
      onInvite={() => void navigator.clipboard?.writeText(window.location.href)}
      onOpenLog={() => { if (!auditLogOpen) void handleToggleAuditLog(); }}
      topActions={
        joinStatus === 'joined' ? (
          <div className="github-auth-controls" data-testid="github-auth-controls">
            {githubSession.authenticated && githubSession.github_username ? (
              <>
                <span className="github-user-badge" data-testid="github-user-badge">
                  GitHub: @{githubSession.github_username}
                </span>
                <button
                  type="button"
                  className="github-auth-button"
                  data-testid="github-logout-button"
                  onClick={() => void handleGitHubSignOut()}
                  disabled={githubAuthBusy}
                >
                  {githubAuthBusy ? 'Signing out...' : 'Sign out'}
                </button>
              </>
            ) : (
              <button
                type="button"
                className="github-auth-button"
                data-testid="github-login-button"
                onClick={() => void handleGitHubSignIn()}
                disabled={githubAuthBusy}
              >
                {githubAuthBusy ? 'Connecting...' : 'Sign in with GitHub'}
              </button>
            )}
            {githubAuthError && (
              <span
                className="github-auth-error"
                data-testid="github-auth-error"
                role="alert"
              >
                {githubAuthError}
              </span>
            )}
            {canImportCode && (
              <button
                type="button"
                className="github-import-open-button"
                data-testid="github-import-button"
                onClick={handleOpenImportModal}
              >
                Import from GitHub
              </button>
            )}
          </div>
        ) : null
      }
      participants={roster.map((m, idx) => ({
        id: m.member_id,
        name: m.display_name,
        color:
          activePresence.find((p) => p.member.member_id === m.member_id)?.color ??
          ['#2f5fe0', '#c2410c', '#0f7a55', '#7c3aed', '#db2777'][idx % 5],
      }))}
      onExportZip={joinStatus === 'joined' ? () => void handleExportZip() : undefined}
      exportDisabled={isOpenModeEmpty}
      exportTitle={
        isOpenModeEmpty
          ? 'No modules to export'
          : roomMode?.mode === 'open'
            ? 'Exports the live text as you see it now; the saved version may be older.'
            : 'Export the room file as a zip archive'
      }
      isExporting={isExporting}
      historyPane={
        runHistory.length === 0 ? (
          <p style={{ margin: 0, fontSize: 13, color: 'var(--muted)' }}>No runs yet in this session.</p>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {runHistory.map((h) => (
              <div
                key={h.id}
                style={{
                  padding: 12,
                  borderRadius: 14,
                  background: h.ok ? 'var(--soft)' : 'var(--dangersoft)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 4,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12 }}>
                  <strong>{h.who}</strong>
                  <span style={{ fontWeight: 700, color: h.ok ? 'var(--run)' : 'var(--danger)' }}>
                    {h.ok ? 'Passed' : 'Failed'} · {h.time}
                  </span>
                </div>
                <pre className="mono" style={{ margin: 0, fontSize: 12, whiteSpace: 'pre-wrap' }}>
                  {h.detail}
                </pre>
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
        <div
          style={{
            flex: 1,
            minHeight: 0,
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
          }}
        >
          {reconnecting && <div role="status" aria-live="polite">Reconnecting to room...</div>}
          {roomMode?.mode === 'open' && (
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
            />
          )}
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
          <div className="editor-wrap">
            <div className="editor-bar">
              <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                <strong className="mono" style={{ color: '#fff' }}>
                  {roomMode?.mode === 'open' ? activeModuleId || 'main.py' : 'main.py'}
                </strong>
                <select
                  aria-label="Language"
                  value={currentLanguage}
                  onChange={(e) => setCurrentLanguage(e.target.value as typeof currentLanguage)}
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
              </div>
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
                  {(roomMode?.mode === 'pair' || (roomMode?.mode === 'open' && activeModuleId)) && (
                    <span
                      className={`room-edit-status-badge ${!isEditorReadOnly ? 'can-edit' : 'read-only'}`}
                      data-testid="room-edit-status-badge"
                    >
                      {!isEditorReadOnly ? 'You can edit' : 'Read only'}
                    </span>
                  )}
                </span>
              </div>
            </div>
            <div className="room-editor">
              <Editor
                height="100%"
                theme="velvet-dark"
                beforeMount={(monaco) => {
                  monaco.editor.defineTheme('velvet-dark', {
                    base: 'vs-dark',
                    inherit: true,
                    rules: [],
                    colors: {
                      'editor.background': '#171326',
                      'editorLineNumber.foreground': '#6f658f',
                      'editorLineNumber.activeForeground': '#c9bfe6',
                    },
                  });
                }}
                language={currentLanguage}
                defaultLanguage="python"
                defaultValue=""
                options={{ readOnly: isEditorReadOnly }}
                onMount={(editor: MonacoEditor.IStandaloneCodeEditor) => {
                  editorRef.current = editor
                  editor.updateOptions({ readOnly: isEditorReadOnly })
                  const doc = getActiveDoc()
                  bindEditorToDoc(doc)
                }}
              />
            </div>
          </div>
        </div>
      }
      outputPane={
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
                showRunResult(result.data)
                const passed = result.data.exit_code === 0
                setRunHistory((prev) => [
                  {
                    id: result.data.request_id,
                    who: displayName || 'You',
                    ok: passed,
                    time,
                    detail: passed
                      ? (result.data.stdout?.trim() || 'Passed (exit 0)')
                      : (result.data.stderr?.trim() || `Failed (exit ${result.data.exit_code})`),
                  },
                  ...prev,
                ])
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
            onLanguageChange={(lang) => setCurrentLanguage(lang)}
            executionApiUrl={wsOptions?.executionApiUrl}
            fetchFn={wsOptions?.fetchFn}
            disabled={runDisabled}
            disabledReason={runDisabledReason}
          >
            {displayRunOutput ? (
              <RunOutputPanel
                key={displayRunOutput.request_id}
                result={displayRunOutput}
                analysisResult={analysisResults[displayRunOutput.request_id] ?? null}
                currentViewerMemberId={myMemberId ?? undefined}
                onShareRun={async () => {
                  const sessionId = sessionIdRef.current
                  if (!sessionId || !displayRunOutput) return
                  const res = await shareRun({
                    executionApiUrl: wsOptions?.executionApiUrl,
                    requestId: displayRunOutput.request_id,
                    sessionId,
                    fetchFn: wsOptions?.fetchFn,
                  })
                  if (!res.ok) {
                    throw new Error(res.error || 'Could not share run result')
                  }
                  setRunOutput((prev) => (prev && prev.request_id === displayRunOutput.request_id ? { ...prev, visibility: 'room' } : prev))
                }}
                onSaveTestCase={async (testCase) => {
                  const sessionId = sessionIdRef.current
                  if (!roomId || !sessionId) throw new Error('Not joined to a room')
                  const response = await (wsOptions?.fetchFn ?? fetch)(
                    `${config.platformApiUrl}/v1/rooms/${encodeURIComponent(roomId)}/saved-tests`,
                    {
                      method: 'POST',
                      headers: { 'Content-Type': 'application/json', 'X-Session-Id': sessionId },
                      body: JSON.stringify(testCase),
                    },
                  )
                  if (!response.ok) throw new Error('Could not save test case')
                }}
              />
            ) : null}
          </RunPanel>
        </div>
      }
      peoplePane={
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <section className="room-participants" aria-label="Room participants">
            <h3>Participants ({roster.length})</h3>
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

                  return (
                    <li
                      key={member.member_id}
                      data-testid={`participant-${member.member_id}`}
                      style={{
                        padding: 12,
                        borderRadius: 14,
                        background: 'var(--soft)',
                        border: 0,
                        display: 'flex',
                        flexDirection: 'column',
                        alignItems: 'stretch',
                        gap: 8,
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        <span className="av" style={{ background: presenceColor }} aria-hidden="true">
                          {(member.display_name || '?')[0].toUpperCase()}
                        </span>
                        <strong>
                          {member.display_name}
                          {isSelf ? ' (You)' : ''}
                        </strong>
                        <span style={{ marginLeft: 'auto', fontSize: 11.5, fontWeight: 700, color: 'var(--muted)' }}>
                          {member.role}
                        </span>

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

                      {isMemberObserver && (
                        <span style={{ fontSize: 12, color: 'var(--muted)' }}>Read-only</span>
                      )}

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

            <div className="active-presence" data-testid="active-presence">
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
            className="btn tonal"
            data-testid="audit-log-toggle"
            onClick={() => void handleToggleAuditLog()}
          >
            {auditLogOpen ? 'Hide Audit Log' : 'Audit Log'}
          </button>
          <section className="audit-log-panel" data-testid="audit-log-panel" aria-label="Audit Log">
            {auditLogLoading && <p data-testid="audit-log-loading">Loading audit log...</p>}
            {auditLogError && <p role="alert" data-testid="audit-log-error">{auditLogError}</p>}
            {!auditLogLoading && !auditLogError && auditEntries.length === 0 && (
              <p data-testid="audit-log-empty">No permission or role changes yet.</p>
            )}
            {auditEntries.length > 0 && (
              <ul className="audit-log-list" data-testid="audit-log-list">
                {auditEntries.map((entry) => (
                  <li key={entry.id} data-testid={`audit-entry-${entry.id}`}>
                    <span className="audit-log-message">{formatAuditEntry(entry)}</span>
                    <span className="audit-log-meta">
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
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 12 }}>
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
