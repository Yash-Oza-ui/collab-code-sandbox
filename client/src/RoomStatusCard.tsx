import CollabCodeLogo from './CollabCodeLogo'

export type RoomEdgeKind =
  | 'invalid_link'
  | 'not_found'
  | 'closed'
  | 'removed'
  | 'link_changed'
  | 'full'
  | 'connection'
  | 'reconnecting'
  | 'sandbox_busy'
  | 'run_locked'

const ICONS: Record<string, string> = {
  link: 'M10 14l4-4M8.5 11.5l-2 2a3.5 3.5 0 0 0 5 5l2-2M15.5 12.5l2-2a3.5 3.5 0 0 0-5-5l-2 2M4 4l16 16',
  search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-4-4',
  lock: 'M6 11h12v9H6zM9 11V8a3 3 0 0 1 6 0v3',
  person: 'M10 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM4 20v-1.5A4.5 4.5 0 0 1 8.5 14h3M15 15l5 5M20 15l-5 5',
  people: 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM3 20v-2a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v2M16 4.5a3.5 3.5 0 0 1 0 6.5M21 20v-2a4 4 0 0 0-3-3.8',
  cloud: 'M7 18h10a4 4 0 0 0 .5-8A5.5 5.5 0 0 0 7 9a4.5 4.5 0 0 0 0 9zM4 4l16 16',
  sync: 'M20 11a8 8 0 0 0-14-4M6 3v4h4M4 13a8 8 0 0 0 14 4M18 21v-4h-4',
  clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2',
}

const STATES: Record<RoomEdgeKind, [string, string, string, string, string?, boolean?]> = {
  invalid_link: ['var(--danger)', 'link', 'Invalid room link', 'Please check the room URL and try again.', 'Create a room', false],
  not_found: ['var(--danger)', 'search', 'Room not found', 'Check the link with whoever sent it.', 'Create a room', false],
  closed: ['var(--danger)', 'lock', 'This room has been closed', 'Its code and run records have been deleted.', 'Create a room', false],
  removed: ['var(--danger)', 'person', 'The Host removed you', 'The Host has removed you from this room.', 'Go home', false],
  link_changed: ['#a84f00', 'link', 'The room link changed', 'The Host changed the room link. Ask the Host for the new link to rejoin.', 'Go home', false],
  full: ['#a84f00', 'people', 'This room is full', 'Try again when someone leaves.', 'Try again', true],
  connection: ['#a84f00', 'cloud', 'Cannot reach the room server', 'Check your connection, then try again.', 'Try again', true],
  reconnecting: ['var(--brand)', 'sync', 'Reconnecting to the room', 'Keep this tab open. The code resyncs on its own.'],
  sandbox_busy: ['#a84f00', 'clock', 'The sandbox is busy', 'Too many runs are waiting. Try again in a moment.'],
  run_locked: ['var(--brand)', 'lock', 'You cannot run right now', 'Only the Host can run code in this room at the moment.'],
}

export interface RoomStatusCardProps {
  kind: RoomEdgeKind
  message?: string | null
  variant?: 'stage' | 'banner'
  onHome?: () => void
  onRetry?: () => void
}

/** Screen 6: Clean status card/banner using exact HTML state icons with Het theme tokens. */
export default function RoomStatusCard({ kind, message, variant = 'stage', onHome, onRetry }: RoomStatusCardProps) {
  const [color, iconKey, title, fallbackBody, actionLabel, isRetry] = STATES[kind]
  const body = message || fallbackBody

  if (variant === 'banner') {
    return (
      <div className="status-banner-card" role="status" aria-live="polite" data-testid={`status-banner-${kind}`}>
        <span className="status-banner-badge" style={{ background: color }} aria-hidden="true">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d={ICONS[iconKey]} />
          </svg>
        </span>
        <div>
          <strong style={{ display: 'block', fontSize: 13.5 }}>{title}</strong>
          <span style={{ fontSize: 12.5, color: 'var(--muted)' }}>{body}</span>
        </div>
      </div>
    )
  }

  return (
    <main className="display-name-screen center-screen" data-testid={`status-stage-${kind}`}>
      {onHome && (
        <button type="button" onClick={onHome} aria-label="CollabCode Home">
          <CollabCodeLogo variant="compact" size={26} />
        </button>
      )}
      <div className="status-stage-card">
        <span className="status-stage-badge" style={{ background: color }} aria-hidden="true">
          <svg width="56" height="56" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
            <path d={ICONS[iconKey]} />
          </svg>
        </span>
        <h1 style={{ margin: '4px 0 0', fontSize: 28, lineHeight: 1.2, fontWeight: 800 }}>{title}</h1>
        <p role="alert" style={{ margin: 0, fontSize: 16.5, color: 'var(--muted)' }}>{body}</p>
        {actionLabel && (
          isRetry && onRetry ? (
            <button type="button" className="btn primary" data-testid="status-retry-button" style={{ height: 48, padding: '0 26px', marginTop: 6 }} onClick={onRetry}>
              {actionLabel}
            </button>
          ) : (
            <a className="btn primary" data-testid="status-home-link" style={{ height: 48, padding: '0 26px', marginTop: 6 }} href="/">
              {actionLabel}
            </a>
          )
        )}
      </div>
    </main>
  )
}
