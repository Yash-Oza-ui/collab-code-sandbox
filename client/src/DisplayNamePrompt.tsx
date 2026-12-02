import { useRef, useState, type FormEvent } from 'react';
import { MAX_DISPLAY_NAME_LENGTH, validateDisplayName } from './displayName';
import { CollabCodeLogo } from './CollabCodeLogo';

export interface DisplayNamePromptProps {
  onSubmit: (displayName: string) => void;
  serverError?: string | null;
  submitting?: boolean;
  initialValue?: string;
  participants?: string[];
  roomMode?: 'pair' | 'open';
  canEdit?: boolean;
  canRun?: boolean;
}

function extractValidationError(result: unknown): string | null {
  if (!result) return null;
  if (typeof result === 'string') return result;
  if (typeof result === 'object') {
    if ('error' in result && typeof result.error === 'string') return result.error;
    if ('message' in result && typeof result.message === 'string') return result.message;
  }
  return null;
}

export function DisplayNamePrompt({
  onSubmit,
  serverError = null,
  submitting = false,
  initialValue = '',
  participants = [],
  roomMode = 'pair',
  canEdit = true,
  canRun = true,
}: DisplayNamePromptProps) {
  const [name, setName] = useState(initialValue);
  const [touched, setTouched] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const trimmed = name.trim();
  const validationError = touched ? extractValidationError(validateDisplayName(trimmed)) : null;
  const displayError = serverError || validationError;
  const initial = trimmed ? trimmed[0].toUpperCase() : '?';

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const raw = inputRef.current?.value ?? name;
    const currentTrimmed = raw.trim();
    if (raw !== name) setName(raw);
    setTouched(true);
    const err = extractValidationError(validateDisplayName(currentTrimmed));
    if (err) return;
    onSubmit(currentTrimmed);
  };

  return (
    <main className="display-name-screen center-screen">
      <CollabCodeLogo variant="compact" size={28} />

      <section className="display-name-card center-card">
        <div
          style={{
            width: 64,
            height: 64,
            borderRadius: '50%',
            background: '#2f5fe0',
            color: '#ffffff',
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontWeight: 800,
            fontSize: 26,
          }}
          aria-hidden="true"
        >
          {initial}
        </div>

        <h1 style={{ margin: 0, fontSize: 24, fontWeight: 800 }}>
          What should we call you?
          <span
            style={{
              position: 'absolute',
              width: 1,
              height: 1,
              overflow: 'hidden',
              clip: 'rect(0, 0, 0, 0)',
              whiteSpace: 'nowrap',
            }}
          >
            Choose your display name
          </span>
        </h1>

        <form onSubmit={handleSubmit} style={{ width: '100%', display: 'flex', flexDirection: 'column', gap: 12 }}>
          <input
            ref={inputRef}
            id="display-name"
            type="text"
            className="field"
            style={{ textAlign: 'center', fontWeight: 700, fontSize: 17 }}
            aria-label="Display name"
            aria-describedby="display-name-help"
            maxLength={MAX_DISPLAY_NAME_LENGTH}
            value={name}
            disabled={submitting}
            onChange={(e) => {
              setName(e.target.value);
              if (!touched) setTouched(true);
            }}
            placeholder="Enter your name"
            autoFocus
          />

          {displayError ? (
            <p id="display-name-error" className="display-name-error" role="alert" style={{ margin: 0 }}>
              {displayError}
            </p>
          ) : (
            <p
              id="display-name-help"
              className="display-name-help"
              style={{
                margin: 0,
                fontSize: 13,
                fontWeight: 600,
                color: trimmed ? 'var(--run)' : 'var(--muted)',
              }}
            >
              {trimmed ? 'This name is free.' : 'Use a name your teammates will recognise.'}
            </p>
          )}

          <button type="submit" className="btn primary" style={{ width: '100%', marginTop: 4 }} disabled={submitting}>
            {submitting ? 'Joining room...' : 'Join room'}
          </button>
        </form>

        {participants.length > 0 ? (
          <div style={{ width: '100%', paddingTop: 16, marginTop: 4, borderTop: '1px solid var(--line)', display: 'flex', alignItems: 'center', gap: 12, textAlign: 'left' }}>
            <div className="av-stack" style={{ display: 'inline-flex', flex: 'none' }} aria-hidden="true">
              {participants.slice(0, 4).map((p, idx) => (
                <span key={p} className="av" style={{ background: ['#c2410c', '#0f7a55', '#2f5fe0', '#7c3aed'][idx % 4], width: 30, height: 30 }}>
                  {(p[0] || '?').toUpperCase()}
                </span>
              ))}
            </div>
            <span style={{ fontSize: 13, color: 'var(--muted)', lineHeight: 1.4 }}>
              {participants.length === 1
                ? `${participants[0]} is in this ${roomMode} room.`
                : `${participants.slice(0, -1).join(', ')} and ${participants[participants.length - 1]} are in this ${roomMode} room.`}{' '}
              You will be able to {canEdit && canRun ? 'edit and run' : canEdit ? 'edit' : canRun ? 'run' : 'view'}.
            </span>
          </div>
        ) : (
          <div style={{ width: '100%', paddingTop: 16, marginTop: 4, borderTop: '1px solid var(--line)', display: 'flex', alignItems: 'center', gap: 12, textAlign: 'left' }}>
            <div className="av-stack" style={{ display: 'inline-flex', flex: 'none' }} aria-hidden="true">
              <span className="av" style={{ background: '#c2410c', width: 30, height: 30 }}>C</span>
              <span className="av" style={{ background: '#0f7a55', width: 30, height: 30 }}>S</span>
            </div>
            <span style={{ fontSize: 13, color: 'var(--muted)', lineHeight: 1.4 }}>
              Enter your name to join the room and collaborate in real time.
            </span>
          </div>
        )}
      </section>
    </main>
  );
}

export default DisplayNamePrompt;