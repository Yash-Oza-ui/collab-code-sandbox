import { describe, expect, it, vi } from 'vitest'
import { fetchAuditLog, formatAuditEntry, formatAuditTimestamp, type AuditLogEntry } from './auditLogApi'

function makeEntry(overrides: Partial<AuditLogEntry> = {}): AuditLogEntry {
  return {
    id: 'e1',
    timestamp: '2026-12-03T10:15:30Z',
    action: 'role_change',
    actor: 'host_id',
    actor_display_name: 'Alice',
    actor_member_id: 'm1',
    target: 'target_id',
    target_display_name: 'Bob',
    target_member_id: 'm2',
    property: 'role',
    old_value: 'participant',
    new_value: 'observer',
    details: null,
    ...overrides,
  }
}

describe('auditLogApi', () => {
  it('fetches array or wrapped entries and passes session header', async () => {
    const entries = [makeEntry()]
    const fetchArr = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => entries,
    })
    const res1 = await fetchAuditLog({
      roomId: 'room/1',
      sessionId: 'sess-1',
      baseUrl: 'http://sync.test',
      fetchFn: fetchArr as unknown as typeof fetch,
    })
    expect(res1).toEqual({ ok: true, entries })
    expect(fetchArr).toHaveBeenCalledWith(
      'http://sync.test/v1/rooms/room%2F1/audit-log',
      { method: 'GET', headers: { 'X-Session-Id': 'sess-1' } },
    )

    const fetchWrapped = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ entries }),
    })
    const res2 = await fetchAuditLog({
      roomId: 'room-1',
      sessionId: 'sess-1',
      baseUrl: 'http://sync.test',
      fetchFn: fetchWrapped as unknown as typeof fetch,
    })
    expect(res2).toEqual({ ok: true, entries })
  })

  it('handles network failure, non-OK server message/fallback, and invalid body shape', async () => {
    const netErr = vi.fn().mockRejectedValue(new Error('offline'))
    expect(
      await fetchAuditLog({ roomId: 'r', sessionId: 's', baseUrl: 'http://sync.test', fetchFn: netErr as unknown as typeof fetch }),
    ).toEqual({ ok: false, error: 'Could not load activity log. Please try again.' })

    const errWithMsg = vi.fn().mockResolvedValue({
      ok: false,
      status: 403,
      json: async () => ({ error: { message: 'Access denied' } }),
    })
    expect(
      await fetchAuditLog({ roomId: 'r', sessionId: 's', baseUrl: 'http://sync.test', fetchFn: errWithMsg as unknown as typeof fetch }),
    ).toEqual({ ok: false, error: 'Access denied' })

    const errBadJson = vi.fn().mockResolvedValue({
      ok: false,
      status: 500,
      json: async () => {
        throw new Error('bad json')
      },
    })
    expect(
      await fetchAuditLog({ roomId: 'r', sessionId: 's', baseUrl: 'http://sync.test', fetchFn: errBadJson as unknown as typeof fetch }),
    ).toEqual({ ok: false, error: 'Could not load activity log (HTTP 500).' })

    const unexpected = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ unexpected: true }),
    })
    expect(
      await fetchAuditLog({ roomId: 'r', sessionId: 's', baseUrl: 'http://sync.test', fetchFn: unexpected as unknown as typeof fetch }),
    ).toEqual({ ok: false, error: 'The room server sent an unexpected activity log.' })
  })

  it('formats every audit action and fallback actor/target combinations', () => {
    expect(formatAuditEntry(makeEntry({ action: 'role_change', new_value: 'observer' }))).toBe(
      'Alice made Bob an Observer',
    )
    expect(formatAuditEntry(makeEntry({ action: 'role_change', new_value: 'participant' }))).toBe(
      'Alice made Bob a Participant',
    )
    expect(
      formatAuditEntry(
        makeEntry({
          action: 'role_change',
          actor_display_name: null,
          actor: 'LegacyHost',
          target_display_name: null,
          target: 'LegacyUser',
          old_value: 'guest',
          new_value: 'host',
        }),
      ),
    ).toBe("LegacyHost changed LegacyUser's role from guest to host")
    expect(
      formatAuditEntry(
        makeEntry({
          action: 'role_change',
          actor_display_name: null,
          actor: null,
          target_display_name: null,
          target: null,
          old_value: 'a',
          new_value: null,
        }),
      ),
    ).toBe("Host changed a member's role from a to null")

    expect(formatAuditEntry(makeEntry({ action: 'host_transfer' }))).toBe('Alice transferred Host to Bob')
    expect(formatAuditEntry(makeEntry({ action: 'edit_access', new_value: true }))).toBe('Alice gave Bob edit access')
    expect(formatAuditEntry(makeEntry({ action: 'edit_access', new_value: false }))).toBe('Alice took edit access from Bob')
    expect(formatAuditEntry(makeEntry({ action: 'run_permission', new_value: true }))).toBe('Alice turned on Run for Bob')
    expect(formatAuditEntry(makeEntry({ action: 'run_permission', new_value: false }))).toBe('Alice turned off Run for Bob')
    expect(formatAuditEntry(makeEntry({ action: 'host_only_run', new_value: true }))).toBe('Alice enabled Host-only run')
    expect(formatAuditEntry(makeEntry({ action: 'host_only_run', new_value: false }))).toBe('Alice disabled Host-only run')

    expect(
      formatAuditEntry(makeEntry({ action: 'write_access', new_value: true, details: 'module: utils.py' })),
    ).toBe('Alice granted Bob write access to module utils.py')
    expect(
      formatAuditEntry(makeEntry({ action: 'module_write_access', new_value: false, details: { module_name: 'a.py' } })),
    ).toBe("Alice revoked Bob's write access to module a.py")
    expect(
      formatAuditEntry(makeEntry({ action: 'write_access', new_value: true, details: { name: 'b.py' } })),
    ).toBe('Alice granted Bob write access to module b.py')
    expect(
      formatAuditEntry(makeEntry({ action: 'write_access', new_value: false, details: { module_id: 'm_9' } })),
    ).toBe("Alice revoked Bob's write access to module m_9")
    expect(
      formatAuditEntry(makeEntry({ action: 'write_access', new_value: true, details: null })),
    ).toBe('Alice granted Bob write access to module module')

    expect(
      formatAuditEntry(makeEntry({ action: 'custom_event', property: 'language', old_value: 'c', new_value: 'cpp' })),
    ).toBe('Alice updated language for Bob (c → cpp)')
    expect(
      formatAuditEntry(
        makeEntry({
          action: 'custom_event',
          property: 'mode',
          target_display_name: null,
          target: null,
          old_value: 'pair',
          new_value: 'open',
        }),
      ),
    ).toBe('Alice updated mode (pair → open)')
  })

  it('formats valid timestamps and returns empty string for invalid timestamps', () => {
    expect(formatAuditTimestamp('2026-12-03T10:15:30Z')).not.toBe('')
    expect(formatAuditTimestamp('not-a-date')).toBe('')
  })
})
