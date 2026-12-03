import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { ensureLineAttribution, withVerifiedUpdateAuthor } from './lineAttribution'

describe('US-53 line-author provenance', () => {
  it('tracks local authors, deletion, and mixed-author fallback', () => {
    const doc = new Y.Doc()
    let author = 'member-a'
    const tracker = ensureLineAttribution(doc, () => author)
    const text = doc.getText('monaco')
    text.insert(0, 'first\nsecond')
    expect(tracker.getLineAuthor(0, 'first')).toBe('member-a')
    author = 'member-b'
    text.insert(5, '!')
    expect(tracker.getLineAuthor(0, 'first!')).toBe(null)
    text.delete(0, 6)
    expect(tracker.getLineAuthor(1, 'second')).toBe('member-a')
    doc.destroy()
  })
  it('uses server-verified update attribution, not awareness', () => {
    const source = new Y.Doc()
    const target = new Y.Doc()
    const tracker = ensureLineAttribution(target, () => 'viewer')
    source.getText('monaco').insert(0, 'hello')
    const updatedAt = 1796256000000
    withVerifiedUpdateAuthor(target, 'member-b', () => Y.applyUpdate(target, Y.encodeStateAsUpdate(source)), updatedAt)
    expect(tracker.getLineUpdatedAt(0, 'hello')).toBe(updatedAt)
    expect(tracker.getLineAuthor(0, 'hello')).toBe('member-b')
    target.destroy()
    source.destroy()
  })
  it('does not guess the author of older synchronized content', () => {
    const source = new Y.Doc()
    source.getText('monaco').insert(0, 'old')
    const target = new Y.Doc()
    const tracker = ensureLineAttribution(target, () => 'viewer')
    Y.applyUpdate(target, Y.encodeStateAsUpdate(source))
    expect(tracker.getLineAuthor(0, 'old')).toBe(null)
    expect(tracker.getLineUpdatedAt(0, 'old')).toBe(null)
    target.destroy()
    source.destroy()
  })
})
