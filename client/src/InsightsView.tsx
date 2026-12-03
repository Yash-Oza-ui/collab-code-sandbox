import { useEffect, useRef, useState } from 'react'
import type { AnalysisResultMessage } from './awarenessWs'
import { CollabCodeLogo } from './CollabCodeLogo'
import { config } from './config'
import { executeRun, generateSecureUUID, type RunResponseData, type SavedSource } from './runCode'
import type { SavedTestCandidate } from './RunOutputPanel'

export type InsightTab = 'speed' | 'slow' | 'fail' | 'crash'

export interface InsightsViewProps {
  roomId: string
  language: string
  getCode: () => string
  failingInputSource?: SavedSource
  stdin?: string
  consent?: boolean
  onConsentChange?: (consent: boolean) => void
  roomAiEnabled: boolean | null
  activeRun: RunResponseData | null
  analysisResults: Record<string, AnalysisResultMessage>
  runDurationsMs?: number[]
  executionApiUrl?: string
  fetchFn?: typeof fetch
  getSessionId?: () => string
  onBack: () => void
  onClearTaskResult?: (task: string) => void
  onSaveTestCase?: (candidate: SavedTestCandidate) => Promise<void>
  onRunSlowdownCheck?: (consent: boolean) => Promise<string | void>
  onVerifyFixInSandbox?: (fixedCode: string) => Promise<{ ok: boolean; ms?: number; message?: string }>
}

const TILES: Array<{ id: InsightTab; task: string; title: string; color: string; d: string }> = [
  { id: 'speed', task: 'complexity', title: 'Speed and growth', color: 'var(--brand)', d: 'M4 19h16M6 16c5 0 9-3 12-11M14 5h4v4' },
  { id: 'slow', task: 'slowdown', title: 'Slowdowns', color: '#a84f00', d: 'M12 7v5l3 2M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z' },
  { id: 'fail', task: 'failing_input', title: 'Failing input', color: '#c2294a', d: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-4-4M11 8v3.5M11 14h.01' },
  { id: 'crash', task: 'crash_explanation', title: 'C and C++ crashes', color: 'var(--run)', d: 'M12 4l9 16H3zM12 10v4M12 17h.01' },
]

function formatSlowdownLabel(factor: unknown): string | null {
  return typeof factor === 'number' && Number.isFinite(factor) && factor > 0
    ? `${factor.toFixed(1)}`
    : null
}

/** Screen 5: AI Insights view wired to POST /v1/analyses, POST /v1/runs tasks, and live analysis-result updates. */
export default function InsightsView({
  roomId,
  language,
  getCode,
  failingInputSource,
  stdin = '',
  consent: controlledConsent,
  onConsentChange,
  roomAiEnabled,
  activeRun,
  analysisResults,
  runDurationsMs = [],
  executionApiUrl = config.executionApiUrl,
  fetchFn = fetch,
  getSessionId,
  onBack,
  onClearTaskResult,
  onSaveTestCase,
  onRunSlowdownCheck,
  onVerifyFixInSandbox,
}: InsightsViewProps) {
  const [tab, setTab] = useState<InsightTab>('speed')
  const [internalConsent, setInternalConsent] = useState(false)
  const consent = controlledConsent ?? internalConsent
  const setConsent = (next: boolean) => {
    if (controlledConsent === undefined) {
      setInternalConsent(next)
    }
    onConsentChange?.(next)
  }
  const [askingFor, setAskingFor] = useState<(() => void) | 'none' | null>(null)
  const [referenceSolution, setReferenceSolution] = useState('')
  const [statusMsg, setStatusMsg] = useState('')
  const [busyTask, setBusyTask] = useState<string | null>(null)
  const [pendingRequestIds, setPendingRequestIds] = useState<Record<string, string>>({})
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved'>('idle')
  const [checkedSanitizer, setCheckedSanitizer] = useState(false)
  const [verifyState, setVerifyState] = useState<{ busy: boolean; text: string | null }>({ busy: false, text: null })
  const [invalidatedCrashIds, setInvalidatedCrashIds] = useState<Record<string, true>>({})
  const crashSnapshotRef = useRef<{ requestId: string; code: string; language: string; runId: string | null } | null>(null)
  const pendingCrashSnapshotRef = useRef<{ requestId: string; code: string; language: string; runId: string | null } | null>(null)

  const latestByTask = (task: string) =>
    Object.values(analysisResults).reverse().find((r) => r.task === task)

  const complexityRes = latestByTask('complexity')
  const slowdownRes = latestByTask('slowdown')
  const failingRes = latestByTask('failing_input')
  const rawCrashRes = latestByTask('crash_explanation')
  const crashRes = rawCrashRes && !invalidatedCrashIds[rawCrashRes.request_id] ? rawCrashRes : undefined
  const activeRunId = ((activeRun as { run_id?: string } | null)?.run_id ?? activeRun?.request_id) ?? null
  const currentCode = getCode()
  const activeTabTask = TILES.find((t) => t.id === tab)?.task ?? 'complexity'
  const hasLiveAnalysis = Boolean(activeTabTask === 'crash_explanation' ? crashRes : latestByTask(activeTabTask))

  useEffect(() => {
    const completedTasks = Object.entries(pendingRequestIds)
      .filter(([, reqId]) => Boolean(analysisResults[reqId]))
      .map(([task]) => task)
    if (completedTasks.length === 0) return

    setPendingRequestIds((prev) => {
      const next = { ...prev }
      for (const task of completedTasks) delete next[task]
      return next
    })
    if (completedTasks.includes(activeTabTask)) {
      setStatusMsg((prev) =>
        prev === 'Analysis started. Results will appear as soon as it finishes.'
          || prev === 'Slowdown check run completed. Waiting for baseline analysis...'
          ? ''
          : prev,
      )
    }
  }, [activeTabTask, analysisResults, pendingRequestIds])

  useEffect(() => {
    if (!slowdownRes?.request_id) return
    setStatusMsg((prev) =>
      prev === 'Slowdown check run completed. Waiting for baseline analysis...' ? '' : prev,
    )
  }, [slowdownRes?.request_id])

  useEffect(() => {
    setVerifyState({ busy: false, text: null })
  }, [complexityRes?.request_id])

  useEffect(() => {
    const pendingSnap = pendingCrashSnapshotRef.current
    if (
      pendingSnap &&
      pendingRequestIds.crash_explanation === pendingSnap.requestId &&
      (pendingSnap.code !== currentCode ||
        pendingSnap.language !== language ||
        (activeRunId !== null && pendingSnap.runId !== activeRunId))
    ) {
      pendingCrashSnapshotRef.current = null
      setInvalidatedCrashIds((prev) => (prev[pendingSnap.requestId] ? prev : { ...prev, [pendingSnap.requestId]: true }))
      setPendingRequestIds((prev) => {
        if (!prev.crash_explanation) return prev
        const next = { ...prev }
        delete next.crash_explanation
        return next
      })
      setCheckedSanitizer(false)
      setStatusMsg('')
    }

    if (rawCrashRes && !invalidatedCrashIds[rawCrashRes.request_id]) {
      const snap = crashSnapshotRef.current
      if (!snap || snap.requestId !== rawCrashRes.request_id) {
        if (
          pendingSnap?.requestId === rawCrashRes.request_id &&
          (pendingSnap.code !== currentCode ||
            pendingSnap.language !== language ||
            (activeRunId !== null && pendingSnap.runId !== activeRunId))
        ) {
          crashSnapshotRef.current = null
          pendingCrashSnapshotRef.current = null
          setInvalidatedCrashIds((prev) => (prev[rawCrashRes.request_id] ? prev : { ...prev, [rawCrashRes.request_id]: true }))
          setCheckedSanitizer(false)
          setStatusMsg('')
          onClearTaskResult?.('crash_explanation')
          return
        }
        crashSnapshotRef.current = {
          requestId: rawCrashRes.request_id,
          code: currentCode,
          language,
          runId: activeRunId,
        }
        return
      }

      if (
        snap.code !== currentCode ||
        snap.language !== language ||
        (activeRunId !== null && snap.runId !== activeRunId)
      ) {
        crashSnapshotRef.current = null
        setInvalidatedCrashIds((prev) => (prev[rawCrashRes.request_id] ? prev : { ...prev, [rawCrashRes.request_id]: true }))
        setPendingRequestIds((prev) => {
          if (!prev.crash_explanation) return prev
          const next = { ...prev }
          delete next.crash_explanation
          return next
        })
        setCheckedSanitizer(false)
        setStatusMsg('')
        onClearTaskResult?.('crash_explanation')
      }
      return
    }

    if (!rawCrashRes && crashSnapshotRef.current !== null) {
      crashSnapshotRef.current = null
      setCheckedSanitizer(false)
      setStatusMsg('')
    }
  }, [activeRunId, currentCode, invalidatedCrashIds, language, onClearTaskResult, pendingRequestIds.crash_explanation, rawCrashRes])

  const submitAnalysis = async (task: string, withConsent: boolean, rulesFirst?: boolean) => {
    if (withConsent && roomAiEnabled === false) {
      setStatusMsg('The Host has turned AI off for this room. Measurements and rules still work.')
      return
    }
    const source = task === 'failing_input' ? failingInputSource : undefined
    const code = getCode()
    if (!source && !code.trim()) {
      setStatusMsg('Write some code first before starting analysis.')
      return
    }
    setBusyTask(task)
    if (task === 'failing_input') setSaveState('idle')
    setStatusMsg('')
    if (task === 'complexity') {
      setVerifyState({ busy: false, text: null })
    }
    try {
      const requestId = generateSecureUUID()
      const sid = getSessionId?.() ?? ''
      const res = await fetchFn(`${executionApiUrl.replace(/\/+$/, '')}/v1/analyses`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(sid ? { 'X-Session-Id': sid } : {}) },
        body: JSON.stringify({
          request_id: requestId,
          room_id: roomId,
          task,
          language: language.toLowerCase(),
          consent: withConsent,
          ...(typeof rulesFirst === 'boolean' ? { rules_first: rulesFirst } : {}),
          ...(source ? { source } : { code }),
          ...(task === 'failing_input'
            ? (referenceSolution.trim() ? { reference_solution: referenceSolution } : {})
            : { stdin, run_request_id: activeRun?.request_id }),
        }),
      })
      const body = (await res.json().catch(() => null)) as { error?: { code?: string; message?: string } } | null
      if (!res.ok) {
        if (body?.error?.code === 'AI_CAP_REACHED' || body?.error?.code === 'COST_CAP_REACHED' || res.status === 429) {
          setStatusMsg('AI is unavailable because the monthly limit is reached. Your run results are not affected.')
        } else {
          setStatusMsg(body?.error?.message || `Could not start analysis (HTTP ${res.status}).`)
        }
      } else {
        if (task === 'crash_explanation') {
          pendingCrashSnapshotRef.current = {
            requestId,
            code: getCode(),
            language,
            runId: activeRunId,
          }
        }
        setPendingRequestIds((prev) => ({ ...prev, [task]: requestId }))
        setStatusMsg('Analysis started. Results will appear as soon as it finishes.')
      }
    } catch {
      setStatusMsg('Analysis service is unavailable right now.')
    } finally {
      setBusyTask(null)
    }
  }

  const runWithAiConsent = (action: () => void) => {
    if (roomAiEnabled === false) {
      setStatusMsg('The Host has turned AI off for this room. Measurements and rules still work.')
      return
    }
    if (!consent) {
      setAskingFor(() => action)
      setStatusMsg('')
      return
    }
    action()
  }

  // --- Tab 1: Speed & growth (complexity) ---
  const compResult = complexityRes?.result as Record<string, unknown> | undefined
  const compGrowth = typeof compResult?.growth_rate === 'number' && Number.isFinite(compResult.growth_rate)
    ? compResult.growth_rate
    : null
  const compR2 = typeof compResult?.r2_score === 'number' && Number.isFinite(compResult.r2_score)
    ? compResult.r2_score
    : null
  const compPatterns = Array.isArray(compResult?.slow_patterns)
    ? (compResult.slow_patterns as Array<{ pattern?: string; line?: number; message?: string }>)
    : []
  const hasNestedLoopRule = compPatterns.some((p) => p.pattern === 'nested_loops')
  const isInconclusiveFlatFit = Boolean(
    compResult?.is_poor_fit === true && compGrowth !== null && compGrowth < 0.2,
  )
  const compMediansRaw = compResult?.medians
  const compMedianEntries = compMediansRaw && typeof compMediansRaw === 'object' && !Array.isArray(compMediansRaw)
    ? Object.entries(compMediansRaw as Record<string, unknown>)
        .map(([sizeKey, msVal]) => ({ size: Number(sizeKey), ms: typeof msVal === 'number' ? msVal : Number(msVal) }))
        .filter((item) => Number.isFinite(item.size) && Number.isFinite(item.ms))
        .sort((a, b) => a.size - b.size)
    : []
  const maxMeasuredMs = compMedianEntries.length > 0 ? Math.max(...compMedianEntries.map((e) => e.ms), 0.001) : 1
  const compSizes = compMedianEntries.length > 0
    ? compMedianEntries.map((e) => ({
        n: e.size.toLocaleString(),
        w: `${Math.max(4, Math.round((e.ms / maxMeasuredMs) * 100))}%`,
        ms: `${e.ms < 10 ? e.ms.toFixed(1) : Math.round(e.ms)} ms`,
      }))
    : compGrowth !== null
      ? [1000, 2000, 4000].map((n) => {
          const rel = Math.pow(n / 4000, Math.max(0.2, Math.min(compGrowth, 3)))
          const pct = Math.max(4, Math.round(rel * 100))
          const ms = Math.max(1, Math.round(rel * 61))
          return { n: n.toLocaleString(), w: `${pct}%`, ms: `${ms} ms` }
        })
      : !complexityRes
        ? [
            { n: '1,000', w: '4%', ms: '4 ms' },
            { n: '2,000', w: '25%', ms: '15 ms' },
            { n: '4,000', w: '100%', ms: '61 ms' },
          ]
        : []
  const compFix = (compResult?.suggested_fix as string | undefined) || null
  const compAnalysisMessage = typeof compResult?.analysis_message === 'string' && compResult.analysis_message.trim()
    ? compResult.analysis_message.trim()
    : null
  const compVerificationReason = typeof compResult?.verification_reason === 'string' && compResult.verification_reason.trim()
    ? compResult.verification_reason.trim()
    : null
  const compTimeoutAt = compResult?.timeout_at_size ?? compResult?.projected_timeout_input_size
  const backendVerifiedFlag = typeof compResult?.verified === 'boolean'
    ? compResult.verified
    : typeof complexityRes?.ai_step?.verified === 'boolean'
      ? (complexityRes.ai_step.verified as boolean)
      : null
  const backendVerifiedMs = typeof compResult?.patch_runtime_ms === 'number'
    ? Math.round(compResult.patch_runtime_ms)
    : typeof complexityRes?.ai_step?.patch_runtime_ms === 'number'
      ? Math.round(complexityRes.ai_step.patch_runtime_ms as number)
      : null
  const backendOrigMs = typeof compResult?.original_runtime_ms === 'number'
    ? Math.round(compResult.original_runtime_ms)
    : typeof complexityRes?.ai_step?.original_runtime_ms === 'number'
      ? Math.round(complexityRes.ai_step.original_runtime_ms as number)
      : null
  const verifiedText = verifyState.text
    || (backendVerifiedFlag !== false && backendVerifiedMs !== null
      ? backendOrigMs !== null
        ? `Verified: ${backendVerifiedMs} ms instead of ${backendOrigMs} ms`
        : `Verified: ${backendVerifiedMs} ms`
      : null)

  const handleVerifyFix = async () => {
    if (!compFix || verifyState.busy) return
    setVerifyState({ busy: true, text: null })
    try {
      if (onVerifyFixInSandbox) {
        const res = await onVerifyFixInSandbox(compFix)
        setVerifyState({
          busy: false,
          text: res.ok
            ? `Verified: ${typeof res.ms === 'number' ? `${Math.round(res.ms)} ms` : 'Passed'}${backendOrigMs !== null && typeof res.ms === 'number' ? ` instead of ${backendOrigMs} ms` : ''}`
            : res.message || 'Verification failed.',
        })
        return
      }
      const res = await executeRun({
        roomId,
        code: compFix,
        language,
        stdin,
        sessionId: getSessionId?.(),
        executionApiUrl,
        fetchFn,
      })
      if (res.ok) {
        const ms = Math.round(res.data.execution_time_ms)
        setVerifyState({
          busy: false,
          text: res.data.exit_code === 0 ? `Verified: ${ms} ms in sandbox` : `Patch exited with code ${res.data.exit_code}`,
        })
      } else {
        setVerifyState({ busy: false, text: res.error })
      }
    } catch {
      setVerifyState({ busy: false, text: 'Could not verify fix in sandbox right now.' })
    }
  }

  // --- Tab 2: Slowdowns ---
  const slowResult = slowdownRes?.result as Record<string, unknown> | undefined
  const slowFactorStr = formatSlowdownLabel(slowResult?.slowdown_factor)
  const slowBaseline = slowResult?.baseline as { median_ms?: number; mad_ms?: number; sample_count?: number } | undefined
  const slowChangedLines = Array.isArray(slowResult?.changed_lines)
    ? (slowResult.changed_lines as Array<{ line?: number; module_id?: string | null }>)
    : []
  const slowExplanation = typeof slowResult?.explanation === 'string' ? slowResult.explanation : null
  const slowAnalysisMessage = typeof slowResult?.analysis_message === 'string' && slowResult.analysis_message.trim()
    ? slowResult.analysis_message.trim()
    : null
  const slowComparisonNote = typeof slowResult?.comparison_note === 'string' && slowResult.comparison_note.trim()
    ? slowResult.comparison_note.trim()
    : null
  const bars = runDurationsMs.length > 0
    ? runDurationsMs.slice(-6)
    : slowBaseline?.median_ms
      ? [
          Math.round(slowBaseline.median_ms),
          Math.round(slowBaseline.median_ms),
          Math.round(slowBaseline.median_ms * (typeof slowResult?.slowdown_factor === 'number' ? slowResult.slowdown_factor : 1)),
        ]
      : !slowdownRes
        ? [38, 41, 40, 43, 39, 352]
        : []
  const maxBar = Math.max(...bars, 1)
  const codeLines = getCode().split('\n')

  // --- Tab 3: Failing input ---
  const failResult = failingRes?.result as Record<string, unknown> | undefined
  const failMin = failResult?.minimized_input as string | undefined
  const failOrigSize = typeof failResult?.original_size === 'number' ? failResult.original_size : null
  const failMinSize = typeof failResult?.minimized_size === 'number' ? failResult.minimized_size : null
  const failCandidate = failResult?.test_case as SavedTestCandidate | undefined
  const failTypeLabel = typeof failResult?.failure_type === 'string'
    ? failResult.failure_type.replace('_', ' ')
    : 'Failure'

  // --- Tab 4: C and C++ crashes ---
  const crashResult = crashRes?.result as Record<string, unknown> | undefined
  const crashErrorType = typeof crashResult?.error_type === 'string' ? crashResult.error_type : null
  const crashLine = typeof crashResult?.line_number === 'number' ? crashResult.line_number : null
  const crashSummary = typeof crashResult?.summary === 'string' ? crashResult.summary : null
  const crashExpl = (crashResult?.explanation as string | undefined) || null
  const crashFix = (crashResult?.suggested_fix as string | undefined) || null
  const crashReadyForAi = checkedSanitizer || Boolean(crashErrorType || crashSummary)
  const crashSnippet = activeRun?.stderr?.trim()
    || (language.toLowerCase() === 'c' || language.toLowerCase() === 'cpp' ? getCode().trim() : '')
    || '5   std::vector<int> v(3);\n6   for (int i = 0; i <= 3; ++i) v[i] = i;'

  const handleSlowdownTrigger = async () => {
    setStatusMsg('')
    if (onRunSlowdownCheck) {
      setBusyTask('slowdown')
      try {
        const reqId = await onRunSlowdownCheck(consent)
        if (typeof reqId === 'string' && reqId && !analysisResults[reqId]) {
          setPendingRequestIds((prev) => ({ ...prev, slowdown: reqId }))
        }
        setStatusMsg(
          typeof reqId === 'string' && reqId && analysisResults[reqId]
            ? ''
            : 'Slowdown check run completed. Waiting for baseline analysis...',
        )
      } catch {
        setStatusMsg('Could not run slowdown check.')
      } finally {
        setBusyTask(null)
      }
      return
    }
    await submitAnalysis('slowdown', consent)
  }

  return (
    <div className="insights-page" data-testid="insights-view">
      <header className="insights-row insights-top">
        <button type="button" className="btn quiet" data-testid="insights-back-button" onClick={onBack}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M15 5l-7 7 7 7" />
          </svg>
          <span>Back to room</span>
        </button>
        <span className="divider" aria-hidden="true" />
        <CollabCodeLogo variant="compact" size={26} />
        <div className="insights-row" style={{ marginLeft: 'auto', gap: 8 }}>
          <span style={{ fontSize: 14, color: 'var(--muted)' }}>
            {consent ? 'AI allowed for this session' : 'No code has been shared with AI'}
          </span>
          <button
            type="button"
            className="btn tonal"
            data-testid="insights-consent-toggle"
            onClick={() => {
              if (consent) {
                setConsent(false)
                setVerifyState({ busy: false, text: null })
                setStatusMsg('AI consent withdrawn for this session. Measurements and rules still work.')
              } else {
                setAskingFor('none')
              }
            }}
          >
            {consent ? 'Withdraw consent' : 'Review consent'}
          </button>
        </div>
      </header>

      <main className="insights-main">
        <h1 style={{ margin: 0, fontSize: 20, fontWeight: 700 }}>Insights</h1>
        <nav className="insights-tiles" aria-label="Analyses">
          {TILES.map((t) => (
            <button
              key={t.id}
              type="button"
              className="insights-tile"
              style={{ '--c': t.color } as React.CSSProperties}
              aria-current={tab === t.id ? 'true' : undefined}
              data-testid={`insight-tile-${t.id}`}
              onClick={() => { setTab(t.id); setStatusMsg('') }}
            >
              <span className="insights-ic" style={{ background: t.color }}>
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d={t.d} />
                </svg>
              </span>
              <span>{t.title}</span>
            </button>
          ))}
        </nav>

        <section className="insights-card" aria-live="polite">
          {tab === 'speed' && (
            <>
              <h2>
                {compResult?.estimated_complexity && compResult.estimated_complexity !== 'no estimate'
                  ? isInconclusiveFlatFit
                    ? hasNestedLoopRule
                      ? 'Potential complexity: O(n^2) (nested loop detected)'
                      : 'Timing inconclusive (possible O(1) or startup noise)'
                    : `Estimated complexity: ${String(compResult.estimated_complexity)}`
                  : complexityRes
                    ? 'Could not estimate time complexity'
                    : 'Double the input, wait four times longer'}
              </h2>
              {compSizes.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  {compSizes.map((z) => (
                    <div key={z.n} style={{ display: 'flex', alignItems: 'center', gap: 14 }}>
                      <span style={{ width: 88, flex: 'none', color: 'var(--muted)' }}>n = {z.n}</span>
                      <span style={{ flex: 1 }}>
                        <span className="insights-grow-bar" style={{ width: z.w }} />
                      </span>
                      <strong style={{ width: 64, textAlign: 'right' }}>{z.ms}</strong>
                    </div>
                  ))}
                </div>
              )}
              <p style={{ color: 'var(--muted)' }}>
                {complexityRes ? (
                  <>
                    {compGrowth !== null && (
                      <>
                        Growth is about n<sup>{compGrowth.toFixed(2)}</sup>
                        {compTimeoutAt && compTimeoutAt !== 'limit not reached' ? `, hitting the 5 s limit near n = ${String(compTimeoutAt)}` : ''}
                        {compR2 !== null ? ` (R² = ${compR2.toFixed(3)})` : ''}.{' '}
                      </>
                    )}
                    {compPatterns[0]?.message
                      ? `${compPatterns[0].message} (Found by rules without AI.) `
                      : null}
                    {compAnalysisMessage || complexityRes.message}
                    {compAnalysisMessage && complexityRes.status === 'fallback' && complexityRes.message && complexityRes.message !== compAnalysisMessage && complexityRes.ai_step?.error_code !== 'CONSENT_MISSING'
                      ? ` — ${complexityRes.message}`
                      : null}
                  </>
                ) : (
                  <>
                    Growth is about n<sup>1.97</sup>, so a run hits the 5 s limit near n = 36,000. The cause is a loop inside a loop on lines 3 and 4, found by rules without AI.
                  </>
                )}
              </p>
              {compFix && (
                <>
                  <pre className="insights-code mono">{compFix}</pre>
                  <div className="insights-row">
                    <button
                      type="button"
                      className="btn primary"
                      data-testid="insight-verify-fix"
                      disabled={verifyState.busy}
                      onClick={() => void handleVerifyFix()}
                    >
                      {verifyState.busy ? 'Testing fix...' : 'Test the fix in the sandbox'}
                    </button>
                    {verifiedText && <strong style={{ color: 'var(--run)' }}>{verifiedText}</strong>}
                  </div>
                  {!verifiedText && compVerificationReason && (
                    <p style={{ margin: 0, fontSize: 13, color: 'var(--muted)' }}>{compVerificationReason}</p>
                  )}
                </>
              )}
              <div className="insights-row">
                <button
                  type="button"
                  className="btn tonal"
                  data-testid="insight-action-measure"
                  disabled={busyTask === 'complexity'}
                  onClick={() => void submitAnalysis('complexity', false, true)}
                >
                  {busyTask === 'complexity' ? 'Measuring...' : 'Measure growth (no AI)'}
                </button>
                <button
                  type="button"
                  className="btn primary"
                  data-testid="insight-action-complexity"
                  disabled={busyTask === 'complexity'}
                  onClick={() => runWithAiConsent(() => void submitAnalysis('complexity', true, false))}
                >
                  {busyTask === 'complexity' ? 'Analysing...' : 'Suggest a fix with AI'}
                </button>
              </div>
            </>
          )}

          {tab === 'slow' && (
            <>
              <h2>
                {slowdownRes
                  ? (slowResult?.is_slowdown && slowFactorStr
                      ? `Your last run was ${slowFactorStr} times slower than usual`
                      : slowAnalysisMessage || slowdownRes.message || 'Compare run speed against earlier runs')
                  : 'Your last run was 8.8 times slower than usual'}
              </h2>
              {bars.length > 0 && (
                <div role="img" aria-label="Recent run durations" className="insights-bars">
                  {bars.map((ms, idx) => (
                    <div key={idx} className="insights-bar-col">
                      <span style={{ fontSize: 13, color: 'var(--muted)' }}>{ms} ms</span>
                      <span
                        style={{
                          width: '100%',
                          height: Math.max(12, Math.round((ms / maxBar) * 140)),
                          background:
                            (slowResult?.is_slowdown && idx === bars.length - 1)
                              || (!slowdownRes && ms > maxBar * 0.6 && ms > 100)
                              ? '#e06c10'
                              : 'var(--line)',
                          borderRadius: '10px 10px 4px 4px',
                        }}
                      />
                    </div>
                  ))}
                </div>
              )}
              <p style={{ color: 'var(--muted)' }}>
                {!slowdownRes
                  ? 'Compared with earlier runs on the same input. This line changed since the last normal run:'
                  : slowResult?.is_slowdown
                    ? (slowChangedLines.length > 0
                        ? `Compared with earlier runs on the same input. Lines changed since the last normal run${slowComparisonNote ? ` (${slowComparisonNote})` : ':'}`
                        : slowComparisonNote || 'Compared with earlier runs on the same input. No lines changed since the last normal run.')
                    : (slowBaseline && typeof slowBaseline.sample_count === 'number'
                        ? `Baseline from ${slowBaseline.sample_count} run${slowBaseline.sample_count === 1 ? '' : 's'} on this input: median ${slowBaseline.median_ms ?? 0} ms${typeof slowBaseline.mad_ms === 'number' ? ` (MAD ${slowBaseline.mad_ms} ms)` : ''}.`
                        : slowAnalysisMessage || slowdownRes.message || 'Compare run speed against earlier runs.')}
              </p>
              {slowdownRes ? (
                slowChangedLines.length > 0 ? (
                  <pre className="insights-code mono">
                    {slowChangedLines.map((item, i) => {
                      const lineNum = typeof item.line === 'number' ? item.line : 0
                      const src = lineNum > 0 ? (codeLines[lineNum - 1] ?? '') : ''
                      return (
                        <div key={i} style={{ color: '#8ef0c0' }}>
                          {`+ ${lineNum}: ${src}`}
                        </div>
                      )
                    })}
                  </pre>
                ) : null
              ) : (
                <pre className="insights-code mono">
                  <span style={{ color: '#ffb3c1' }}>{'- if need in seen:\n'}</span>
                  <span style={{ color: '#8ef0c0' }}>{'+ if need in list(seen):'}</span>
                </pre>
              )}
              {slowExplanation && (
                <p style={{ padding: '16px 20px', borderRadius: 16, background: 'var(--brandsoft)' }}>
                  {slowExplanation}
                </p>
              )}
              <div className="insights-row">
                <button
                  type="button"
                  className="btn primary"
                  data-testid="insight-action-slowdown"
                  disabled={busyTask === 'slowdown'}
                  onClick={() => void handleSlowdownTrigger()}
                >
                  {busyTask === 'slowdown' ? 'Checking...' : 'Check slowdowns'}
                </button>
                {Boolean(slowResult?.is_slowdown) && !slowExplanation && activeRun?.request_id && (
                  <button
                    type="button"
                    className="btn tonal"
                    data-testid="insight-action-slowdown-ai"
                    disabled={busyTask === 'slowdown'}
                    onClick={() => runWithAiConsent(() => void submitAnalysis('slowdown', true))}
                  >
                    Explain slowdown with AI
                  </button>
                )}
              </div>
            </>
          )}

          {tab === 'fail' && (
            <>
              <details>
                <summary>Optional reference solution</summary>
                <label htmlFor="failing-reference">Correct standalone solution (same language)</label>
                <textarea id="failing-reference" className="insights-code mono" rows={6}
                  style={{ width: '100%' }} value={referenceSolution}
                  onChange={(event) => setReferenceSolution(event.target.value)} />
              </details>
              {failingRes?.status === 'fallback' && typeof failResult?.failure_found !== 'boolean' && (
                <p role="alert">{failingRes.message || 'Failing-input analysis is unavailable.'}</p>
              )}
              {typeof failResult?.failure_found === 'boolean' && failingRes?.ai_step?.status === 'skipped' && (
                <p role="status">AI generation skipped{failingRes.ai_step.error_code ? ` (${failingRes.ai_step.error_code})` : ''}. Deterministic results are shown.</p>
              )}
              {typeof failMin === 'string' ? (
                <>
                  <h2>This input breaks your code</h2>
                  <pre className="insights-code mono" data-testid="insight-minimized-input" style={{ fontSize: 22, lineHeight: '36px' }}>
                    {failMin}
                  </pre>
                  <p style={{ color: 'var(--muted)' }}>
                    <strong style={{ color: 'var(--danger)', textTransform: 'capitalize' }}>{failTypeLabel}.</strong>{' '}
                    {failOrigSize !== null && failMinSize !== null
                      ? `Shrunk from ${failOrigSize} characters to ${failMinSize}. `
                      : ''}
                    {failingRes?.message}
                  </p>
                  {failResult?.failure_type === 'wrong_output' && (
                    <div>
                      <h3>Expected output</h3>
                      <pre className="insights-code mono">{typeof failResult.expected_output === 'string' ? failResult.expected_output : 'Unavailable'}</pre>
                      <h3>Actual output</h3>
                      <pre className="insights-code mono">{typeof failResult.actual_output === 'string' ? failResult.actual_output : 'Unavailable'}</pre>
                    </div>
                  )}
                  <div className="insights-row">
                    {failCandidate && onSaveTestCase && (
                      <button
                        type="button"
                        className="btn primary"
                        disabled={saveState !== 'idle'}
                        onClick={async () => {
                          setSaveState('saving')
                          try {
                            await onSaveTestCase(failCandidate)
                            setSaveState('saved')
                          } catch {
                            setSaveState('idle')
                            setStatusMsg('Could not save test case.')
                          }
                        }}
                      >
                        {saveState === 'saved' ? 'Saved as test case' : saveState === 'saving' ? 'Saving...' : 'Save as test case'}
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn tonal"
                      data-testid="insight-action-failing"
                      disabled={busyTask === 'failing_input' || Boolean(pendingRequestIds.failing_input)}
                      onClick={() => void submitAnalysis('failing_input', consent)}
                    >
                      {(busyTask === 'failing_input' || pendingRequestIds.failing_input) ? 'Searching...' : 'Search again'}
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <h2>
                    {failingRes && failResult?.failure_found === false
                      ? 'No failing input found'
                      : 'Find the smallest input that breaks your code'}
                  </h2>
                  <p style={{ color: 'var(--muted)' }}>
                    {failingRes && failResult?.failure_found === false
                      ? failingRes.message || 'No failure found in the tested inputs; this does not prove correctness.'
                      : 'Tries edge cases such as empty input, zero and negative values. Without a reference solution it looks for crashes and timeouts only.'}
                  </p>
                  <div className="insights-row">
                    <button
                      type="button"
                      className="btn primary"
                      data-testid="insight-action-failing"
                      disabled={busyTask === 'failing_input' || Boolean(pendingRequestIds.failing_input)}
                      onClick={() => void submitAnalysis('failing_input', consent)}
                    >
                      {(busyTask === 'failing_input' || pendingRequestIds.failing_input) ? 'Searching...' : 'Search for a failing input'}
                    </button>
                  </div>
                </>
              )}
            </>
          )}

          {tab === 'crash' && (
            <>
              <h2>
                {!crashReadyForAi
                  ? 'This program crashed'
                  : crashErrorType
                    ? `${crashErrorType}${crashLine ? ` on line ${crashLine}` : ''}`
                    : crashRes
                      ? (crashSummary ? 'Memory check result' : 'No crash detected')
                      : pendingRequestIds.crash_explanation
                        ? 'Checking program with memory checks...'
                        : 'Out-of-bounds write on line 6'}
              </h2>
              <pre className="insights-code mono">{crashSnippet}</pre>
              {!crashReadyForAi ? (
                <div className="insights-row">
                  <button
                    type="button"
                    className="btn tonal"
                    data-testid="insight-action-memory-check"
                    disabled={busyTask === 'crash_explanation'}
                    onClick={() => {
                      setCheckedSanitizer(true)
                      void submitAnalysis('crash_explanation', false)
                    }}
                  >
                    {busyTask === 'crash_explanation' ? 'Checking...' : 'Run with memory checks'}
                  </button>
                  <button
                    type="button"
                    className="btn primary"
                    data-testid="insight-action-crash"
                    disabled={busyTask === 'crash_explanation'}
                    onClick={() =>
                      runWithAiConsent(() => {
                        setCheckedSanitizer(true)
                        void submitAnalysis('crash_explanation', true)
                      })
                    }
                  >
                    {busyTask === 'crash_explanation' ? 'Explaining...' : 'Explain and suggest a fix with AI'}
                  </button>
                </div>
              ) : (
                <>
                  <p style={{ color: 'var(--muted)' }}>
                    {crashSummary
                      || crashRes?.message
                      || (pendingRequestIds.crash_explanation
                        ? 'Running with AddressSanitizer and UndefinedBehaviorSanitizer...'
                        : 'Line 6 writes past the end of the vector. Read from the sanitizer report, without AI.')}
                  </p>
                  {crashRes?.status === 'fallback' && crashRes.message && crashRes.ai_step?.error_code !== 'CONSENT_MISSING' && (
                    <p
                      role="status"
                      data-testid="crash-fallback-message"
                      style={{ padding: '12px 16px', borderRadius: 12, background: 'var(--warnsoft)', fontWeight: 600, margin: 0 }}
                    >
                      {crashRes.message}
                    </p>
                  )}
                  {(crashExpl || crashFix) && (
                    <div style={{ padding: '16px 20px', borderRadius: 16, background: 'var(--brandsoft)', display: 'flex', flexDirection: 'column', gap: 10 }}>
                      {crashExpl && <p>{crashExpl}</p>}
                      {crashFix && <pre className="insights-code mono">{crashFix}</pre>}
                    </div>
                  )}
                  <div className="insights-row">
                    <button
                      type="button"
                      className={crashExpl || crashFix ? 'btn tonal' : 'btn primary'}
                      data-testid="insight-action-crash"
                      disabled={busyTask === 'crash_explanation'}
                      onClick={() => runWithAiConsent(() => void submitAnalysis('crash_explanation', true))}
                    >
                      {busyTask === 'crash_explanation'
                        ? 'Explaining...'
                        : (crashExpl || crashFix)
                          ? 'Recheck with AI'
                          : 'Explain and suggest a fix with AI'}
                    </button>
                  </div>
                </>
              )}
            </>
          )}

          {statusMsg && (
            <p role="status" data-testid="insights-status-message" style={{ padding: '14px 18px', borderRadius: 14, background: 'var(--warnsoft)', fontWeight: 600 }}>
              {statusMsg}
            </p>
          )}
        </section>

        <p style={{ fontSize: 14, color: 'var(--muted)', textAlign: 'center' }}>
          {hasLiveAnalysis
            ? 'Insights never delay your run result.'
            : 'Insights never delay your run result. Numbers here are sample data.'}
        </p>
      </main>

      {askingFor && (
        <div className="insights-modal-backdrop">
          <div role="alertdialog" aria-label="AI consent" className="insights-modal">
            <h2 style={{ fontSize: 24 }}>Send code to an AI service?</h2>
            <p>The part of your code needed for this request goes to an external AI service. You can withdraw this at any time in this session.</p>
            <p style={{ color: 'var(--muted)' }}>Editing and running work the same if you say no.</p>
            <div className="insights-row" style={{ justifyContent: 'flex-end', gap: 8 }}>
              <button
                type="button"
                className="btn quiet"
                onClick={() => {
                  setAskingFor(null)
                  setStatusMsg('AI steps stay off. Measurements, rules and crash reports still work.')
                }}
              >
                Not now
              </button>
              <button
                type="button"
                className="btn primary"
                data-testid="insights-allow-consent"
                onClick={() => {
                  const next = askingFor
                  setConsent(true)
                  setAskingFor(null)
                  if (typeof next === 'function') next()
                }}
              >
                Allow for this session
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
