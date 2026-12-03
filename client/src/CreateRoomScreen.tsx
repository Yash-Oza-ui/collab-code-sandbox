import { useEffect, useState } from 'react';
import { createRoom, type CreateRoomChoice, type CreatedRoom } from './createRoom';
import { buildRoomLink } from './roomLink';

export type RoomMode = 'pair' | 'open';
export type PairPreset = 'teach_interview' | 'debug_together';
export type WorkspaceLanguage = 'cpp' | 'python' | 'c' | 'java' | 'javascript';
export type CopyStatus = 'idle' | 'copied' | 'failed';

import {
  fetchGitHubSession,
  GITHUB_OAUTH_RETURN_KEY,
  logoutGitHub,
  startGitHubLogin,
  type GitHubSessionState,
} from './githubApi';

export interface CreateRoomScreenProps {
  createRoomFn?: (choice: CreateRoomChoice) => Promise<CreatedRoom>;
  origin?: string;
  githubFetchFn?: typeof fetch;
  navigateExternal?: (url: string) => void;
}

const LANGUAGES: Array<{ value: WorkspaceLanguage; label: string }> = [
  { value: 'cpp', label: 'C++' },
  { value: 'python', label: 'Python' },
  { value: 'c', label: 'C' },
  { value: 'java', label: 'Java' },
  { value: 'javascript', label: 'JavaScript' },
];

const SAMPLE_SNIPPET = 'return total / len(marks)';

export function CreateRoomScreen({
  createRoomFn = createRoom,
  origin = typeof window !== 'undefined' ? window.location.origin : '',
  githubFetchFn,
  navigateExternal,
}: CreateRoomScreenProps) {
  const [theme, setTheme] = useState<'light' | 'dark'>(() => {
    if (typeof document !== 'undefined') {
      return (document.documentElement.getAttribute('data-theme') as 'light' | 'dark') || 'dark';
    }
    return 'dark';
  });
  const [mode, setMode] = useState<RoomMode>('pair');
  const [preset, setPreset] = useState<PairPreset>('debug_together');
  const [language, setLanguage] = useState<WorkspaceLanguage>('python');
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<CreatedRoom | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copyStatus, setCopyStatus] = useState<CopyStatus>('idle');
  const [typedCount, setTypedCount] = useState(0);

  const [githubSession, setGithubSession] = useState<GitHubSessionState>({
    authenticated: false,
    github_username: null,
    avatar_url: null,
  });
  const [githubAuthBusy, setGithubAuthBusy] = useState(false);
  const [githubAuthError, setGithubAuthError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void fetchGitHubSession({ fetchFn: githubFetchFn }).then((res) => {
      if (!cancelled && res.ok) {
        setGithubSession(res.data);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [githubFetchFn]);

  const handleGitHubSignIn = async () => {
    setGithubAuthError(null);
    setGithubAuthBusy(true);
    try {
      const res = await startGitHubLogin({ fetchFn: githubFetchFn });
      if (!res.ok) {
        setGithubAuthError(res.error);
        return;
      }
      try {
        sessionStorage.setItem(
          GITHUB_OAUTH_RETURN_KEY,
          `${window.location.pathname}${window.location.search}` || '/',
        );
      } catch {
        // Storage may be disabled
      }
      const goExternal = navigateExternal ?? ((url: string) => window.location.assign(url));
      goExternal(res.data.authorization_url);
    } finally {
      setGithubAuthBusy(false);
    }
  };

  const handleGitHubSignOut = async () => {
    setGithubAuthError(null);
    setGithubAuthBusy(true);
    try {
      const res = await logoutGitHub({ fetchFn: githubFetchFn });
      if (!res.ok) {
        setGithubAuthError(res.error);
        return;
      }
      setGithubSession(res.data);
    } finally {
      setGithubAuthBusy(false);
    }
  };

  useEffect(() => {
    const timer = setInterval(() => {
      setTypedCount((n) => (n + 1) % 45);
    }, 110);
    return () => clearInterval(timer);
  }, []);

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

  const handleCreate = async () => {
    if (creating) return;
    setCreating(true);
    setError(null);
    setCopyStatus('idle');
    try {
      const payload: CreateRoomChoice =
        mode === 'pair' ? { mode: 'pair', preset } : { mode: 'open', language };
      const res = await createRoomFn(payload);
      setCreated(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create room. Please try again.');
    } finally {
      setCreating(false);
    }
  };

  const roomUrl = created ? buildRoomLink(origin, created.roomId) : '';
  const ownerTokenMissing =
    created !== null &&
    Object.entries(created).some(([k, v]) => v === false && /token|saved|stored/i.test(k));

  const handleCopy = async () => {
    if (!roomUrl) return;
    try {
      await navigator.clipboard.writeText(roomUrl);
      setCopyStatus('copied');
    } catch {
      setCopyStatus('failed');
    }
  };

  return (
    <main className="display-name-screen create-app">
      <section className="hero" aria-label="About">
        <div style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
          <svg width="42" height="42" viewBox="0 0 44 44" fill="none" aria-hidden="true" style={{ flex: 'none' }}>
            <rect x="2" y="2" width="40" height="40" rx="12" fill="rgba(255,255,255,0.14)" stroke="rgba(255,255,255,0.34)" strokeWidth="1.5" />
            <path d="M17 15L10.5 22L17 29" stroke="#ffffff" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
            <path d="M27 15L33.5 22L27 29" stroke="#f5d0fe" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
            <circle cx="22" cy="18.5" r="2.2" fill="#ffffff" />
            <circle cx="22" cy="25.5" r="2.2" fill="#f9a8d4" />
          </svg>
          <div style={{ lineHeight: 1.1 }}>
            <strong style={{ display: 'block', fontSize: 23, fontWeight: 800, letterSpacing: '-0.02em', color: '#fff' }}>
              CollabCode
            </strong>
            <span style={{ display: 'block', fontSize: 13, fontWeight: 500, letterSpacing: '0.04em', color: '#e9d5ff' }}>
              Sandbox
            </span>
          </div>
        </div>

        <div style={{ margin: 'auto 0', display: 'flex', flexDirection: 'column', gap: 24 }}>
          <h1 style={{ margin: 0, fontSize: 'clamp(34px, 4.2vw, 56px)', lineHeight: 1.05, fontWeight: 800, letterSpacing: '-0.02em' }}>
            Write it together.
            <br />
            Run it safely.
          </h1>
          <p style={{ margin: 0, fontSize: 18, maxWidth: '40ch', color: '#e9d5ff' }}>
            Send one link. Everyone sees the code as it is typed.
          </p>
          <div className="demo mono" aria-hidden="true">
            <div>def average(marks):</div>
            <div>
              {'    total = sum(marks)'}
              <span className="tag" style={{ background: '#5b86ff' }} />
              <span className="name-tag" style={{ background: '#2f5fe0' }}>Aarav</span>
            </div>
            <div>
              {'    '}
              <span>{SAMPLE_SNIPPET.slice(0, typedCount)}</span>
              <span className="tag" style={{ background: '#ff8a55' }} />
              <span className="name-tag" style={{ background: '#c2410c' }}>Meera</span>
            </div>
          </div>
        </div>

        <span style={{ color: '#e9d5ff', fontSize: 14 }}>No account needed. Up to 10 people.</span>
      </section>

      <div className="side">
        <div className="theme-toggle-wrap" style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          {githubSession.authenticated && githubSession.github_username ? (
            <>
              <span className="github-user-badge" data-testid="github-user-badge" style={{ fontSize: 13.5, fontWeight: 600, color: 'var(--muted)' }}>
                GitHub: @{githubSession.github_username}
              </span>
              <button
                type="button"
                className="btn quiet"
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
              className="btn quiet"
              data-testid="github-login-button"
              onClick={() => void handleGitHubSignIn()}
              disabled={githubAuthBusy}
            >
              {githubAuthBusy ? 'Connecting...' : 'Sign in with GitHub'}
            </button>
          )}
          <button type="button" className="btn quiet" onClick={toggleTheme}>
            {theme === 'dark' ? 'Light theme' : 'Dark theme'}
          </button>
        </div>

        {githubAuthError && (
          <p className="display-name-error" data-testid="github-auth-error" role="alert" style={{ marginTop: 8 }}>
            {githubAuthError}
          </p>
        )}

        {!created ? (
          <div className="form create-room-body">
            <h2 style={{ margin: '12px 0 0', fontSize: 32, fontWeight: 800 }}>Start a room</h2>

            <div style={{ display: 'flex', gap: 12 }}>
              <button
                type="button"
                className="card"
                aria-pressed={mode === 'pair'}
                onClick={() => setMode('pair')}
              >
                <svg width="74" height="50" viewBox="0 0 74 50" fill="none" aria-hidden="true" style={{ display: 'block', marginBottom: 10 }}>
                  <rect x="1" y="1" width="72" height="48" rx="10" fill="#120e1f" stroke="var(--line)" strokeWidth="1.5" />
                  <rect x="10" y="11" width="28" height="4.5" rx="2.25" fill="#b37cff" opacity="0.9" />
                  <rect x="41" y="9" width="2.5" height="8.5" rx="1.25" fill="#b37cff" />
                  <circle cx="42.25" cy="7.5" r="2.2" fill="#b37cff" />
                  <rect x="15" y="23" width="22" height="4.5" rx="2.25" fill="#34d399" opacity="0.9" />
                  <rect x="40" y="21" width="2.5" height="8.5" rx="1.25" fill="#34d399" />
                  <circle cx="41.25" cy="19.5" r="2.2" fill="#34d399" />
                  <rect x="10" y="35" width="44" height="4.5" rx="2.25" fill="#a59bc2" opacity="0.45" />
                </svg>
                <strong style={{ fontSize: 18 }}>Pair</strong>
                <span style={{ display: 'block', fontSize: 14, color: 'var(--muted)' }}>One file, written together</span>
              </button>

              <button
                type="button"
                className="card"
                aria-pressed={mode === 'open'}
                onClick={() => setMode('open')}
              >
                <svg width="74" height="50" viewBox="0 0 74 50" fill="none" aria-hidden="true" style={{ display: 'block', marginBottom: 10 }}>
                  <rect x="16" y="3" width="52" height="34" rx="8" fill="var(--soft)" stroke="var(--line)" strokeWidth="1.3" />
                  <circle cx="24" cy="10" r="2.6" fill="#34d399" />
                  <rect x="9" y="9" width="52" height="34" rx="8" fill="var(--soft)" stroke="var(--line)" strokeWidth="1.3" />
                  <circle cx="17" cy="16" r="2.6" fill="#f472b6" />
                  <rect x="2" y="15" width="52" height="34" rx="8" fill="#120e1f" stroke="#b37cff" strokeWidth="1.5" />
                  <circle cx="11" cy="23" r="3" fill="#b37cff" />
                  <rect x="18" y="21" width="24" height="4" rx="2" fill="#f6f3ff" opacity="0.85" />
                  <rect x="10" y="31" width="32" height="3.5" rx="1.75" fill="#a59bc2" opacity="0.55" />
                  <rect x="10" y="38" width="22" height="3.5" rx="1.75" fill="#a59bc2" opacity="0.4" />
                </svg>
                <strong style={{ fontSize: 18 }}>Open</strong>
                <span style={{ display: 'block', fontSize: 14, color: 'var(--muted)' }}>Many files, each with an owner</span>
              </button>
            </div>

            {mode === 'pair' ? (
              <div>
                <strong style={{ display: 'block', marginBottom: 8 }}>Who types first?</strong>
                <div className="seg">
                  <button type="button" aria-pressed={preset === 'debug_together'} onClick={() => setPreset('debug_together')}>
                    Debug together
                  </button>
                  <button type="button" aria-pressed={preset === 'teach_interview'} onClick={() => setPreset('teach_interview')}>
                    Teach or interview
                  </button>
                </div>
                <p className="display-name-help" role="status" style={{ margin: '8px 0 0', fontSize: 14, color: 'var(--muted)' }}>
                  {preset === 'debug_together'
                    ? 'Everyone can edit. AI help is on.'
                    : 'Only you can edit until you share. AI help is off.'}
                </p>
              </div>
            ) : (
              <div>
                <strong style={{ display: 'block', marginBottom: 8 }}>Language</strong>
                <div className="seg">
                  {LANGUAGES.map((l) => (
                    <button key={l.value} type="button" aria-pressed={language === l.value} onClick={() => setLanguage(l.value)}>
                      {l.label}
                    </button>
                  ))}
                </div>
                <p className="display-name-help" role="status" style={{ margin: '8px 0 0', fontSize: 14, color: 'var(--muted)' }}>
                  The whole workspace uses one language.
                </p>
              </div>
            )}

            {error && (
              <p className="display-name-error" role="alert">
                {error}
              </p>
            )}

            <div className="create-room-actions" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              <button type="button" className="btn primary" style={{ width: '100%' }} onClick={handleCreate} disabled={creating}>
                {creating ? 'Creating room...' : 'Create room'}
              </button>
            </div>
          </div>
        ) : (
          <div className="form create-room-body">
            <div style={{ display: 'flex', flexDirection: 'column', gap: 18, padding: 28, borderRadius: 24, background: 'var(--sheet)', border: '1px solid var(--card-border)' }}>
              <svg width="52" height="52" viewBox="0 0 56 56" aria-hidden="true">
                <circle cx="28" cy="28" r="28" fill="#0a7a4c" />
                <path d="M17 29l8 8 15-17" fill="none" stroke="#fff" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              <div>
                <h2 style={{ margin: 0, fontSize: 28, fontWeight: 800 }}>Your room is ready</h2>
                <p className="display-name-help" role="status" style={{ margin: '6px 0 0', color: 'var(--muted)' }}>
                  Anyone with the link can join.
                </p>
              </div>

              {ownerTokenMissing && (
                <p className="display-name-error" role="alert">
                  Warning: could not save the owner token in this browser.
                </p>
              )}

              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, padding: '8px 8px 8px 14px', borderRadius: 16, background: 'var(--soft)' }}>
                <input
                  type="text"
                  readOnly
                  aria-label="Room link"
                  value={roomUrl}
                  className="mono"
                  style={{ flex: '1 1 200px', fontSize: 13, background: 'transparent', border: 0, color: 'var(--text)', minWidth: 0 }}
                />
                <button type="button" className="btn tonal" onClick={handleCopy}>
                  Copy link
                </button>
              </div>

              {copyStatus === 'copied' && (
                <p className="display-name-help" role="status" style={{ margin: 0, fontSize: 13.5, color: 'var(--muted)' }}>
                  Link copied.
                </p>
              )}
              {copyStatus === 'failed' && (
                <p className="display-name-error" role="alert" style={{ margin: 0 }}>
                  Could not copy automatically — please copy it manually.
                </p>
              )}

              <div className="create-room-actions" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <a className="btn primary" href={roomUrl} style={{ width: '100%' }}>
                  Enter room
                </a>
                <button
                  type="button"
                  className="btn quiet"
                  style={{ width: '100%' }}
                  onClick={() => {
                    setCreated(null);
                    setCopyStatus('idle');
                  }}
                >
                  Change settings
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </main>
  );
}

export default CreateRoomScreen;