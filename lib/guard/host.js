/**
 * Host introspection: section identity, service access, section builders.
 */




/**
 * Host introspection: section identity, service access, section builders.
 */




/**
 * Host introspection: section identity, service access, section builders.
 */




/**
 * Host introspection: section identity, service access, section builders.
 */




export const OUR_SECTION_NAME = 'codex:system-prompt'
export const MODE_COMPAT = 'compat'
export const MODE_OVERRIDE = 'override'

export const GUARD_KEY = Symbol.for('dsh-codex-prompt.guard')
export const CORDIS_ORIGINAL = Symbol.for('cordis.original')
export const CANONICAL_MARK = Symbol.for('dsh-codex-prompt.canonical')
export const VARIABLE_NAME = /^[a-z][a-z0-9_]*$/
export const GROUP_AT = /^\{\{([^{}]*)\}\}/

/** Read the live model selection from an assemble context without trusting stale options. */
export function resolveModelContext(context) {
  let selection = context?.modelSelection
  const candidates = [
    () => context?.scope?.model?.current?.(),
    () => context?.agent?.model?.current?.(),
    () => context?.scope?.agent?.model?.current?.(),
  ]
  const selectedModel = typeof selection?.model === 'string' ? selection.model.trim() : ''
  if (!selectedModel) {
    for (const read of candidates) {
      try {
        const value = read()
        if (value && typeof value === 'object') {
          selection = value
          if (typeof value.model === 'string' && value.model.trim()) break
        }
      } catch {
        /* try next fallback */
      }
    }
  }
  const model = typeof selection?.model === 'string' ? selection.model.trim() : ''
  const provider = typeof selection?.provider === 'string' ? selection.provider.trim() : ''
  return { model, provider }
}

export function rawServiceOf(service) {
  try {
    const raw = service?.[CORDIS_ORIGINAL]
    if (raw && typeof raw === 'object') return raw
  } catch {
    /* ignore */
  }
  return service
}

export function visibleLayers(raw, scope) {
  const layers = raw?.layers
  if (!layers || typeof layers !== 'object') return null
  const visible = []
  if (layers.global && typeof layers.global === 'object') visible.push(layers.global)
  if (typeof layers.chainLayers !== 'function') return null
  let chain
  try {
    chain = layers.chainLayers(scope)
  } catch {
    return null
  }
  if (!Array.isArray(chain)) return null
  for (const layer of chain) {
    if (layer && typeof layer === 'object' && !visible.includes(layer)) visible.push(layer)
  }
  return visible
}

export function ourCanonical(ourDefinition, codexText, mode, enabled) {
  return Object.freeze({
    name: ourDefinition.name,
    order: ourDefinition.order,
    text: enabled ? codexText : '',
    interpolate: false,
    complete: enabled && mode === MODE_OVERRIDE,
    [CANONICAL_MARK]: true,
  })
}

export function currentOptions(state) {
  return [...state.hooks].at(-1)?.options ?? state.defaultOptions
}

export function committedSectionList(raw, session) {
  try {
    const sections = raw?.admission?.stateOf?.(session)?.sections
    return Array.isArray(sections) ? sections : []
  } catch {
    return []
  }
}

export function retirementSection(name, order) {
  return {
    name,
    order,
    text: `The earlier instructions from ${name} no longer apply.`,
    interpolate: false,
    retire: true,
    complete: false,
  }
}

/**
 * Swap `registration.definition` on visible layers for one assembly and
 * return a gate whose `restore()` puts every original reference back.
 */
