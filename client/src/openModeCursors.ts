import type { editor as MonacoEditor } from 'monaco-editor'
import type { Awareness } from 'y-protocols/awareness'

/**
 * Open mode keeps one Y.Doc per module, but the Awareness instance belongs to the room's main
 * doc. y-monaco therefore has two problems there:
 *  - it only skips its own awareness state when the client id equals the module doc's client id,
 *    which is never true here, so your own caret and selection are drawn back at you as a "remote"
 *    cursor;
 *  - the selection carries no module, so a teammate's cursor in another module can be drawn here.
 * This view of the awareness hides the local client, shows only peers that are in `moduleId`, and
 * tags every selection this client publishes with the module it belongs to.
 */
export function createModuleScopedAwareness(awareness: Awareness, moduleId: string): Awareness {
  return new Proxy(awareness, {
    get(target, prop) {
      if (prop === 'getStates') {
        return () => {
          const scoped = new Map<number, Record<string, unknown>>()
          target.getStates().forEach((state, clientId) => {
            if (clientId === target.clientID) return
            if ((state as { module_id?: unknown })?.module_id !== moduleId) return
            scoped.set(clientId, state)
          })
          return scoped
        }
      }
      if (prop === 'setLocalStateField') {
        return (field: string, value: unknown) => {
          if (field !== 'selection') {
            target.setLocalStateField(field, value)
            return
          }
          const current = target.getLocalState()
          if (current === null) return
          // One awareness update carries both fields, so peers never see a selection without its module.
          target.setLocalState({
            ...current,
            selection: value,
            module_id: value == null ? current.module_id : moduleId,
          })
        }
      }
      const value = Reflect.get(target, prop, target)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
}

/**
 * y-monaco never removes its remote selection decorations from a model that is no longer shown
 * (it only forgets their ids), so they stay on that model and reappear, stale, when the module is
 * opened again. Remove them explicitly when leaving a module.
 */
export function clearYMonacoRemoteDecorations(model: MonacoEditor.ITextModel | null | undefined): void {
  if (!model) return
  if (typeof model.isDisposed === 'function' && model.isDisposed()) return
  if (typeof model.getAllDecorations !== 'function' || typeof model.deltaDecorations !== 'function') return
  const staleIds = model
    .getAllDecorations()
    .filter(({ options }) =>
      [options.className, options.afterContentClassName, options.beforeContentClassName].some(
        (name) => typeof name === 'string' && name.includes('yRemoteSelection'),
      ),
    )
    .map((decoration) => decoration.id)
  if (staleIds.length > 0) model.deltaDecorations(staleIds, [])
}
