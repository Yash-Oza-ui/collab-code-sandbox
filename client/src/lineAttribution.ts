import * as Y from 'yjs'

/** US-53 ephemeral display-only authorship. Never touches shared document state. */
type Span = { length: number; memberId: string | null; updatedAt: number | null }
const trackers = new WeakMap<Y.Doc, LineAttribution>()
const currentRemoteAuthor = new WeakMap<Y.Doc, string | null>()
const remoteUpdatedAt = new WeakMap<Y.Doc, number | null>()

export function withVerifiedUpdateAuthor<T>(doc: Y.Doc, memberId: string | null, fn: () => T, updatedAt: number | null = null): T {
  const previous = currentRemoteAuthor.get(doc) ?? null
  const previousTime = remoteUpdatedAt.get(doc) ?? null
  currentRemoteAuthor.set(doc, memberId)
  remoteUpdatedAt.set(doc, updatedAt)
  try { return fn() } finally {
    currentRemoteAuthor.set(doc, previous)
    remoteUpdatedAt.set(doc, previousTime)
  }
}

export class LineAttribution {
  private spans: Span[]
  private readonly text: Y.Text
  private readonly observe: (event: Y.YTextEvent) => void

  private readonly localMember: () => string | null

  constructor(doc: Y.Doc, localMember: () => string | null) {
    this.localMember = localMember
    this.text = doc.getText('monaco')
    this.spans = this.text.length ? [{ length: this.text.length, memberId: null, updatedAt: null }] : []
    this.observe = (event) => {
      const memberId = event.transaction.local
        ? this.localMember()
        : (currentRemoteAuthor.get(doc) ?? null)
      const updatedAt = event.transaction.local ? Date.now() : (remoteUpdatedAt.get(doc) ?? null)
      this.update(event.delta, memberId, updatedAt)
    }
    this.text.observe(this.observe)
  }

  private update(delta: Array<{ retain?: number; delete?: number; insert?: string | object }>, memberId: string | null, updatedAt: number | null) {
    const old = this.spans
    const next: Span[] = []
    let i = 0
    let offset = 0
    const push = (length: number, id: string | null, time: number | null) => {
      if (length <= 0) return
      const last = next[next.length - 1]
      if (last && last.memberId === id && last.updatedAt === time) last.length += length
      else next.push({ length, memberId: id, updatedAt: time })
    }
    const consume = (length: number, keep: boolean) => {
      while (length > 0 && i < old.length) {
        const part = old[i]
        const amount = Math.min(length, part.length - offset)
        if (keep) push(amount, part.memberId, part.updatedAt)
        length -= amount
        offset += amount
        if (offset === part.length) { i++; offset = 0 }
      }
    }
    for (const op of delta) {
      if (op.retain) consume(op.retain, true)
      if (op.delete) consume(op.delete, false)
      if (op.insert !== undefined) push(typeof op.insert === 'string' ? op.insert.length : 1, memberId, updatedAt)
    }
    while (i < old.length) {
      const part = old[i++]
      push(part.length - offset, part.memberId, part.updatedAt)
      offset = 0
    }
    this.spans = next
    if (next.reduce((sum, part) => sum + part.length, 0) !== this.text.length) {
      this.spans = this.text.length ? [{ length: this.text.length, memberId: null, updatedAt: null }] : []
    }
  }

  /** Every non-whitespace character on the line must share one verified author. */
  getLineAuthor(start: number, content: string): string | null {
    if (!content.trim()) return null
    let pos = 0
    let result: string | null = null
    for (const part of this.spans) {
      const from = Math.max(start, pos)
      const to = Math.min(start + content.length, pos + part.length)
      if (from < to && content.slice(from - start, to - start).trim()) {
        if (!part.memberId || (result && result !== part.memberId)) return null
        result = part.memberId
      }
      pos += part.length
      if (pos >= start + content.length) break
    }
    return result
  }

  /** Latest known insertion time of surviving text; not a historical audit log. */
  getLineUpdatedAt(start: number, content: string): number | null {
    if (!content.trim()) return null
    let position = 0
    let latest: number | null = null
    for (const span of this.spans) {
      const from = Math.max(start, position)
      const to = Math.min(start + content.length, position + span.length)
      if (from < to) {
        if (span.updatedAt === null) return null
        latest = latest === null ? span.updatedAt : Math.max(latest, span.updatedAt)
      }
      position += span.length
      if (position >= start + content.length) break
    }
    return latest
  }

  destroy() { this.text.unobserve(this.observe) }
}

export function ensureLineAttribution(doc: Y.Doc, localMember: () => string | null): LineAttribution {
  let tracker = trackers.get(doc)
  if (!tracker) {
    tracker = new LineAttribution(doc, localMember)
    trackers.set(doc, tracker)
    doc.on('destroy', () => { tracker?.destroy(); trackers.delete(doc) })
  }
  return tracker
}
