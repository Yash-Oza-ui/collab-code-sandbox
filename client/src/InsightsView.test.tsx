// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import InsightsView from './InsightsView'

;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true

describe('Screen 5 InsightsView', () => {
  let container: HTMLDivElement
  let root: ReturnType<typeof createRoot> | null = null

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
  })

  afterEach(async () => {
    if (root) {
      await act(async () => { root?.unmount() })
      root = null
    }
    container.remove()
  })

  it('renders 4 tiles, enforces AI consent modal before calling POST /v1/analyses, and handles Back', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 202,
      json: async () => ({ request_id: 'r1', analysis_id: 'a1', status: 'accepted' }),
    })
    const onBack = vi.fn()

    root = createRoot(container)
    act(() => {
      root?.render(
        <InsightsView
          roomId="room-insights-1"
          language="python"
          getCode={() => 'for i in range(n):\n  pass'}
          roomAiEnabled={true}
          activeRun={null}
          analysisResults={{}}
          getSessionId={() => 'sess-123'}
          fetchFn={fetchMock as unknown as typeof fetch}
          executionApiUrl="http://exec.test"
          onBack={onBack}
        />,
      )
    })

    expect(container.querySelectorAll('.insights-tile')).toHaveLength(4)

    act(() => {
      ;(container.querySelector('[data-testid="insight-action-complexity"]') as HTMLButtonElement).click()
    })
    expect(container.querySelector('[role="alertdialog"]')?.textContent).toContain('Send code to an AI service?')
    expect(fetchMock).not.toHaveBeenCalled()

    await act(async () => {
      ;(container.querySelector('[data-testid="insights-allow-consent"]') as HTMLButtonElement).click()
    })
    expect(fetchMock).toHaveBeenCalledWith(
      'http://exec.test/v1/analyses',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({ 'X-Session-Id': 'sess-123' }),
      }),
    )

    act(() => {
      ;(container.querySelector('[data-testid="insights-back-button"]') as HTMLButtonElement).click()
    })
    expect(onBack).toHaveBeenCalledTimes(1)
  })

  it('blocks AI request when Host turned AI off and saves minimized failing test case', async () => {
    const onSaveTestCase = vi.fn().mockResolvedValue(undefined)
    const fetchMock = vi.fn()

    root = createRoot(container)
    act(() => {
      root?.render(
        <InsightsView
          roomId="room-insights-2"
          language="python"
          getCode={() => 'print(1)'}
          roomAiEnabled={false}
          activeRun={null}
          analysisResults={{
            req1: {
              type: 'analysis-result',
              request_id: 'req1',
              analysis_id: 'a2',
              room_id: 'room-insights-2',
              task: 'failing_input',
              status: 'ok',
              ai_step: { status: 'skipped', error_code: null },
              message: 'Shrunk to 2 chars',
              result: {
                minimized_input: '1\n10',
                failure_type: 'crash',
                test_case: { input: '1\n10', failure_type: 'crash', expected_output: null, language: 'python' },
              },
            },
          }}
          fetchFn={fetchMock as unknown as typeof fetch}
          onBack={vi.fn()}
          onSaveTestCase={onSaveTestCase}
        />,
      )
    })

    act(() => {
      ;(container.querySelector('[data-testid="insight-action-complexity"]') as HTMLButtonElement).click()
    })
    expect(container.querySelector('[data-testid="insights-status-message"]')?.textContent).toContain('Host has turned AI off')
    expect(fetchMock).not.toHaveBeenCalled()

    act(() => {
      ;(container.querySelector('[data-testid="insight-tile-fail"]') as HTMLButtonElement).click()
    })
    expect(container.querySelector('[data-testid="insight-minimized-input"]')?.textContent).toBe('1\n10')

    await act(async () => {
      ;(Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('Save as test case')) as HTMLButtonElement).click()
    })
    expect(onSaveTestCase).toHaveBeenCalledWith({ input: '1\n10', failure_type: 'crash', expected_output: null, language: 'python' })
  })

  it('supports sandbox fix verification, slowdown baseline diff, crash memory check progression, and project logo', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 202,
      json: async () => ({ request_id: 'r2', analysis_id: 'a2', status: 'accepted' }),
    })
    const onRunSlowdownCheck = vi.fn().mockResolvedValue(undefined)
    const onVerifyFixInSandbox = vi.fn().mockResolvedValue({ ok: true, ms: 3 })

    root = createRoot(container)
    act(() => {
      root?.render(
        <InsightsView
          roomId="room-insights-3"
          language="cpp"
          getCode={() => 'line1\nif need in list(seen):'}
          roomAiEnabled={true}
          activeRun={null}
          analysisResults={{
            c1: {
              type: 'analysis-result',
              request_id: 'c1',
              analysis_id: 'ac1',
              room_id: 'room-insights-3',
              task: 'complexity',
              status: 'ok',
              ai_step: { status: 'ok', error_code: null },
              message: 'Quadratic complexity',
              result: {
                estimated_complexity: 'O(n^2)',
                growth_rate: 1.97,
                timeout_at_size: 36000,
                suggested_fix: 'seen = set()',
              },
            },
            s1: {
              type: 'analysis-result',
              request_id: 's1',
              analysis_id: 'as1',
              room_id: 'room-insights-3',
              task: 'slowdown',
              status: 'ok',
              ai_step: { status: 'skipped', error_code: null },
              message: 'Run is slower',
              result: {
                is_slowdown: true,
                slowdown_factor: 8.8,
                baseline: { median_ms: 40, mad_ms: 1.5, sample_count: 5 },
                changed_lines: [{ line: 2 }],
              },
            },
          }}
          fetchFn={fetchMock as unknown as typeof fetch}
          onBack={vi.fn()}
          onRunSlowdownCheck={onRunSlowdownCheck}
          onVerifyFixInSandbox={onVerifyFixInSandbox}
        />,
      )
    })

    expect(container.querySelector('.insights-top')?.textContent).toContain('CollabCode')

    await act(async () => {
      ;(container.querySelector('[data-testid="insight-verify-fix"]') as HTMLButtonElement).click()
    })
    expect(onVerifyFixInSandbox).toHaveBeenCalledWith('seen = set()')
    expect(container.textContent).toContain('Verified: 3 ms')

    act(() => {
      ;(container.querySelector('[data-testid="insight-tile-slow"]') as HTMLButtonElement).click()
    })
    expect(container.textContent).toContain('8.8 times slower than usual')
    expect(container.textContent).toContain('+ 2: if need in list(seen):')

    await act(async () => {
      ;(container.querySelector('[data-testid="insight-action-slowdown"]') as HTMLButtonElement).click()
    })
    expect(onRunSlowdownCheck).toHaveBeenCalledWith(false)

    act(() => {
      ;(container.querySelector('[data-testid="insight-tile-crash"]') as HTMLButtonElement).click()
    })
    await act(async () => {
      ;(container.querySelector('[data-testid="insight-action-memory-check"]') as HTMLButtonElement).click()
    })
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/v1/analyses'),
      expect.objectContaining({
        method: 'POST',
        body: expect.stringContaining('"task":"crash_explanation"'),
      }),
    )
    expect(container.querySelector('[data-testid="insight-action-crash"]')?.textContent).toContain('Explain and suggest a fix with AI')
  })

  it('persists controlled consent across remounts, sends rules_first flags, renders real medians, and hides fake sample bars on error', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 202,
      json: async () => ({ request_id: 'r3', analysis_id: 'a3', status: 'accepted' }),
    })

    let persistedConsent = false
    const onConsentChange = vi.fn((next: boolean) => {
      persistedConsent = next
    })

    root = createRoot(container)
    act(() => {
      root?.render(
        <InsightsView
          roomId="room-insights-4"
          language="python"
          getCode={() => 'for i in range(n):\n  for j in range(n):\n    pass'}
          roomAiEnabled={true}
          consent={persistedConsent}
          onConsentChange={onConsentChange}
          activeRun={null}
          analysisResults={{}}
          executionApiUrl="http://exec.test"
          getSessionId={() => 'sess-456'}
          fetchFn={fetchMock as unknown as typeof fetch}
          onBack={vi.fn()}
        />,
      )
    })

    await act(async () => {
      ;(container.querySelector('[data-testid="insight-action-measure"]') as HTMLButtonElement).click()
    })
    expect(JSON.parse((fetchMock.mock.calls[0]?.[1] as RequestInit).body as string)).toMatchObject({
      task: 'complexity',
      consent: false,
      rules_first: true,
    })

    await act(async () => {
      ;(container.querySelector('[data-testid="insight-action-complexity"]') as HTMLButtonElement).click()
    })
    await act(async () => {
      ;(container.querySelector('[data-testid="insights-allow-consent"]') as HTMLButtonElement).click()
    })
    expect(onConsentChange).toHaveBeenCalledWith(true)
    expect(persistedConsent).toBe(true)
    expect(JSON.parse((fetchMock.mock.calls[1]?.[1] as RequestInit).body as string)).toMatchObject({
      task: 'complexity',
      consent: true,
      rules_first: false,
    })

    // Simulate closing and reopening Insights with persisted session consent and real medians result
    await act(async () => {
      root?.unmount()
    })
    root = createRoot(container)
    act(() => {
      root?.render(
        <InsightsView
          roomId="room-insights-4"
          language="python"
          getCode={() => 'for i in range(n):\n  for j in range(n):\n    pass'}
          roomAiEnabled={true}
          consent={persistedConsent}
          onConsentChange={onConsentChange}
          activeRun={null}
          analysisResults={{
            reqReal: {
              type: 'analysis-result',
              request_id: 'reqReal',
              analysis_id: 'ar1',
              room_id: 'room-insights-4',
              task: 'complexity',
              status: 'ok',
              ai_step: { status: 'ok', error_code: null },
              message: 'Time complexity estimated as O(n^2).',
              result: {
                estimated_complexity: 'O(n^2)',
                growth_rate: 2.01,
                r2_score: 0.998,
                medians: { '100': 4.2, '200': 16.5, '400': 65.0 },
                suggested_fix: 'print(n * n)',
                patch_runtime_ms: 2.1,
                original_runtime_ms: 65.0,
              },
            },
          }}
          executionApiUrl="http://exec.test"
          getSessionId={() => 'sess-456'}
          fetchFn={fetchMock as unknown as typeof fetch}
          onBack={vi.fn()}
        />,
      )
    })

    expect(container.querySelector('[data-testid="insights-consent-toggle"]')?.textContent).toBe('Withdraw consent')
    expect(container.textContent).toContain('n = 100')
    expect(container.textContent).toContain('4.2 ms')
    expect(container.textContent).toContain('Verified: 2 ms instead of 65 ms')
    expect(container.querySelector('[data-testid="insight-action-measure"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="insight-action-complexity"]')).not.toBeNull()

    // Fallback error without measurements must NOT show hardcoded 1,000 -> 4 ms sample bars
    act(() => {
      root?.render(
        <InsightsView
          roomId="room-insights-4"
          language="python"
          getCode={() => 'bad syntax'}
          roomAiEnabled={true}
          consent={persistedConsent}
          onConsentChange={onConsentChange}
          activeRun={null}
          analysisResults={{
            reqErr: {
              type: 'analysis-result',
              request_id: 'reqErr',
              analysis_id: 'ar2',
              room_id: 'room-insights-4',
              task: 'complexity',
              status: 'fallback',
              ai_step: { status: 'skipped', error_code: 'PROVIDER_ERROR' },
              message: 'AI analysis could not be completed right now.',
              result: {},
            },
          }}
          onBack={vi.fn()}
        />,
      )
    })

    expect(container.textContent).toContain('Could not estimate time complexity')
    expect(container.textContent).not.toContain('n = 1,000')
  })

  it('does not claim Verified when backend reports verified: false with patch_runtime_ms', () => {
    root = createRoot(container)
    act(() => {
      root?.render(
        <InsightsView
          roomId="room-insights-5"
          language="python"
          getCode={() => 'print(1)'}
          roomAiEnabled={true}
          consent={true}
          activeRun={null}
          analysisResults={{
            reqUnverified: {
              type: 'analysis-result',
              request_id: 'reqUnverified',
              analysis_id: 'ar3',
              room_id: 'room-insights-5',
              task: 'complexity',
              status: 'ok',
              ai_step: { status: 'ok', error_code: null },
              message: 'Time complexity estimated as O(1).',
              result: {
                estimated_complexity: 'O(1)',
                growth_rate: 0.0,
                medians: { '100': 17.0, '200': 17.2, '400': 17.1 },
                suggested_fix: 'print(2)',
                verified: false,
                original_runtime_ms: 17.1,
                patch_runtime_ms: 17.0,
                verification_reason: 'Output mismatch on input \'100\': fix produced different output than original code.',
              },
            },
          }}
          onBack={vi.fn()}
        />,
      )
    })

    expect(container.textContent).not.toContain('Verified:')
    expect(container.textContent).toContain("Output mismatch on input '100'")
  })

  it('does not show Estimated complexity: O(1) when fit is poor and nested_loops rule fired', () => {
    root = createRoot(container)
    act(() => {
      root?.render(
        <InsightsView
          roomId="room-insights-6"
          language="python"
          getCode={() => 'for i in range(n):\n  for j in range(n):\n    pass'}
          roomAiEnabled={true}
          consent={false}
          activeRun={null}
          analysisResults={{
            reqPoorFit: {
              type: 'analysis-result',
              request_id: 'reqPoorFit',
              analysis_id: 'ar4',
              room_id: 'room-insights-6',
              task: 'complexity',
              status: 'fallback',
              ai_step: { status: 'skipped', error_code: 'CONSENT_MISSING' },
              message: 'AI analysis is unavailable because AI consent is turned off.',
              result: {
                estimated_complexity: 'O(1)',
                growth_rate: -0.02,
                r2_score: 0.357,
                is_poor_fit: true,
                medians: { '100': 18.0, '200': 17.0, '400': 17.0 },
                slow_patterns: [
                  {
                    pattern: 'nested_loops',
                    line: 2,
                    message: 'Nested loop detected at line 2: potential quadratic time complexity O(n^2).',
                  },
                ],
              },
            },
          }}
          onBack={vi.fn()}
        />,
      )
    })

    expect(container.textContent).not.toContain('Estimated complexity: O(1)')
    expect(container.textContent).toContain('Potential complexity: O(n^2)')
  })

  it('shows Slowdowns baseline message when consent is off, clears waiting status, and supports AI explanation after consent', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 202,
      json: async () => ({ request_id: 'r-ai-slow', analysis_id: 'a-ai-slow', status: 'accepted' }),
    })
    const onRunSlowdownCheck = vi.fn().mockResolvedValue('req-slow-1')

    root = createRoot(container)
    act(() => {
      root?.render(
        <InsightsView
          roomId="room-slow-ui"
          language="python"
          getCode={() => 'print(1)'}
          roomAiEnabled={true}
          consent={false}
          activeRun={{
            request_id: 'req-slow-1',
            room_id: 'room-slow-ui',
            language: 'python',
            stdout: '1\n',
            stderr: '',
            exit_code: 0,
            execution_time_ms: 25,
            peak_memory_mb: 12,
            timed_out: false,
            oom_killed: false,
            failure_kind: null,
            output_truncated: false,
            message: null,
            compile_time_ms: null,
          }}
          analysisResults={{}}
          runDurationsMs={[24, 26, 25]}
          executionApiUrl="http://exec.test"
          getSessionId={() => 'sess-slow'}
          fetchFn={fetchMock as unknown as typeof fetch}
          onBack={vi.fn()}
          onRunSlowdownCheck={onRunSlowdownCheck}
        />,
      )
    })

    act(() => {
      ;(container.querySelector('[data-testid="insight-tile-slow"]') as HTMLButtonElement).click()
    })
    await act(async () => {
      ;(container.querySelector('[data-testid="insight-action-slowdown"]') as HTMLButtonElement).click()
    })
    expect(container.querySelector('[data-testid="insights-status-message"]')?.textContent).toContain('Waiting for baseline analysis')

    // Baseline establishing result arrives with CONSENT_MISSING fallback envelope
    act(() => {
      root?.render(
        <InsightsView
          roomId="room-slow-ui"
          language="python"
          getCode={() => 'print(1)'}
          roomAiEnabled={true}
          consent={false}
          activeRun={{
            request_id: 'req-slow-1',
            room_id: 'room-slow-ui',
            language: 'python',
            stdout: '1\n',
            stderr: '',
            exit_code: 0,
            execution_time_ms: 25,
            peak_memory_mb: 12,
            timed_out: false,
            oom_killed: false,
            failure_kind: null,
            output_truncated: false,
            message: null,
            compile_time_ms: null,
          }}
          analysisResults={{
            'req-slow-1': {
              type: 'analysis-result',
              request_id: 'req-slow-1',
              analysis_id: 'as-1',
              room_id: 'room-slow-ui',
              task: 'slowdown',
              status: 'fallback',
              ai_step: { status: 'skipped', error_code: 'CONSENT_MISSING' },
              message: 'AI analysis is unavailable because AI consent is turned off.',
              result: {
                is_slowdown: false,
                slowdown_factor: 1.0,
                baseline: { median_ms: 25.0, mad_ms: 0.0, sample_count: 1 },
                changed_lines: [],
                comparison_available: false,
                comparison_note: null,
                analysis_message: 'Recorded run measurements. Baseline establishing (1 of 3 minimum samples collected).',
              },
            },
          }}
          runDurationsMs={[24, 26, 25]}
          executionApiUrl="http://exec.test"
          getSessionId={() => 'sess-slow'}
          fetchFn={fetchMock as unknown as typeof fetch}
          onBack={vi.fn()}
          onRunSlowdownCheck={onRunSlowdownCheck}
        />,
      )
    })

    expect(container.querySelector('h2')?.textContent).toContain('Baseline establishing (1 of 3 minimum samples collected)')
    expect(container.querySelector('h2')?.textContent).not.toContain('AI consent is turned off')
    expect(container.textContent).toContain('Baseline from 1 run on this input: median 25 ms (MAD 0 ms).')
    expect(container.textContent).not.toContain('Lines changed since the last normal run')
    expect(container.querySelector('[data-testid="insights-status-message"]')).toBeNull()

    // Flagged slowdown arrives without AI explanation yet -> user can click Explain slowdown with AI
    act(() => {
      root?.render(
        <InsightsView
          roomId="room-slow-ui"
          language="python"
          getCode={() => 'import time\ntime.sleep(0.4)'}
          roomAiEnabled={true}
          consent={false}
          activeRun={{
            request_id: 'req-slow-4',
            room_id: 'room-slow-ui',
            language: 'python',
            stdout: '',
            stderr: '',
            exit_code: 0,
            execution_time_ms: 410,
            peak_memory_mb: 12,
            timed_out: false,
            oom_killed: false,
            failure_kind: null,
            output_truncated: false,
            message: null,
            compile_time_ms: null,
          }}
          analysisResults={{
            'req-slow-4': {
              type: 'analysis-result',
              request_id: 'req-slow-4',
              analysis_id: 'as-4',
              room_id: 'room-slow-ui',
              task: 'slowdown',
              status: 'fallback',
              ai_step: { status: 'skipped', error_code: 'CONSENT_MISSING' },
              message: 'AI analysis is unavailable because AI consent is turned off.',
              result: {
                is_slowdown: true,
                slowdown_factor: 16.4,
                baseline: { median_ms: 25.0, mad_ms: 1.0, sample_count: 3 },
                changed_lines: [{ line: 2 }],
                comparison_available: true,
                comparison_note: null,
                analysis_message: 'Execution runtime was 16.4x slower than normal baseline.',
              },
            },
          }}
          runDurationsMs={[24, 26, 25, 410]}
          executionApiUrl="http://exec.test"
          getSessionId={() => 'sess-slow'}
          fetchFn={fetchMock as unknown as typeof fetch}
          onBack={vi.fn()}
          onRunSlowdownCheck={onRunSlowdownCheck}
        />,
      )
    })

    act(() => {
      ;(container.querySelector('[data-testid="insight-action-slowdown-ai"]') as HTMLButtonElement).click()
    })
    await act(async () => {
      ;(container.querySelector('[data-testid="insights-allow-consent"]') as HTMLButtonElement).click()
    })
    expect(fetchMock).toHaveBeenCalledWith(
      'http://exec.test/v1/analyses',
      expect.objectContaining({
        method: 'POST',
        body: expect.stringContaining('"task":"slowdown"'),
      }),
    )
  })

  it('sends program stdin on crash_explanation, clears statusMsg on result, and surfaces AI fallback message alongside summary', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 202,
      json: async () => ({ request_id: 'r-crash', analysis_id: 'a-crash', status: 'accepted' }),
    })

    root = createRoot(container)
    act(() => {
      root?.render(
        <InsightsView
          roomId="room-crash-1"
          language="cpp"
          getCode={() => 'std::vector<int> v(3);'}
          stdin="10"
          consent={true}
          roomAiEnabled={true}
          activeRun={{
            request_id: 'run-1',
            room_id: 'room-crash-1',
            language: 'cpp',
            stdout: '',
            stderr: 'normal run stderr',
            exit_code: 139,
            execution_time_ms: 5,
            peak_memory_mb: 1,
            timed_out: false,
            oom_killed: false,
            failure_kind: 'non_zero_exit',
            output_truncated: false,
            message: 'Exited non-zero',
            compile_time_ms: 100,
          }}
          analysisResults={{}}
          executionApiUrl="http://exec.test"
          getSessionId={() => 'sess-crash'}
          fetchFn={fetchMock as unknown as typeof fetch}
          onBack={vi.fn()}
        />,
      )
    })

    act(() => {
      ;(container.querySelector('[data-testid="insight-tile-crash"]') as HTMLButtonElement).click()
    })
    await act(async () => {
      ;(container.querySelector('[data-testid="insight-action-memory-check"]') as HTMLButtonElement).click()
    })
    const firstBody = JSON.parse((fetchMock.mock.calls[0]?.[1] as RequestInit).body as string) as {
      request_id: string
      stdin: string
    }
    expect(firstBody.stdin).toBe('10')
    expect(container.querySelector('[data-testid="insights-status-message"]')?.textContent).toContain('Analysis started')

    // Simulate analysis-result arriving with deterministic sanitizer summary + AI PROVIDER_ERROR fallback
    act(() => {
      root?.render(
        <InsightsView
          roomId="room-crash-1"
          language="cpp"
          getCode={() => 'std::vector<int> v(3);'}
          stdin="10"
          consent={true}
          roomAiEnabled={true}
          activeRun={null}
          analysisResults={{
            [firstBody.request_id]: {
              type: 'analysis-result',
              request_id: firstBody.request_id,
              analysis_id: 'a-crash',
              room_id: 'room-crash-1',
              task: 'crash_explanation',
              status: 'fallback',
              ai_step: { status: 'skipped', error_code: 'PROVIDER_ERROR' },
              message: 'AI analysis could not be completed right now.',
              result: {
                error_type: 'heap-buffer-overflow',
                line_number: 4,
                summary: 'Detected heap-buffer-overflow at line 4.',
                explanation: null,
                suggested_fix: null,
              },
            },
          }}
          executionApiUrl="http://exec.test"
          getSessionId={() => 'sess-crash'}
          fetchFn={fetchMock as unknown as typeof fetch}
          onBack={vi.fn()}
        />,
      )
    })

    expect(container.querySelector('[data-testid="insights-status-message"]')).toBeNull()
    expect(container.textContent).toContain('heap-buffer-overflow on line 4')
    expect(container.textContent).toContain('Detected heap-buffer-overflow at line 4.')
    expect(container.querySelector('[data-testid="crash-fallback-message"]')?.textContent).toBe(
      'AI analysis could not be completed right now.',
    )
  })

  it('keeps the crash action button visible after an AI explanation renders and allows rechecking', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 202,
      json: async () => ({ request_id: 'r-recheck', analysis_id: 'a-recheck', status: 'accepted' }),
    })

    root = createRoot(container)
    act(() => {
      root?.render(
        <InsightsView
          roomId="room-crash-recheck"
          language="cpp"
          getCode={() => 'std::vector<int> v(3);\nfor (int i = 0; i <= 3; ++i) v[i] = i;'}
          consent={true}
          roomAiEnabled={true}
          activeRun={{
            request_id: 'run-1',
            room_id: 'room-crash-recheck',
            language: 'cpp',
            stdout: '',
            stderr: '',
            exit_code: 0,
            execution_time_ms: 4,
            peak_memory_mb: 1,
            timed_out: false,
            oom_killed: false,
            failure_kind: null,
            output_truncated: false,
            message: null,
            compile_time_ms: 80,
          }}
          analysisResults={{
            c1: {
              type: 'analysis-result',
              request_id: 'c1',
              analysis_id: 'ac-recheck',
              room_id: 'room-crash-recheck',
              task: 'crash_explanation',
              status: 'ok',
              ai_step: { status: 'ok', error_code: null },
              message: 'Detected heap-buffer-overflow at line 2.',
              result: {
                error_type: 'heap-buffer-overflow',
                line_number: 2,
                summary: 'Detected heap-buffer-overflow at line 2.',
                explanation: 'The loop condition i <= 3 writes past the 3-element vector.',
                suggested_fix: 'for (int i = 0; i < 3; ++i) v[i] = i;',
              },
            },
          }}
          executionApiUrl="http://exec.test"
          getSessionId={() => 'sess-recheck'}
          fetchFn={fetchMock as unknown as typeof fetch}
          onBack={vi.fn()}
        />,
      )
    })

    act(() => {
      ;(container.querySelector('[data-testid="insight-tile-crash"]') as HTMLButtonElement).click()
    })

    expect(container.textContent).toContain('The loop condition i <= 3 writes past the 3-element vector.')
    expect(container.textContent).toContain('for (int i = 0; i < 3; ++i) v[i] = i;')

    const recheckBtn = container.querySelector('[data-testid="insight-action-crash"]') as HTMLButtonElement | null
    expect(recheckBtn).not.toBeNull()
    expect(recheckBtn?.disabled).toBe(false)
    expect(recheckBtn?.textContent).toBe('Recheck with AI')

    await act(async () => {
      recheckBtn?.click()
    })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(JSON.parse((fetchMock.mock.calls[0]?.[1] as RequestInit).body as string)).toMatchObject({
      task: 'crash_explanation',
      consent: true,
    })
  })

  it('clears stale crash explanation when activeRun or code changes and resets to ready-to-check state', async () => {
    const onClearTaskResult = vi.fn()
    const buggyCode = 'std::vector<int> v(3);\nfor (int i = 0; i <= 3; ++i) v[i] = i;'
    const fixedCode = 'std::vector<int> v(3);\nfor (int i = 0; i < 3; ++i) v[i] = i;'
    const staleCrashResults = {
      c1: {
        type: 'analysis-result' as const,
        request_id: 'c1',
        analysis_id: 'ac-stale',
        room_id: 'room-crash-reset',
        task: 'crash_explanation',
        status: 'ok' as const,
        ai_step: { status: 'ok' as const, error_code: null },
        message: 'Detected heap-buffer-overflow at line 2.',
        result: {
          error_type: 'heap-buffer-overflow',
          line_number: 2,
          summary: 'Detected heap-buffer-overflow at line 2.',
          explanation: 'Out-of-bounds vector write on line 2.',
          suggested_fix: 'for (int i = 0; i < 3; ++i) v[i] = i;',
        },
      },
    }
    const makeRun = (id: string) => ({
      request_id: id,
      room_id: 'room-crash-reset',
      language: 'cpp',
      stdout: '',
      stderr: '',
      exit_code: 0,
      execution_time_ms: 4,
      peak_memory_mb: 1,
      timed_out: false,
      oom_killed: false,
      failure_kind: null,
      output_truncated: false,
      message: null,
      compile_time_ms: 80,
    })

    root = createRoot(container)
    act(() => {
      root?.render(
        <InsightsView
          roomId="room-crash-reset"
          language="cpp"
          getCode={() => buggyCode}
          consent={true}
          roomAiEnabled={true}
          activeRun={makeRun('run-1')}
          analysisResults={staleCrashResults}
          onClearTaskResult={onClearTaskResult}
          onBack={vi.fn()}
        />,
      )
    })

    act(() => {
      ;(container.querySelector('[data-testid="insight-tile-crash"]') as HTMLButtonElement).click()
    })
    expect(container.textContent).toContain('Out-of-bounds vector write on line 2.')

    // Case 1: New run completes (activeRun changes to run-2) -> clears stale explanation
    await act(async () => {
      root?.render(
        <InsightsView
          roomId="room-crash-reset"
          language="cpp"
          getCode={() => buggyCode}
          consent={true}
          roomAiEnabled={true}
          activeRun={makeRun('run-2')}
          analysisResults={staleCrashResults}
          onClearTaskResult={onClearTaskResult}
          onBack={vi.fn()}
        />,
      )
    })

    expect(onClearTaskResult).toHaveBeenCalledWith('crash_explanation')
    expect(container.textContent).not.toContain('Out-of-bounds vector write on line 2.')
    expect(container.querySelector('[data-testid="insight-action-crash"]')?.textContent).toBe('Explain and suggest a fix with AI')

    // Case 2: New crash result arrives for run-2, then user edits code -> clears stale explanation
    onClearTaskResult.mockClear()
    const freshResults = {
      c2: {
        ...staleCrashResults.c1,
        request_id: 'c2',
        result: {
          ...staleCrashResults.c1.result,
          explanation: 'Second explanation before edit.',
        },
      },
    }
    await act(async () => {
      root?.render(
        <InsightsView
          roomId="room-crash-reset"
          language="cpp"
          getCode={() => buggyCode}
          consent={true}
          roomAiEnabled={true}
          activeRun={makeRun('run-2')}
          analysisResults={freshResults}
          onClearTaskResult={onClearTaskResult}
          onBack={vi.fn()}
        />,
      )
    })
    expect(container.textContent).toContain('Second explanation before edit.')

    await act(async () => {
      root?.render(
        <InsightsView
          roomId="room-crash-reset"
          language="cpp"
          getCode={() => fixedCode}
          consent={true}
          roomAiEnabled={true}
          activeRun={makeRun('run-2')}
          analysisResults={freshResults}
          onClearTaskResult={onClearTaskResult}
          onBack={vi.fn()}
        />,
      )
    })

    expect(onClearTaskResult).toHaveBeenCalledWith('crash_explanation')
    expect(container.textContent).not.toContain('Second explanation before edit.')
    expect(container.querySelector('[data-testid="insight-action-crash"]')?.textContent).toBe('Explain and suggest a fix with AI')
  })
})
