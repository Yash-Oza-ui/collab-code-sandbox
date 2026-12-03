import { describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { Awareness } from 'y-protocols/awareness'
import type { editor as MonacoEditor } from 'monaco-editor'
import { clearYMonacoRemoteDecorations, createModuleScopedAwareness } from './openModeCursors'

function seedPeer(awareness: Awareness, clientId: number, state: Record<string, unknown>) {
  awareness.getStates().set(clientId, state)
}

describe('createModuleScopedAwareness', () => {
  it('hides the local client, which y-monaco would otherwise draw as a remote cursor', () => {
    const awareness = new Awareness(new Y.Doc())
    awareness.setLocalState({ user: { name: 'Me' }, selection: { anchor: 1, head: 1 }, module_id: 'mod_a' })
    const scoped = createModuleScopedAwareness(awareness, 'mod_a')
    expect(scoped.getStates().has(awareness.clientID)).toBe(false)
  })

  it('shows only peers whose selection belongs to the module being rendered', () => {
    const awareness = new Awareness(new Y.Doc())
    awareness.setLocalState({})
    seedPeer(awareness, 101, { module_id: 'mod_a', selection: { anchor: 1, head: 1 } })
    seedPeer(awareness, 102, { module_id: 'mod_b', selection: { anchor: 1, head: 1 } })
    seedPeer(awareness, 103, { selection: { anchor: 1, head: 1 } })

    const inA = [...createModuleScopedAwareness(awareness, 'mod_a').getStates().keys()]
    const inB = [...createModuleScopedAwareness(awareness, 'mod_b').getStates().keys()]
    expect(inA).toEqual([101])
    expect(inB).toEqual([102])
  })

  it('tags published selections with the module, in a single awareness update', () => {
    const awareness = new Awareness(new Y.Doc())
    awareness.setLocalState({ user: { name: 'Me', color: '#2f5fe0' } })
    const onUpdate = vi.fn()
    awareness.on('update', onUpdate)

    const selection = { anchor: { item: null }, head: { item: null } }
    createModuleScopedAwareness(awareness, 'mod_b').setLocalStateField('selection', selection)

    expect(onUpdate).toHaveBeenCalledTimes(1)
    expect(awareness.getLocalState()).toMatchObject({
      user: { name: 'Me', color: '#2f5fe0' },
      selection,
      module_id: 'mod_b',
    })
  })

  it('keeps the previous module tag when the selection is cleared and passes other fields through', () => {
    const awareness = new Awareness(new Y.Doc())
    awareness.setLocalState({ module_id: 'mod_a', selection: { anchor: 1, head: 1 } })
    const scoped = createModuleScopedAwareness(awareness, 'mod_b')
    scoped.setLocalStateField('selection', null)
    expect(awareness.getLocalState()).toMatchObject({ selection: null, module_id: 'mod_a' })
    scoped.setLocalStateField('user', { name: 'Me' })
    expect(awareness.getLocalState()).toMatchObject({ user: { name: 'Me' } })
  })

  it('forwards change listeners to the real awareness so y-monaco redraws and can detach', () => {
    const awareness = new Awareness(new Y.Doc())
    awareness.setLocalState({})
    const scoped = createModuleScopedAwareness(awareness, 'mod_a')
    const listener = vi.fn()
    scoped.on('change', listener)
    awareness.emit('change', [{ added: [], updated: [], removed: [] }, 'test'])
    expect(listener).toHaveBeenCalledTimes(1)
    scoped.off('change', listener)
    awareness.emit('change', [{ added: [], updated: [], removed: [] }, 'test'])
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('does nothing when the local state is gone and forwards non-function properties', () => {
    const awareness = new Awareness(new Y.Doc())
    awareness.setLocalState(null)
    const scoped = createModuleScopedAwareness(awareness, 'mod_a')
    scoped.setLocalStateField('selection', { anchor: 1, head: 1 })
    expect(awareness.getLocalState()).toBeNull()
    expect(scoped.clientID).toBe(awareness.clientID)
  })
})

describe('clearYMonacoRemoteDecorations', () => {
  function fakeModel(decorations: Array<{ id: string; options: Record<string, unknown> }>) {
    return {
      isDisposed: () => false,
      getAllDecorations: () => decorations,
      deltaDecorations: vi.fn(),
    } as unknown as MonacoEditor.ITextModel & { deltaDecorations: ReturnType<typeof vi.fn> }
  }

  it('removes y-monaco remote selection and caret decorations and nothing else', () => {
    const model = fakeModel([
      { id: 'sel', options: { className: 'yRemoteSelection yRemoteSelection-5' } },
      { id: 'head-after', options: { afterContentClassName: 'yRemoteSelectionHead yRemoteSelectionHead-5' } },
      { id: 'head-before', options: { beforeContentClassName: 'yRemoteSelectionHead yRemoteSelectionHead-5' } },
      { id: 'label', options: { after: { content: ' Bob', inlineClassName: 'remote-cursor-label' } } },
      { id: 'author', options: { className: 'us53-hover-line', isWholeLine: true } },
    ])
    clearYMonacoRemoteDecorations(model)
    expect(model.deltaDecorations).toHaveBeenCalledWith(['sel', 'head-after', 'head-before'], [])
  })

  it('does not touch the model when there is nothing stale', () => {
    const model = fakeModel([{ id: 'author', options: { className: 'us53-hover-line' } }])
    clearYMonacoRemoteDecorations(model)
    expect(model.deltaDecorations).not.toHaveBeenCalled()
  })

  it('ignores missing, disposed and minimal models', () => {
    expect(() => clearYMonacoRemoteDecorations(null)).not.toThrow()
    expect(() => clearYMonacoRemoteDecorations(undefined)).not.toThrow()
    const disposed = { isDisposed: () => true, getAllDecorations: vi.fn(), deltaDecorations: vi.fn() }
    clearYMonacoRemoteDecorations(disposed as unknown as MonacoEditor.ITextModel)
    expect(disposed.getAllDecorations).not.toHaveBeenCalled()
    expect(() => clearYMonacoRemoteDecorations({ deltaDecorations: vi.fn() } as unknown as MonacoEditor.ITextModel)).not.toThrow()
  })
})
