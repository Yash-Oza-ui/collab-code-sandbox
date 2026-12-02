import { useState, type ReactNode } from 'react';
import { CollabCodeLogo } from './CollabCodeLogo';

export type PhoneTab = 'code' | 'output' | 'people';
export type DrawerTab = 'people' | 'history' | 'log' | 'settings' | null;

export interface TopParticipant {
  id: string;
  name: string;
  color: string;
}

export interface PairRoomShellProps {
  roomTitle: string;
  subtitle?: string;
  participants?: TopParticipant[];
  onOpenInsights?: () => void;
  onInvite?: () => void;
  onExportZip?: () => void;
  exportDisabled?: boolean;
  exportTitle?: string;
  isExporting?: boolean;
  onLogoClick?: () => void;
  onOpenLog?: () => void;
  topActions?: ReactNode;
  bannerPane?: ReactNode;
  codePane: ReactNode;
  outputPane: ReactNode;
  peoplePane?: ReactNode;
  historyPane?: ReactNode;
  logPane?: ReactNode;
  settingsPane?: ReactNode;
}

export function PairRoomShell({
  subtitle = 'Pair room',
  participants = [],
  onOpenInsights,
  onInvite,
  onExportZip,
  exportDisabled = false,
  exportTitle = 'Export room as ZIP',
  isExporting = false,
  onLogoClick,
  onOpenLog,
  topActions,
  bannerPane,
  codePane,
  outputPane,
  peoplePane,
  historyPane,
  logPane,
  settingsPane,
}: PairRoomShellProps) {
  const [phoneTab, setPhoneTab] = useState<PhoneTab>('code');
  const [drawer, setDrawer] = useState<DrawerTab>('people');
  const [copied, setCopied] = useState(false);
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    if (typeof document !== 'undefined') {
      return (document.documentElement.getAttribute('data-theme') as 'light' | 'dark') || 'dark';
    }
    return 'dark';
  });

  const toggleTheme = () => {
    const next = theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    if (typeof document !== 'undefined') {
      document.documentElement.setAttribute('data-theme', next);
    }
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('cc_theme', next);
    }
  };

  const toggleDrawer = (tab: Exclude<DrawerTab, null>) => {
    const next = drawer === tab ? null : tab;
    setDrawer(next);
    if (next === 'log') onOpenLog?.();
  };

  const handleInviteClick = () => {
    onInvite?.();
    setCopied(true);
    setTimeout(() => setCopied(false), 2400);
  };

  const drawerTitle =
    drawer === 'people'
      ? 'People'
      : drawer === 'history'
        ? 'Run history'
        : drawer === 'log'
          ? 'Activity log'
          : 'Room settings';

  return (
    <div className="cc-room-shell" style={{ minHeight: '100vh', display: 'flex', flexDirection: 'row' }}>
      {/* Full-height Left Rail (Desktop) */}
      {(peoplePane || historyPane || logPane || settingsPane) && (
        <nav
          className="rail cc-desktop-only"
          aria-label="Room panels"
          style={{ flexDirection: 'column', alignItems: 'center', justifyContent: 'flex-start' }}
        >
          <button
            type="button"
            onClick={onLogoClick}
            title="CollabCode Home"
            style={{ padding: '6px 0 12px', display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}
          >
            <svg width="30" height="30" viewBox="0 0 44 44" fill="none" aria-hidden="true">
              <defs>
                <linearGradient id="cc-rail-logo" x1="0" y1="0" x2="44" y2="44" gradientUnits="userSpaceOnUse">
                  <stop offset="0%" stopColor="#6d28d9" />
                  <stop offset="100%" stopColor="#db2777" />
                </linearGradient>
              </defs>
              <rect x="2" y="2" width="40" height="40" rx="12" fill="url(#cc-rail-logo)" />
              <path d="M17 15L10.5 22L17 29" stroke="#ffffff" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" />
              <path d="M27 15L33.5 22L27 29" stroke="#fde68a" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" />
              <circle cx="22" cy="18.5" r="2.2" fill="#ffffff" />
              <circle cx="22" cy="25.5" r="2.2" fill="#fbcfe8" />
            </svg>
          </button>

          <button type="button" className="rail-btn" aria-pressed={drawer === 'people'} onClick={() => toggleDrawer('people')}>
            <span style={{ position: 'relative', display: 'inline-flex' }}>
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
                <circle cx="9" cy="7" r="4" />
                <path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75" />
              </svg>
              {participants.length > 0 && <span className="rail-badge">{participants.length}</span>}
            </span>
            <span>People</span>
          </button>

          <button type="button" className="rail-btn" aria-pressed={drawer === 'history'} onClick={() => toggleDrawer('history')}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
              <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
              <path d="M3 3v5h5M12 7v5l3 2" />
            </svg>
            <span>History</span>
          </button>

          <button type="button" className="rail-btn" aria-pressed={drawer === 'log'} onClick={() => toggleDrawer('log')}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
              <path d="M4 7h16M4 12h16M4 17h10" />
            </svg>
            <span>Activity</span>
          </button>

          <button type="button" className="rail-btn" aria-pressed={drawer === 'settings'} onClick={() => toggleDrawer('settings')}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
              <path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6" />
            </svg>
            <span>Settings</span>
          </button>

          {onOpenInsights && (
            <button type="button" className="rail-btn" onClick={onOpenInsights}>
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
                <path d="M9 18h6M10 22h4M15.09 14c.18-.98.65-1.74 1.41-2.5A4.65 4.65 0 0 0 18 8 6 6 0 0 0 6 8c0 1 .23 2.23 1.5 3.5A4.61 4.61 0 0 1 8.91 14" />
              </svg>
              <span>Insights</span>
            </button>
          )}
        </nav>
      )}

      {/* Main Content Area (Top bar + Workspace + Right Drawer) */}
      <div
        style={{
          flex: 1,
          minWidth: 0,
          minHeight: 0,
          height: '100%',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
        }}
      >
        <header className="room-top">
          <button
            type="button"
            className="cc-mobile-logo"
            onClick={onLogoClick}
            aria-label="CollabCode"
          >
            <CollabCodeLogo variant="compact" size={26} />
          </button>
          <strong
            className="cc-desktop-only"
            style={{
              fontSize: 17,
              fontWeight: 800,
              letterSpacing: '-0.02em',
              background: 'linear-gradient(135deg, var(--brand) 0%, #db2777 100%)',
              WebkitBackgroundClip: 'text',
              WebkitTextFillColor: 'transparent',
            }}
          >
            CollabCode
          </strong>
          <span
            style={{
              fontSize: 12,
              fontWeight: 600,
              padding: '3px 10px',
              borderRadius: 999,
              background: 'var(--brandsoft)',
              color: 'var(--brand)',
            }}
          >
            {subtitle}
          </span>

          <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            {topActions}
            {participants.length > 0 && (
              <button
                type="button"
                className="av-stack"
                onClick={() => setDrawer('people')}
                title="View people in room"
                aria-label="Open people panel"
                style={{ display: 'inline-flex', alignItems: 'center' }}
              >
                {participants.slice(0, 5).map((p) => (
                  <span key={p.id} className="av" style={{ background: p.color }}>
                    {(p.name || '?')[0].toUpperCase()}
                  </span>
                ))}
              </button>
            )}

            <button
              type="button"
              className="btn quiet"
              style={{ width: 36, height: 36, padding: 0 }}
              onClick={toggleTheme}
              title={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
              aria-label="Toggle theme"
            >
              {theme === 'dark' ? (
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <circle cx="12" cy="12" r="4" />
                  <path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
                </svg>
              ) : (
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z" />
                </svg>
              )}
            </button>

            {onExportZip && (
              <button
                type="button"
                className="btn quiet room-export-button"
                data-testid="room-export-button"
                style={{ width: 36, height: 36, padding: 0 }}
                onClick={onExportZip}
                disabled={exportDisabled || isExporting}
                title={exportTitle}
                aria-label="Export zip"
              >
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M12 3v12M7 10l5 5 5-5M5 20h14" />
                </svg>
              </button>
            )}

            {onInvite && (
              <button
                type="button"
                className="btn"
                style={{
                  background: 'var(--brand)',
                  color: 'var(--onbrand)',
                  height: 36,
                  padding: '0 16px',
                  borderRadius: 12,
                  fontWeight: 700,
                }}
                onClick={handleInviteClick}
              >
                {copied ? 'Copied!' : 'Invite'}
              </button>
            )}
          </div>
        </header>

        {bannerPane}

        <div
          className="room-main"
          style={{
            flex: 1,
            minHeight: 0,
            display: 'flex',
            gap: 0,
            padding: 0,
            alignItems: 'stretch',
            overflow: 'hidden',
          }}
        >
          <div
            className={phoneTab === 'people' ? 'cc-desktop-only' : ''}
            style={{
              flex: 1,
              minWidth: 0,
              minHeight: 0,
              display: 'flex',
              flexDirection: 'column',
              gap: 12,
              padding: '12px 16px 16px',
              overflow: 'hidden',
            }}
          >
            {/* Taller Editor Slot */}
            <div
              className={`cc-code-slot ${phoneTab !== 'code' ? 'cc-desktop-only' : ''}`}
              style={{
                flex: '3 1 0',
                minHeight: 0,
                display: 'flex',
                flexDirection: 'column',
              }}
            >
              {codePane}
            </div>

            {/* Bottom Input/Output Slot flush to bottom padding */}
            <div
              className={`cc-io-slot ${phoneTab !== 'output' ? 'cc-desktop-only' : ''}`}
              style={{
                flex: '1.15 1 0',
                minHeight: 170,
                display: 'flex',
                flexDirection: 'column',
              }}
            >
              {outputPane}
            </div>
          </div>

          {(peoplePane || historyPane || logPane || settingsPane) && (
            <aside
              className={`drawer ${phoneTab !== 'people' ? 'cc-desktop-only' : ''}`}
              style={{ width: 310, display: drawer ? 'flex' : 'none' }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <strong style={{ fontSize: 16 }}>{drawerTitle}</strong>
                <button type="button" className="btn quiet" style={{ height: 30, padding: '0 8px' }} onClick={() => setDrawer(null)}>
                  ✕
                </button>
              </div>
              <div style={{ display: drawer === 'people' ? 'flex' : 'none', flexDirection: 'column', gap: 10 }}>
                {peoplePane}
              </div>
              <div style={{ display: drawer === 'history' ? 'flex' : 'none', flexDirection: 'column', gap: 10 }}>
                {historyPane}
              </div>
              <div style={{ display: drawer === 'log' ? 'flex' : 'none', flexDirection: 'column', gap: 10 }}>
                {logPane}
              </div>
              <div style={{ display: drawer === 'settings' ? 'flex' : 'none', flexDirection: 'column', gap: 10 }}>
                {settingsPane}
              </div>
            </aside>
          )}
        </div>

        <nav className="cc-phone-tabs" aria-label="Mobile room tabs">
          <button type="button" aria-pressed={phoneTab === 'code'} onClick={() => setPhoneTab('code')}>
            Code
          </button>
          <button type="button" aria-pressed={phoneTab === 'output'} onClick={() => setPhoneTab('output')}>
            Output / Input
          </button>
          {peoplePane && (
            <button type="button" aria-pressed={phoneTab === 'people'} onClick={() => setPhoneTab('people')}>
              People
            </button>
          )}
        </nav>
      </div>

      {copied && (
        <div
          role="status"
          style={{
            position: 'fixed',
            bottom: 20,
            left: '50%',
            transform: 'translateX(-50%)',
            zIndex: 60,
            padding: '10px 18px',
            borderRadius: 14,
            background: '#1e1633',
            color: '#fff',
            fontSize: 13.5,
            fontWeight: 600,
            boxShadow: '0 14px 30px rgba(0,0,0,0.4)',
          }}
        >
          Room link copied
        </div>
      )}
    </div>
  );
}

export default PairRoomShell;