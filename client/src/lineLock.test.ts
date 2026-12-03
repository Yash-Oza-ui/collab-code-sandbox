import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import {
  collectRemoteCursors,
  filterActiveLockCursors,
  findEditingPeerOnLine,
  findNearestUnlockedLine,
  LINE_LOCK_INACTIVITY_MS,
  resolveLineLock,
  type LinePresenceRecord,
  type RemoteActivityRecord,
} from './lineLock'
import { USER_COLORS } from './userColor'
import type { RosterMember } from './awarenessWs'

function makeModel(text: string) {
  const lines = text.split('\n')
  return {
    getPositionAt(offset: number) {
      let remaining = offset
      for (let i = 0; i < lines.length; i++) {
        if (remaining <= lines[i].length) {
          return { lineNumber: i + 1, column: remaining + 1 }
        }
        remaining -= lines[i].length + 1
      }
      return { lineNumber: lines.length, column: lines[lines.length - 1].length + 1 }
    },
  }
}

describe('lineLock', () => {
  const roster: RosterMember[] = [
    { member_id: 'm_host', display_name: 'Oza', role: 'host', permissions: { can_edit: true, can_run: true } },
    { member_id: 'm_peer', display_name: 'kiiirtan', role: 'participant', permissions: { can_edit: true, can_run: true } },
    { member_id: 'm_obs', display_name: 'Viewer', role: 'observer', permissions: { can_edit: false, can_run: false } },
  ]

  it('collects remote cursors with line ranges in Pair mode and ignores observers for locking', () => {
    const doc = new Y.Doc()
    const ytext = doc.getText('monaco')
    ytext.insert(0, 'line1\nline2\nline3')
    const model = makeModel(ytext.toString())

    const peerRel = Y.createRelativePositionFromTypeIndex(ytext, 8) // line 2
    const obsRel = Y.createRelativePositionFromTypeIndex(ytext, 14) // line 3

    const states = new Map<number, Record<string, unknown>>([
      [1, { user: { name: 'Oza', color: USER_COLORS[0], member_id: 'm_host' } }],
      [2, { user: { name: 'kiiirtan', color: USER_COLORS[1], member_id: 'm_peer' }, selection: { head: peerRel, anchor: peerRel } }],
      [3, { user: { name: 'Viewer', color: USER_COLORS[2], member_id: 'm_obs' }, selection: { head: obsRel, anchor: obsRel } }],
    ])

    const cursors = collectRemoteCursors({
      awareness: { clientID: 1, getStates: () => states },
      doc,
      model,
      roster,
      mode: 'pair',
    })

    expect(cursors).toHaveLength(2)
    expect(cursors[0]).toMatchObject({ memberId: 'm_peer', isWriting: true, headLine: 2, startLine: 2, endLine: 2 })
    expect(cursors[1]).toMatchObject({ memberId: 'm_obs', isWriting: false, headLine: 3 })
    expect(findEditingPeerOnLine(cursors, 2)?.displayName).toBe('kiiirtan')
    expect(findEditingPeerOnLine(cursors, 3)).toBeNull()
  })

  it('blocks the peer who arrived second on the same line and never deadlocks', () => {
    const remoteStates = new Map<number, LinePresenceRecord>([[2, { line: 1, since: 1000 }]])
    const localState: LinePresenceRecord = { line: 1, since: 2000 }
    const cursors = [
      {
        clientId: 2,
        memberId: 'm_peer',
        displayName: 'kiiirtan',
        colorIndex: 1,
        isWriting: true,
        headLine: 1,
        headColumn: 5,
        startLine: 1,
        endLine: 1,
      },
    ]

    // Local arrived later (2000 > 1000) -> blocked on line 1
    const lock = resolveLineLock(cursors, [{ startLineNumber: 1, endLineNumber: 1 }], 1, localState, remoteStates, 2000)
    expect(lock).toEqual({ lineNumber: 1, memberId: 'm_peer', displayName: 'kiiirtan', colorIndex: 1 })

    // Local moves to line 2 -> unlocked
    const unlocked = resolveLineLock(cursors, [{ startLineNumber: 2, endLineNumber: 2 }], 1, localState, remoteStates, 3000)
    expect(unlocked).toBeNull()

    // Local was on line 1 first (500 < 1000) -> local is NOT blocked
    const localFirstState: LinePresenceRecord = { line: 1, since: 500 }
    const notBlocked = resolveLineLock(cursors, [{ startLineNumber: 1, endLineNumber: 1 }], 1, localFirstState, remoteStates, 1500)
    expect(notBlocked).toBeNull()
  })

  it('filters remote cursors by module_id and write permission in Open mode', () => {
    const doc = new Y.Doc()
    const ytext = doc.getText('monaco')
    ytext.insert(0, 'print(1)\nprint(2)')
    const model = makeModel(ytext.toString())
    const rel = Y.createRelativePositionFromTypeIndex(ytext, 0)

    const states = new Map<number, Record<string, unknown>>([
      [2, { module_id: 'mod_other', user: { name: 'kiiirtan', color: USER_COLORS[1], member_id: 'm_peer' }, selection: { head: rel } }],
      [3, { module_id: 'mod_a', user: { name: 'kiiirtan', color: USER_COLORS[1], member_id: 'm_peer' }, selection: { head: rel } }],
    ])

    const cursors = collectRemoteCursors({
      awareness: { clientID: 1, getStates: () => states },
      doc,
      model,
      roster,
      mode: 'open',
      activeModuleId: 'mod_a',
      openModules: [
        { module_id: 'mod_a', name: 'main.py', owner_member_id: 'm_host', writers: ['m_peer'], is_entry: true, pending: false },
      ],
    })

    expect(cursors).toHaveLength(1)
    expect(cursors[0]).toMatchObject({ memberId: 'm_peer', isWriting: true, headLine: 1 })
  })

  it('finds the nearest unlocked line in movement direction or null when all lines are occupied', () => {
    const cursors = [
      {
        clientId: 2,
        memberId: 'm_peer',
        displayName: 'oza',
        colorIndex: 1,
        isWriting: true,
        headLine: 2,
        headColumn: 1,
        startLine: 2,
        endLine: 2,
      },
    ]

    expect(findNearestUnlockedLine(2, 3, cursors, 1)).toBe(3)
    expect(findNearestUnlockedLine(2, 3, cursors, 3)).toBe(1)
    expect(findNearestUnlockedLine(2, 2, cursors, 1)).toBe(1)

    const oneLineCursors = [{ ...cursors[0], headLine: 1, startLine: 1, endLine: 1 }]
    expect(findNearestUnlockedLine(1, 1, oneLineCursors, 1)).toBeNull()
  })

  it('unlocks a line when the remote write cursor is inactive for more than 10 seconds', () => {
    const activityStates = new Map<number, RemoteActivityRecord>()
    const cursors = [
      {
        clientId: 2,
        memberId: 'm_peer',
        displayName: 'oza',
        colorIndex: 1,
        isWriting: true,
        headLine: 1,
        headColumn: 4,
        startLine: 1,
        endLine: 1,
        remoteLastActiveAt: 1000,
      },
    ]

    expect(filterActiveLockCursors(cursors, activityStates, 1000)).toHaveLength(1)
    expect(filterActiveLockCursors(cursors, activityStates, 1000 + LINE_LOCK_INACTIVITY_MS)).toHaveLength(1)
    // Inactive > 10s -> line is unlocked
    expect(filterActiveLockCursors(cursors, activityStates, 1000 + LINE_LOCK_INACTIVITY_MS + 1)).toHaveLength(0)

    // Typing / moving cursor updates activity -> locked again
    const moved = [{ ...cursors[0], headColumn: 5, remoteLastActiveAt: 12000 }]
    expect(filterActiveLockCursors(moved, activityStates, 12000)).toHaveLength(1)
  })
})
