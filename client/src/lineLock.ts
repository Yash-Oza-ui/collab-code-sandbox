import * as Y from 'yjs'
import type { RosterMember } from './awarenessWs'
import { USER_COLORS } from './userColor'
import type { WorkspaceModule } from './workspaceApi'

export const LINE_LOCK_INACTIVITY_MS = 10_000

export interface RemoteCursorEntry {
  clientId: number
  memberId: string
  displayName: string
  colorIndex: number
  isWriting: boolean
  headLine: number
  headColumn: number
  startLine: number
  endLine: number
  remoteSince?: number
  remoteLastActiveAt?: number
}

export interface LineLockPeer {
  lineNumber: number
  memberId: string
  displayName: string
  colorIndex: number
}

export interface LinePresenceRecord {
  line: number
  since: number
}

interface AwarenessLike {
  clientID: number
  getStates: () => Map<number, Record<string, unknown>>
}

interface CollectRemoteCursorsParams {
  awareness: AwarenessLike
  doc: Y.Doc
  model: { getPositionAt(offset: number): { lineNumber: number; column: number } }
  roster: RosterMember[]
  mode?: string
  activeModuleId?: string | null
  openModules?: WorkspaceModule[]
}

/**
 * Resolves all visible remote cursors and their occupied line ranges in the active document.
 */
export function collectRemoteCursors({
  awareness,
  doc,
  model,
  roster,
  mode,
  activeModuleId,
  openModules = [],
}: CollectRemoteCursorsParams): RemoteCursorEntry[] {
  const ytext = doc.getText('monaco')
  const currentOpenMod =
    mode === 'open' ? openModules.find((m) => m.module_id === activeModuleId) : undefined
  const entries: RemoteCursorEntry[] = []

  awareness.getStates().forEach((state, clientID) => {
    if (clientID === awareness.clientID) return

    const user = (state as { user?: { name?: string; color?: string; member_id?: string } })?.user
    const selection = (
      state as { selection?: { head?: Y.RelativePosition; anchor?: Y.RelativePosition } }
    )?.selection

    if (!user?.name || !user.color || !selection?.head) return

    const peerModuleId = (state as { module_id?: unknown }).module_id
    if (
      mode === 'open' &&
      typeof peerModuleId === 'string' &&
      peerModuleId !== activeModuleId
    ) {
      return
    }

    const member = roster.find((entry) => entry.member_id === user.member_id)
    if (!member) return

    const colorIndex = USER_COLORS.findIndex(
      (color) => color.toLowerCase() === user.color!.toLowerCase(),
    )
    if (colorIndex === -1) return

    const headAbs = Y.createAbsolutePositionFromRelativePosition(selection.head, doc)
    if (!headAbs || headAbs.type !== ytext) return

    const headPos = model.getPositionAt(headAbs.index)
    let startLine = headPos.lineNumber
    let endLine = headPos.lineNumber

    if (selection.anchor) {
      const anchorAbs = Y.createAbsolutePositionFromRelativePosition(selection.anchor, doc)
      if (anchorAbs && anchorAbs.type === ytext) {
        const anchorPos = model.getPositionAt(anchorAbs.index)
        startLine = Math.min(headPos.lineNumber, anchorPos.lineNumber)
        endLine = Math.max(headPos.lineNumber, anchorPos.lineNumber)
      }
    }

    const isWriting =
      member.role.toLowerCase() !== 'observer' &&
      (mode === 'open'
        ? Boolean(
            currentOpenMod &&
              !currentOpenMod.pending &&
              (currentOpenMod.owner_member_id === member.member_id ||
                (currentOpenMod.writers || []).includes(member.member_id)),
          )
        : member.permissions?.can_edit !== false)

    const peerLineLock = (
      state as { line_lock?: { startLine?: number; endLine?: number; since?: number; lastActiveAt?: number } }
    ).line_lock

    entries.push({
      clientId: clientID,
      memberId: member.member_id,
      displayName: member.display_name,
      colorIndex,
      isWriting,
      headLine: headPos.lineNumber,
      headColumn: headPos.column,
      startLine,
      endLine,
      remoteSince: typeof peerLineLock?.since === 'number' ? peerLineLock.since : undefined,
      remoteLastActiveAt: typeof peerLineLock?.lastActiveAt === 'number' ? peerLineLock.lastActiveAt : undefined,
    })
  })

  return entries
}

export interface RemoteActivityRecord {
  sig: string
  at: number
}

/**
 * Updates per-client activity timestamps and filters out remote cursors that have been
 * inactive for more than `inactivityMs` (default 10s).
 */
export function filterActiveLockCursors(
  remoteCursors: RemoteCursorEntry[],
  remoteActivityStates: Map<number, RemoteActivityRecord>,
  now = Date.now(),
  inactivityMs = LINE_LOCK_INACTIVITY_MS,
): RemoteCursorEntry[] {
  const activeIds = new Set<number>()
  const result: RemoteCursorEntry[] = []

  for (const cursor of remoteCursors) {
    if (!cursor.isWriting) continue
    activeIds.add(cursor.clientId)
    const sig = `${cursor.headLine}:${cursor.headColumn}:${cursor.remoteLastActiveAt ?? ''}`
    const prev = remoteActivityStates.get(cursor.clientId)
    if (!prev || prev.sig !== sig) {
      remoteActivityStates.set(cursor.clientId, { sig, at: now })
    }
    const lastActive = remoteActivityStates.get(cursor.clientId)!.at
    if (now - lastActive <= inactivityMs) {
      result.push(cursor)
    }
  }

  for (const existingId of Array.from(remoteActivityStates.keys())) {
    if (!activeIds.has(existingId)) {
      remoteActivityStates.delete(existingId)
    }
  }

  return result
}

/**
 * Updates per-client line-entry timestamps and returns the blocking remote peer if any
 * line in the local selection is already occupied by an active editing peer.
 *
 * Uses first-on-line timestamp (with clientID tie-breaker) so two peers on the same line
 * never deadlock each other.
 */
export function resolveLineLock(
  remoteCursors: RemoteCursorEntry[],
  localSelections: Array<{ startLineNumber: number; endLineNumber: number }>,
  localClientId: number,
  localLineState: LinePresenceRecord,
  remoteLineStates: Map<number, LinePresenceRecord>,
  now = Date.now(),
  localLastActiveAt = now,
  inactivityMs = LINE_LOCK_INACTIVITY_MS,
): LineLockPeer | null {
  if (localSelections.length === 0) return null

  const activeClientIds = new Set<number>()
  for (const cursor of remoteCursors) {
    if (!cursor.isWriting) continue
    activeClientIds.add(cursor.clientId)
    if (typeof cursor.remoteSince === 'number') {
      remoteLineStates.set(cursor.clientId, { line: cursor.headLine, since: cursor.remoteSince })
    } else {
      const prev = remoteLineStates.get(cursor.clientId)
      if (!prev || prev.line !== cursor.headLine) {
        remoteLineStates.set(cursor.clientId, { line: cursor.headLine, since: now })
      }
    }
  }
  for (const existingId of Array.from(remoteLineStates.keys())) {
    if (!activeClientIds.has(existingId)) {
      remoteLineStates.delete(existingId)
    }
  }

  const primaryLine = localSelections[0].startLineNumber
  if (localLineState.line !== primaryLine) {
    localLineState.line = primaryLine
    localLineState.since = now
  }

  const localIsInactive = now - localLastActiveAt > inactivityMs

  for (const cursor of remoteCursors) {
    if (!cursor.isWriting) continue
    for (const sel of localSelections) {
      const selStart = Math.min(sel.startLineNumber, sel.endLineNumber)
      const selEnd = Math.max(sel.startLineNumber, sel.endLineNumber)
      if (cursor.startLine <= selEnd && cursor.endLine >= selStart) {
        const peerSince = remoteLineStates.get(cursor.clientId)?.since ?? now
        const peerOwnsLine =
          localIsInactive ||
          peerSince < localLineState.since ||
          (peerSince === localLineState.since && cursor.clientId < localClientId)
        if (peerOwnsLine) {
          const lockedLine = Math.max(selStart, cursor.startLine)
          return {
            lineNumber: lockedLine,
            memberId: cursor.memberId,
            displayName: cursor.displayName,
            colorIndex: cursor.colorIndex,
          }
        }
      }
    }
  }

  return null
}

/**
 * Finds an editing remote peer occupying a specific line number (used for adjacent-line
 * Backspace/Delete merge prevention).
 */
export function findEditingPeerOnLine(
  remoteCursors: RemoteCursorEntry[],
  lineNumber: number,
): RemoteCursorEntry | null {
  for (const cursor of remoteCursors) {
    if (cursor.isWriting && lineNumber >= cursor.startLine && lineNumber <= cursor.endLine) {
      return cursor
    }
  }
  return null
}

/**
 * Finds the nearest line in [1..totalLines] not occupied by an editing remote peer.
 * Returns null if all existing lines are occupied (caller should append a new line).
 */
export function findNearestUnlockedLine(
  targetLine: number,
  totalLines: number,
  remoteCursors: RemoteCursorEntry[],
  prevLine?: number,
): number | null {
  const isFree = (line: number) =>
    line >= 1 && line <= totalLines && findEditingPeerOnLine(remoteCursors, line) === null

  if (prevLine !== undefined && prevLine < targetLine) {
    for (let l = targetLine + 1; l <= totalLines; l++) {
      if (isFree(l)) return l
    }
    for (let l = targetLine - 1; l >= 1; l--) {
      if (isFree(l)) return l
    }
    return null
  }

  if (prevLine !== undefined && prevLine > targetLine) {
    for (let l = targetLine - 1; l >= 1; l--) {
      if (isFree(l)) return l
    }
    for (let l = targetLine + 1; l <= totalLines; l++) {
      if (isFree(l)) return l
    }
    return null
  }

  for (let delta = 1; delta <= totalLines; delta++) {
    if (isFree(targetLine + delta)) return targetLine + delta
    if (isFree(targetLine - delta)) return targetLine - delta
  }
  return null
}
