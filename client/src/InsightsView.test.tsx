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

  it('clears the "Analysis started" status message once the matching WebSocket result arrives and renders no-AI rules', async () => {
    let capturedRequestId = ''
    const fetchMock = vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
      const parsed = JSON.parse(String(init?.body ?? '{}')) as { request_id: string }
      capturedRequestId = parsed.request_id
      return {
        ok: true,
        status: 202,
        json: async () => ({ request_id: capturedRequestId, analysis_id: 'a-noai', status: 'accepted' }),
      }
    })

    root = createRoot(container)
    act(() => {
      root?.render(
        <InsightsView
          roomId="room-insights-noai"
          language="python"
          getCode={() => 'for i in range(n):\n  for j in range(i + 1, n):\n    pass'}
          roomAiEnabled={true}
          activeRun={null}
          analysisResults={{}}
          getSessionId={() => 'sess-noai'}
          fetchFn={fetchMock as unknown as typeof fetch}
          executionApiUrl="http://exec.test"
          onBack={vi.fn()}
        />,
      )
    })

    await act(async () => {
      ;(container.querySelector('[data-testid="insight-action-measure"]') as HTMLButtonElement).click()
    })

    expect(capturedRequestId).not.toBe('')
    expect(container.querySelector('[data-testid="insights-status-message"]')?.textContent).toBe(
      'Analysis started. Results will appear as soon as it finishes.',
    )

    act(() => {
      root?.render(
        <InsightsView
          roomId="room-insights-noai"
          language="python"
          getCode={() => 'for i in range(n):\n  for j in range(i + 1, n):\n    pass'}
          roomAiEnabled={true}
          activeRun={null}
          analysisResults={{
            [capturedRequestId]: {
              type: 'analysis-result',
              request_id: capturedRequestId,
              analysis_id: 'a-noai',
              room_id: 'room-insights-noai',
              task: 'complexity',
              status: 'fallback',
              ai_step: { status: 'skipped', error_code: 'CONSENT_MISSING' },
              message: 'AI analysis is unavailable because AI consent is turned off.',
              result: {
                estimated_complexity: 'no estimate',
                growth_rate: null,
                message: 'Analysis failed: repeated-run execution budget exceeded (RUN_BUDGET_EXCEEDED: aggregate_time_budget).',
                slow_patterns: [
                  { pattern: 'nested_loops', line: 2, message: 'Nested loop detected at line 2: potential quadratic time complexity O(n^2).' },
                ],
              },
            },
          }}
          getSessionId={() => 'sess-noai'}
          fetchFn={fetchMock as unknown as typeof fetch}
          executionApiUrl="http://exec.test"
          onBack={vi.fn()}
        />,
      )
    })

    expect(container.querySelector('[data-testid="insights-status-message"]')).toBeNull()
    expect(container.textContent).toContain('Estimated complexity: no estimate')
    expect(container.textContent).toContain('Nested loop detected at line 2')
    expect(container.textContent).toContain('(Found by rules without AI.)')
  })
})
