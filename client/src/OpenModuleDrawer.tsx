import { useState } from 'react'
import { getEntryFileName } from './runCode'
import { validateModuleName, type WorkspaceModule } from './workspaceApi'

export interface OpenModuleDrawerProps {
  module?: WorkspaceModule
  language?: string
  isHost: boolean
  isObserver: boolean
  myMemberId?: string | null
  roster: Array<{ member_id: string; display_name: string; role: string }>
  memberColorMap: Record<string, string>
  onGrantWriteAccess: (moduleId: string, memberId: string) => Promise<void> | void
  onRevokeWriteAccess: (moduleId: string, memberId: string) => Promise<void> | void
  onToggleRunnable: (moduleId: string, runnable: boolean) => Promise<void> | void
  onSetEntry: (moduleId: string) => Promise<void> | void
  onRenameModule: (moduleId: string, newName: string) => Promise<boolean | void> | boolean | void
  onTransferModule: (moduleId: string, toMemberId: string) => Promise<boolean | void> | boolean | void
  onDeleteModule: (moduleId: string) => Promise<boolean | void> | boolean | void
  error?: string | null
}

/** Right-hand Module inspector drawer for Screen 4 Open rooms. */
export default function OpenModuleDrawer({
  module: mod,
  language,
  isHost,
  isObserver,
  myMemberId,
  roster,
  memberColorMap,
  onGrantWriteAccess,
  onRevokeWriteAccess,
  onToggleRunnable,
  onSetEntry,
  onRenameModule,
  onTransferModule,
  onDeleteModule,
  error,
}: OpenModuleDrawerProps) {
  const [renameDraft, setRenameDraft] = useState('')
  const [renameError, setRenameError] = useState<string | null>(null)
  const [armedDelete, setArmedDelete] = useState(false)
  const [busy, setBusy] = useState(false)

  if (!mod) {
    return <p style={{ margin: 0, fontSize: 13.5, color: 'var(--muted)' }}>No module selected. Pick or create a module from the sidebar.</p>
  }

  const ownerName = roster.find((p) => p.member_id === mod.owner_member_id)?.display_name || mod.owner_member_id
  const isMine = !isObserver && Boolean(myMemberId && mod.owner_member_id === myMemberId)
  const canManageWriters = !isObserver && (isHost || isMine)
  const isRunnable = mod.runnable !== false
  const isDefaultMain = mod.name === getEntryFileName(language ?? 'python')
  const eligibleTransfers = roster.filter((p) => p.role.toLowerCase() !== 'observer' && p.member_id !== mod.owner_member_id)

  const handleRename = async () => {
    if (isDefaultMain) return
    const trimmed = renameDraft.trim()
    const check = validateModuleName(trimmed, language)
    if (!check.valid) return setRenameError(check.error ?? 'Choose a valid module name.')
    setRenameError(null)
    setBusy(true)
    try {
      if ((await onRenameModule(mod.module_id, trimmed)) !== false) setRenameDraft('')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="open-module-drawer" data-testid="open-module-drawer">
      <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
        <span className="av" style={{ background: memberColorMap[mod.owner_member_id] || 'var(--brand)' }} aria-hidden="true">
          {(ownerName || '?')[0].toUpperCase()}
        </span>
        <div style={{ minWidth: 0 }}>
          <div className="mono" style={{ fontWeight: 600, fontSize: 15, overflowWrap: 'anywhere' }}>{mod.name}</div>
          <div style={{ fontSize: 13, color: 'var(--muted)' }}>
            Owned by {ownerName}. Version {mod.version ?? 0}, {mod.saved_by?.display_name ? `saved by ${mod.saved_by.display_name}` : 'not saved yet'}.
          </div>
        </div>
      </div>

      <div>
        <strong style={{ display: 'block', margin: '6px 0 4px' }}>Who can write</strong>
        {roster.map((m) => {
          const isOwner = m.member_id === mod.owner_member_id
          const isObs = m.role.toLowerCase() === 'observer'
          const checked = isOwner || (mod.writers || []).includes(m.member_id)
          const disabled = isOwner || isObs || !canManageWriters
          return (
            <label key={m.member_id} className="open-writer-row">
              <span className="av sm" style={{ background: memberColorMap[m.member_id] || 'var(--brand)' }} aria-hidden="true">
                {(m.display_name || '?')[0].toUpperCase()}
              </span>
              <span style={{ flex: 1, fontSize: 14.5 }}>
                {m.display_name}{isOwner ? ' (owner)' : isObs ? ' (observer)' : ''}
              </span>
              <span className="cc-switch">
                <input
                  type="checkbox"
                  role="switch"
                  data-testid={`drawer-writer-toggle-${m.member_id}`}
                  checked={checked}
                  disabled={disabled}
                  onChange={() => void (checked ? onRevokeWriteAccess(mod.module_id, m.member_id) : onGrantWriteAccess(mod.module_id, m.member_id))}
                />
                <span className="cc-slider" />
              </span>
            </label>
          )
        })}
        <p style={{ margin: '6px 0 0', fontSize: 13, color: 'var(--muted)' }}>Everyone can read every module live.</p>
      </div>

      {isMine && (
        <label className="setting-row" style={{ borderBottom: 0, padding: '6px 0' }}>
          <strong style={{ fontSize: 14.5, fontWeight: 600 }}>Can run on its own</strong>
          <span className="cc-switch">
            <input type="checkbox" role="switch" data-testid="drawer-toggle-runnable" checked={isRunnable} onChange={() => void onToggleRunnable(mod.module_id, !isRunnable)} />
            <span className="cc-slider" />
          </span>
        </label>
      )}

      {isHost && !mod.is_entry && (
        <button type="button" className="btn tonal" style={{ width: '100%' }} data-testid="drawer-set-entry" onClick={() => void onSetEntry(mod.module_id)}>
          Make this the entry file
        </button>
      )}

      {isMine && (
        <div className="open-drawer-manage">
          <strong>Manage</strong>
          {isDefaultMain ? (
            <p style={{ margin: 0, fontSize: 13, color: 'var(--muted)' }} data-testid="drawer-main-protected">
              Default main module cannot be renamed or deleted.
            </p>
          ) : (
            <>
              <div style={{ display: 'flex', gap: 6 }}>
                <input
                  type="text"
                  className="open-field"
                  data-testid="drawer-rename-input"
                  aria-label="New name"
                  placeholder="New name"
                  value={renameDraft}
                  disabled={busy}
                  onChange={(e) => { setRenameDraft(e.target.value); setRenameError(null) }}
                  onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void handleRename() } }}
                />
                <button type="button" className="btn tonal" style={{ height: 38, padding: '0 14px' }} disabled={busy} onClick={() => void handleRename()}>
                  Rename
                </button>
              </div>
              {renameError && <p role="alert" className="display-name-error" style={{ margin: 0 }}>{renameError}</p>}
            </>
          )}
          {eligibleTransfers.length > 0 && (
            <select
              className="open-field"
              data-testid="drawer-transfer-select"
              aria-label="Transfer ownership"
              value=""
              disabled={busy}
              onChange={async (e) => {
                if (!e.target.value) return
                setBusy(true)
                try { await onTransferModule(mod.module_id, e.target.value) } finally { setBusy(false) }
              }}
            >
              <option value="">Transfer ownership to</option>
              {eligibleTransfers.map((p) => <option key={p.member_id} value={p.member_id}>{p.display_name}</option>)}
            </select>
          )}
          {!isDefaultMain && (
            <button
              type="button"
              className="btn quiet"
              data-testid="drawer-delete-btn"
              style={{ color: 'var(--danger)', justifyContent: 'center', width: '100%' }}
              disabled={busy}
              onClick={async () => {
                if (!armedDelete) return setArmedDelete(true)
                setArmedDelete(false)
                setBusy(true)
                try { await onDeleteModule(mod.module_id) } finally { setBusy(false) }
              }}
            >
              {armedDelete ? 'Press again to delete' : 'Delete module'}
            </button>
          )}
        </div>
      )}

      {error && <p role="alert" className="display-name-error" style={{ margin: 0 }}>{error}</p>}
    </div>
  )
}
