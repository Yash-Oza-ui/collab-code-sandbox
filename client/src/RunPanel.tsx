import { useEffect, useRef, useState, type ReactNode } from 'react';
import { DEFAULT_RUN_TIMEOUT_MS, executeRun, type RunResult, type SupportedLanguage } from './runCode';

export interface RunPanelProps {
  roomId: string;
  getCode: () => string;
  onRunStart?: () => void;
  onRunComplete?: (result: RunResult) => void;
  onLanguageChange?: (language: SupportedLanguage) => void;
  disabled?: boolean;
  disabledReason?: string;
  initialLanguage?: SupportedLanguage;
  initialStdin?: string;
  executionApiUrl?: string;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  className?: string;
  children?: ReactNode;
}

const LANGUAGES: Array<{ value: string; label: string; disabled?: boolean }> = [
  { value: 'python', label: 'Python' },
  { value: 'cpp', label: 'C++' },
  { value: 'c', label: 'C' },
  { value: 'java', label: 'Java' },
  { value: 'javascript', label: 'JavaScript' },
  { value: 'rust', label: 'Rust (not available yet)', disabled: true },
];

export function RunPanel({
  roomId,
  getCode,
  onRunStart,
  onRunComplete,
  onLanguageChange,
  disabled = false,
  disabledReason,
  initialLanguage = 'python',
  initialStdin = '',
  executionApiUrl,
  fetchFn,
  timeoutMs = DEFAULT_RUN_TIMEOUT_MS,
  className = '',
  children,
}: RunPanelProps) {
  const [tab, setTab] = useState<'output' | 'input'>('output');
  const [collapsed, setCollapsed] = useState(false);
  const [language, setLanguage] = useState<SupportedLanguage>(initialLanguage);
  const [stdin, setStdin] = useState(initialStdin);
  const [running, setRunning] = useState(false);
  const [lastResult, setLastResult] = useState<RunResult | null>(null);
  const runningRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const handleRun = async () => {
    if (disabled || runningRef.current) return;

    setCollapsed(false);
    setTab('output');

    runningRef.current = true;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setRunning(true);
    setTab('output');
    onRunStart?.();
    try {
      const result = await executeRun({
        roomId,
        code: getCode(),
        language,
        stdin,
        executionApiUrl,
        fetchFn,
        timeoutMs,
        signal: controller.signal,
      });
      setLastResult(result);
      onRunComplete?.(result);
    } finally {
      runningRef.current = false;
      setRunning(false);
    }
  };

  const statusText = lastResult
    ? !lastResult.ok
      ? lastResult.error || 'Execution failed'
      : lastResult.data.exit_code !== 0
        ? `Process exited with code ${lastResult.data.exit_code}`
        : null
    : null;
  return (
    <section
      className={`run-panel ${className} ${collapsed ? 'is-collapsed' : ''}`.trim()}
      data-testid="run-panel"
      aria-label="Run controls"
    >
      {/* Compact toolbar */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 10,
          minHeight: 40,
        }}
      >
        <div className="seg" role="tablist" aria-label="Console view" style={{ flex: 1 }}>
          <button
            type="button"
            role="tab"
            aria-pressed={tab === 'output'}
            onClick={() => {
              setTab('output');
              setCollapsed(false);
            }}
          >
            Output
          </button>

          <button
            type="button"
            role="tab"
            data-testid="stdin-toggle-button"
            aria-pressed={tab === 'input'}
            onClick={() => {
              setTab('input');
              setCollapsed(false);
            }}
          >
            Input
          </button>
        </div>

        <select
          data-testid="language-select"
          aria-label="Run language"
          value={language}
          disabled={running}
          onChange={(e) => {
            const next = e.target.value as SupportedLanguage;
            setLanguage(next);
            onLanguageChange?.(next);
          }}
        >
          {LANGUAGES.map((l) => (
            <option key={l.value} value={l.value} disabled={l.disabled}>
              {l.label}
            </option>
          ))}
        </select>

        <button
          type="button"
          className="run-btn"
          data-testid="run-button"
          onClick={handleRun}
          disabled={disabled || running}
          title={disabled ? disabledReason : undefined}
        >
          {running ? 'Running...' : '▶ Run'}
        </button>

        {/* Collapse / expand */}
        <button
          type="button"
          className="btn quiet"
          data-testid="run-panel-toggle"
          aria-label={collapsed ? 'Expand run panel' : 'Collapse run panel'}
          aria-expanded={!collapsed}
          onClick={() => setCollapsed((value) => !value)}
          title={collapsed ? 'Expand console' : 'Collapse console'}
          style={{
            width: 34,
            height: 34,
            padding: 0,
            flexShrink: 0,
          }}
        >
          {collapsed ? '▲' : '▼'}
        </button>
      </div>

      {/* Console content */}
      {!collapsed && (
        <div
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 10,
            marginTop: 10,
          }}
        >
          {tab === 'input' ? (
            <>
              <span style={{ fontSize: 13, color: 'var(--muted)' }}>
                Program standard input (stdin) passed to your run.
              </span>

              <textarea
                id="run-stdin-input"
                data-testid="stdin-textarea"
                className="field mono"
                style={{ height: 120, padding: 12, resize: 'vertical' }}
                value={stdin}
                onChange={(e) => setStdin(e.target.value)}
                placeholder="Type standard input passed to your program..."
              />
            </>
          ) : (
            <>
              {statusText && (
                <div
                  className="run-output-notice analysis-fallback-notice"
                  data-testid="run-status-banner"
                  role="alert"
                >
                  {statusText}
                </div>
              )}

              {children ? (
                children
              ) : lastResult?.ok ? (
                <>
                  {lastResult.data.stdout && (
                    <pre className="output-text" data-testid="run-stdout">
                      {lastResult.data.stdout}
                    </pre>
                  )}

                  {lastResult.data.stderr && (
                    <pre
                      className="output-text"
                      data-testid="run-stderr"
                      style={{ color: 'var(--danger)' }}
                    >
                      {lastResult.data.stderr}
                    </pre>
                  )}
                </>
              ) : (
                <p
                  className="run-output-empty"
                  style={{ margin: 0, fontSize: 13, color: 'var(--muted)' }}
                >
                  Press Run. Everyone in the room sees the result here.
                </p>
              )}
            </>
          )}
        </div>
      )}

      {disabled && disabledReason && (
        <p className="run-panel-label" role="status" style={{ margin: 0 }}>
          {disabledReason}
        </p>
      )}
    </section>
  );

}

export default RunPanel;