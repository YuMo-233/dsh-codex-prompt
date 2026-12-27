/**
 * Guard state machine and installer entry points.
 */








import { GUARD_KEY, currentOptions, rawServiceOf } from './host.js'
import { codexTextFor, normalizeRegistrations } from './normalize.js'
import { enforceAssembly } from './enforce.js'
import { wrapAssemblySystemUpdates } from './system-updates.js'

export { OUR_SECTION_ORDER } from '../order.js'
export { MODE_COMPAT } from './host.js'
export { MODE_OVERRIDE } from './host.js'
export { OUR_SECTION_NAME } from './host.js'
export { resolveModelContext } from './host.js'

/**
 * Guard state machine and installer entry points.
 */










/**
 * Guard state machine and installer entry points.
 */











// Public surface of the guard, unchanged by the split: lib/index.js re-exports
// exactly these, so the package API does not move when internals are reorganised.


/**
 * Highest-priority injection guard for DSH's SystemPrompt service.
 *
 * Modes:
 * - `compat` (default): the verbatim Codex prompt is pinned as the first
 *   section (optionally followed by our static runtime bridge section),
 *   competing `complete: true` presets are neutralised, and only foreign
 *   duplicate role/discipline sections are trimmed. PTC / fl_bash functional
 *   sections stay active.
 * - `override`: DSH's `complete: true` semantics deliver the Codex prompt as
 *   the sole section, overriding every other prompt section.
 *
 * L2 wraps `SystemPrompt.assemble` and swaps `registration.definition`
 * references (staging a shallow `layer.sections` copy when registrations are
 * frozen). Normalizations are restored at waterfall entry and in `finally`.
 * L2 also wraps the returned `systemUpdates()` so committed session head
 * nodes are repaired via native surface replacements when an append-only
 * update would leave stale Codex/identity text in the leading `system` field.
 */

export function getOrCreateState(service, ctx, options, onWarn) {
  const raw = rawServiceOf(service)
  let state = raw[GUARD_KEY]
  if (state && state.raw === raw && typeof state.patched === 'function') {
    state.activeCtx = ctx
    state.defaultOptions = options
    return state
  }
  if (typeof raw?.assemble !== 'function') {
    throw new TypeError('[dsh-codex-prompt] ctx.systemPrompt.assemble is not a function')
  }
  const original = raw.assemble
  const hadOwn = Object.prototype.hasOwnProperty.call(raw, 'assemble')
  state = {
    raw,
    original,
    hadOwn,
    activeCtx: ctx,
    defaultOptions: options,
    hooks: new Set(),
    patched: null,
    pending: new Map(),
    contextTokens: new WeakMap(),
    demotedComplete: new WeakMap(),
    warned: new Set(),
    stats: {
      installed: 0,
      assemblies: 0,
      normalizedComplete: 0,
      normalizedShadow: 0,
      ownCanonical: 0,
      disabledOwn: 0,
      unsupported: 0,
    },
  }
  const warnOnce = message => {
    if (state.warned.has(message)) return
    state.warned.add(message)
    onWarn(message)
  }
  state.warnOnce = warnOnce

  state.finishEntry = (entry, releaseOuter) => {
    if (!state.pending.has(entry.token)) return
    state.pending.delete(entry.token)
    const tokens = state.contextTokens.get(entry.context)
    if (tokens) {
      const index = tokens.lastIndexOf(entry.token)
      if (index >= 0) tokens.splice(index, 1)
      if (tokens.length === 0) state.contextTokens.delete(entry.context)
    }
    for (let i = entry.gates.length - 1; i >= 0; i--) {
      try {
        entry.gates[i].restore()
      } catch (error) {
        warnOnce(`assembly guard restore failed: ${error?.message ?? error}`)
      }
      for (const hook of state.hooks) hook.gates.delete(entry.gates[i])
    }
    if (releaseOuter) {
      try {
        entry.disposeOuter?.()
      } catch {
        /* ignore disposed context */
      }
    }
  }

  state.restoreByContext = context => {
    const tokens = state.contextTokens.get(context)
    if (!tokens || tokens.length === 0) return
    const entry = state.pending.get(tokens[tokens.length - 1])
    if (entry) state.finishEntry(entry, true)
  }

  const patched = async function patchedAssemble(...args) {
    const context = args[0] === undefined ? {} : args[0]
    const callArgs = args.length === 0 ? [context] : [context, ...args.slice(1)]
    const token = Symbol('dsh-codex-prompt.assembly')
    const tokens = state.contextTokens.get(context) ?? []
    tokens.push(token)
    state.contextTokens.set(context, tokens)
    const entry = {
      token,
      context,
      options: currentOptions(state),
      gates: [],
      disposeOuter: undefined,
    }
    state.pending.set(token, entry)

    state.demotedComplete.delete(token)
    const outerCtx = state.activeCtx
    if (typeof outerCtx?.on === 'function') {
      entry.disposeOuter = outerCtx.on('system-prompt/assemble', async (assembly, eventContext, next) => {
        const out = await next()
        return enforceAssembly(out, eventContext, entry.options, state.raw, state, token)
      }, { prepend: true })
    }

    let promise
    try {
      for (const hook of state.hooks) {
        try {
          const gate = hook.before(context)
          if (gate && typeof gate.restore === 'function') {
            entry.gates.push(gate)
            hook.gates.add(gate)
            if (gate.demotedComplete && gate.demotedComplete.size > 0) {
              const merged = new Set([
                ...(state.demotedComplete.get(token) ?? []),
                ...gate.demotedComplete,
              ])
              state.demotedComplete.set(token, merged)
            }
          }
        } catch (error) {
          warnOnce(`assembly guard hook failed: ${error?.message ?? error}`)
          if (error instanceof Error && error.message.startsWith('[dsh-codex-prompt]')) {
            state.finishEntry(entry, true)
            throw error
          }
        }
      }
      state.stats.assemblies++
      promise = Promise.resolve(state.original.apply(this, callArgs)).then(assembly =>
        wrapAssemblySystemUpdates(assembly, context, state, entry.options),
      )
    } catch (error) {
      state.finishEntry(entry, true)
      throw error
    } finally {
      if (!promise && state.pending.has(token)) state.finishEntry(entry, true)
    }
    return promise.finally(() => state.finishEntry(entry, true))
  }
  state.patched = patched
  raw.assemble = patched
  raw[GUARD_KEY] = state
  return state
}

/**
 * Install the assemble guard for one plugin instance.
 * @param {object} service ctx.systemPrompt (traceable proxy or raw)
 * @param {object} ctx Cordis context, used for waterfall listeners
 */
export function installAssemblyGuard(service, ctx, options) {
  const state = getOrCreateState(service, ctx, options, options.onWarn ?? (() => {}))
  const hook = {
    options,
    ctx,
    gates: new Set(),
    before(context) {
      const { ourDefinition, mode, getEnabled, onWarn } = options
      const enabled = Boolean(getEnabled(context))
      return normalizeRegistrations(
        state.raw, context, ourDefinition, codexTextFor(options, context), mode, enabled,
        state.stats, onWarn ?? state.warnOnce,
      )
    },
  }
  state.hooks.add(hook)
  state.stats.installed++

  const disposeRestore = ctx.on('system-prompt/assemble', (_assembly, context, next) => {
    state.restoreByContext(context)
    return next()
  }, { prepend: true })

  let disposed = false
  return () => {
    if (disposed) return
    disposed = true
    state.hooks.delete(hook)
    for (const gate of hook.gates) {
      try { gate.restore() } catch { /* ignore */ }
    }
    hook.gates.clear()
    disposeRestore?.()
    state.activeCtx = [...state.hooks].at(-1)?.ctx ?? undefined
    if (state.hooks.size === 0) {
      for (const entry of state.pending.values()) state.finishEntry(entry, true)
      const raw = state.raw
      if (state.hadOwn) raw.assemble = state.original
      else delete raw.assemble
      try {
        delete raw[GUARD_KEY]
      } catch {
        /* ignore non-configurable guard symbol */
      }
    }
  }
}

/**
 * L3 waterfall fallback: always uses the latest active instance's options,
 * so overlapping HMR instances cannot reapply a stale mode.
 */
export function installWaterfallFallback(ctx, options) {
  return ctx.on('system-prompt/assemble', async (assembly, context, next) => {
    const transformed = await next()
    let state
    try {
      const raw = rawServiceOf(ctx.systemPrompt)
      state = raw?.[GUARD_KEY]
    } catch {
      /* ignore */
    }
    return enforceAssembly(transformed, context, state ? currentOptions(state) : options, state?.raw ?? rawServiceOf(ctx.systemPrompt), state)
  }, { prepend: true })
}

/** Expose guard stats for diagnostics/tests. */
export function guardStats(service) {
  const raw = rawServiceOf(service)
  return raw?.[GUARD_KEY]?.stats ?? null
}
