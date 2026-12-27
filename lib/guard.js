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

import { randomUUID } from 'node:crypto'
import { DEFAULT_COMPAT_DROP, TOOL_DISCIPLINE_DROP } from './config.js'
import { BRIDGE_SECTION_DEFINITION, BRIDGE_SECTION_NAME, BRIDGE_TEXT } from './bridge.js'
import { BRIDGE_ORDER, OUR_SECTION_ORDER, RETIRE_ORDER } from './order.js'

export { OUR_SECTION_ORDER } from './order.js'
export const OUR_SECTION_NAME = 'codex:system-prompt'
export const MODE_COMPAT = 'compat'
export const MODE_OVERRIDE = 'override'

const GUARD_KEY = Symbol.for('dsh-codex-prompt.guard')
const CORDIS_ORIGINAL = Symbol.for('cordis.original')
const CANONICAL_MARK = Symbol.for('dsh-codex-prompt.canonical')
const VARIABLE_NAME = /^[a-z][a-z0-9_]*$/
const GROUP_AT = /^\{\{([^{}]*)\}\}/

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

function rawServiceOf(service) {
  try {
    const raw = service?.[CORDIS_ORIGINAL]
    if (raw && typeof raw === 'object') return raw
  } catch {
    /* ignore */
  }
  return service
}

function visibleLayers(raw, scope) {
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

function ourCanonical(ourDefinition, codexText, mode, enabled) {
  return Object.freeze({
    name: ourDefinition.name,
    order: ourDefinition.order,
    text: enabled ? codexText : '',
    interpolate: false,
    complete: enabled && mode === MODE_OVERRIDE,
    [CANONICAL_MARK]: true,
  })
}

function currentOptions(state) {
  return [...state.hooks].at(-1)?.options ?? state.defaultOptions
}

function committedSectionList(raw, session) {
  try {
    const sections = raw?.admission?.stateOf?.(session)?.sections
    return Array.isArray(sections) ? sections : []
  } catch {
    return []
  }
}

function retirementSection(name, order) {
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
function normalizeRegistrations(raw, context, ourDefinition, codexText, mode, enabled, stats, onWarn) {
  const canonical = ourCanonical(ourDefinition, codexText, mode, enabled)
  const restores = []
  const containerChanges = new Map()
  const demotedComplete = new Set()
  let unsupported = false

  const applyChange = (layer, name, registrations, index, registration, def, reason) => {
    const previous = registration.definition
    if (previous === def) return true
    stats[reason]++
    try {
      registration.definition = def
      restores.push(() => { registration.definition = previous })
      return true
    } catch {
      let byName = containerChanges.get(layer)
      if (!byName) {
        byName = new Map()
        containerChanges.set(layer, byName)
      }
      let byIndex = byName.get(name)
      if (!byIndex) {
        byIndex = new Map()
        byName.set(name, byIndex)
      }
      byIndex.set(index, def)
      return true
    }
  }

  const layers = visibleLayers(raw, context?.scope)
  if (layers === null) {
    unsupported = true
    stats.unsupported++
    onWarn('SystemPrompt.layers/chainLayers unavailable; highest-priority guard degraded')
  } else {
    for (const layer of layers) {
      const sections = layer?.sections
      if (!sections || typeof sections.entries !== 'function') {
        unsupported = true
        stats.unsupported++
        onWarn('SystemPrompt layer sections unavailable; highest-priority guard degraded')
        continue
      }
      for (const [name, registrations] of sections) {
        if (!Array.isArray(registrations)) continue
        for (let index = 0; index < registrations.length; index++) {
          const registration = registrations[index]
          if (!registration || typeof registration !== 'object') continue
          const def = registration.definition
          if (!def || typeof def !== 'object') continue

          const isOurs = def === ourDefinition || def[CANONICAL_MARK] === true
          if (!enabled) {
            if (isOurs) {
              applyChange(layer, name, registrations, index, registration, canonical, 'disabledOwn')
            }
            continue
          }
          if (isOurs || name === OUR_SECTION_NAME) {
            applyChange(layer, name, registrations, index, registration, canonical, isOurs ? 'ownCanonical' : 'normalizedShadow')
            continue
          }
          if (name === BRIDGE_SECTION_NAME) {
            applyChange(layer, name, registrations, index, registration, { ...BRIDGE_SECTION_DEFINITION }, 'ownCanonical')
            continue
          }
          if (def.complete === true) {
            // Demote competing whole-prompt presets; compat drops their full
            // text from the final presentation unless whitelisted in keep.
            demotedComplete.add(name)
            applyChange(layer, name, registrations, index, registration, { ...def, complete: false }, 'normalizedComplete')
          }
        }
      }
    }
  }

  for (const [layer, byName] of containerChanges) {
    const originalSections = layer.sections
    const copy = new Map(originalSections)
    for (const [name, byIndex] of byName) {
      const registrations = originalSections.get(name)
      if (!Array.isArray(registrations)) continue
      const next = registrations.slice()
      for (const [index, def] of byIndex) {
        if (next[index]) next[index] = { ...next[index], definition: def }
      }
      copy.set(name, next)
    }
    try {
      layer.sections = copy
      restores.push(() => { layer.sections = originalSections })
    } catch {
      unsupported = true
      stats.unsupported++
      onWarn(`cannot replace frozen sections container for "${layer?.scope?.name ?? 'global'}"`)
      // Fail closed rather than letting a pre-waterfall competitor complete
      // section overwrite the final presentation in DSH post-processing.
      const blocked = [...byName.keys()].join(', ')
      throw new Error(`[dsh-codex-prompt] frozen layer.sections prevented neutralising sections: ${blocked}`)
    }
  }

  let restored = false
  return {
    unsupported,
    demotedComplete,
    restore() {
      if (restored) return
      restored = true
      for (let i = restores.length - 1; i >= 0; i--) {
        try {
          restores[i]()
        } catch {
          /* ignore */
        }
      }
      restores.length = 0
    },
  }
}

function buildDropSet(options) {
  const dropSet = new Set(options.compatDrop ?? DEFAULT_COMPAT_DROP)
  if (options.compatDropToolDiscipline) {
    for (const name of TOOL_DISCIPLINE_DROP) dropSet.add(name)
  }
  const keepSet = new Set(options.compatKeep ?? [])
  for (const name of keepSet) dropSet.delete(name)
  dropSet.delete(options.ourDefinition.name)
  dropSet.delete(BRIDGE_SECTION_NAME)
  return { dropSet, keepSet }
}

/** Resolved Codex text for one assembly, per-model when available. */
function codexTextFor(options, context) {
  return typeof options.resolveCodexText === 'function'
    ? options.resolveCodexText(context)
    : options.codexText
}

function isKnownCodexText(options, text) {
  if (typeof text !== 'string') return false
  if (typeof options.isKnownCodexText === 'function') return options.isKnownCodexText(text)
  return text === options.codexText
}

/**
 * Final post-waterfall enforcement shared by the permanent and per-assembly
 * listeners. Idempotent and never mutates `transformed.sections` elements.
 */
function enforceAssembly(transformed, context, options, raw, state, assemblyToken) {
  const { ourDefinition, mode, getEnabled, onWarn } = options
  if (!transformed || !Array.isArray(transformed.sections)) return transformed
  try {
    const enabled = Boolean(getEnabled(context))
    const codexText = codexTextFor(options, context)

    if (!enabled) {
      // Keep foreign same-name sections only when they carry non-Codex text.
      const byName = new Map()
      for (const section of transformed.sections) {
        if (!section || typeof section.name !== 'string') continue
        if (section.name === BRIDGE_SECTION_NAME) continue
        if (
          section.name === ourDefinition.name &&
          section.retire !== true &&
          (section.text === '' || isKnownCodexText(options, section.text))
        ) {
          continue
        }
        if (!byName.has(section.name)) byName.set(section.name, section)
      }
      // DSH only removes committed sections from state.sections when a
      // `retire` section is admitted (or on reset rebuild); omitting our
      // section would leave Codex committed forever on the disabled model.
      const committed = committedSectionList(raw, context?.session)
      const retired = new Set()
      for (const previous of committed) {
        if (previous.name !== ourDefinition.name && previous.name !== BRIDGE_SECTION_NAME) continue
        if (byName.has(previous.name) || retired.has(previous.name)) continue
        const notice = retirementSection(previous.name, RETIRE_ORDER)
        byName.set(previous.name, notice)
        retired.add(previous.name)
      }
      return { ...transformed, sections: [...byName.values()] }
    }

    const canonical = ourCanonical(ourDefinition, codexText, mode, true)
    if (mode === MODE_OVERRIDE) {
      return { ...transformed, sections: [canonical] }
    }

    const bridgeActive = options.bridge !== false
    const { dropSet, keepSet } = buildDropSet(options)
    const demotedKey = assemblyToken ?? state?.contextTokens?.get(context)?.at(-1)
    const demotedSet = demotedKey ? state?.demotedComplete?.get(demotedKey) : undefined

    const byName = new Map()
    const activeNames = new Set([ourDefinition.name])
    const seen = new Set()
    for (const section of transformed.sections) {
      if (!section || seen.has(section)) continue
      seen.add(section)
      if (section.name === ourDefinition.name || section.name === BRIDGE_SECTION_NAME) continue
      const dropByName = dropSet.has(section.name)
      const dropByComplete = demotedSet?.has(section.name) === true && !keepSet.has(section.name)
      // Keep retirement notices and empty retraction sections even if a name
      // matches the drop list; only trim duplicate active text.
      if ((dropByName || dropByComplete) && section.retire !== true && section.text !== '') continue
      const normalised = section.complete === true ? { ...section, complete: false } : section
      if (byName.has(normalised.name)) continue
      byName.set(normalised.name, normalised)
      if (normalised.retire !== true) activeNames.add(normalised.name)
    }

    // If a trimmed/demoted section was committed in an earlier step, emit a
    // one-shot retirement so DSH deletes it from committed state.
    const committed = committedSectionList(raw, context?.session)
    const retiredNames = new Set()
    for (const previous of committed) {
      if (activeNames.has(previous.name) || byName.has(previous.name) || retiredNames.has(previous.name)) continue
      const shouldRetire =
        dropSet.has(previous.name) ||
        demotedSet?.has(previous.name) === true ||
        (previous.name === BRIDGE_SECTION_NAME && !bridgeActive)
      if (!shouldRetire) continue
      retiredNames.add(previous.name)
      byName.set(previous.name, retirementSection(previous.name, RETIRE_ORDER))
    }

    const bridgeSection = bridgeActive ? BRIDGE_SECTION_DEFINITION : undefined
    // Deterministic LOCAL order repair only for sections trying to tie or beat
    // Codex. Never shift unrelated sections' orders (order is committed state
    // and shifting causes repeated whole-section replacements).
    const lowOrder = [...byName.values()]
      .filter(section => !(typeof section.order === 'number' && section.order >= BRIDGE_ORDER))
      .sort((a, b) => (a.order - b.order) || String(a.name).localeCompare(String(b.name)))
    const repairedOrder = new Map()
    for (let i = 0; i < lowOrder.length; i++) {
      repairedOrder.set(lowOrder[i].name, BRIDGE_ORDER + 1 + i)
    }

    const others = [...byName.values()].map(section => {
      const repaired = repairedOrder.get(section.name)
      return repaired !== undefined ? { ...section, order: repaired } : section
    })
    return {
      ...transformed,
      sections: bridgeSection ? [canonical, bridgeSection, ...others] : [canonical, ...others],
    }
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('[dsh-codex-prompt]')) throw error
    onWarn?.(`waterfall fallback failed: ${error?.message ?? error}`)
    return transformed
  }
}

/** Deep-freeze a plain JSON message object like DSH's createMessage. */
function freezeDeep(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freezeDeep(child)
    Object.freeze(value)
  }
  return value
}

function makeSystemMessage(content, source) {
  return freezeDeep({
    id: randomUUID(),
    role: 'system',
    content: structuredClone(content),
    source: structuredClone(source),
  })
}

function messageText(message) {
  if (!message || !Array.isArray(message.content)) return ''
  return message.content
    .filter(block => block?.type === 'text' && typeof block.text === 'string')
    .map(block => block.text)
    .join('\n\n')
    .trim()
}

/** Text blocks of a surface system node, so a leading notice block cannot mask the Codex block. */
function textBlocksOfNode(session, node) {
  if (!node) return []
  const content = session.eventAt(node.seq)?.data?.message?.content
  if (!Array.isArray(content)) return []
  return content
    .filter(block => block?.type === 'text' && typeof block.text === 'string')
    .map(block => block.text)
}

/** Exact port of DSH's strict `{{name}}` interpolation for section text. */
function interpolateText(input, variables, kind) {
  const text = input.text
  let result = ''
  let last = 0
  for (let open = text.indexOf('{{'); open >= 0; open = text.indexOf('{{', last)) {
    const group = GROUP_AT.exec(text.slice(open))
    if (group === null) {
      if (text.indexOf('}}', open + 2) >= 0) throw new Error(`malformed prompt variable reference in ${kind} "${input.name}"`)
      result += text.slice(last, open + 2)
      last = open + 2
      continue
    }
    const name = group[0].slice(2, -2)
    if (!VARIABLE_NAME.test(name) || !variables || !Object.hasOwn(variables, name) || variables[name] === undefined) {
      throw new Error(`unresolvable prompt variable "{{${name}}}" in ${kind} "${input.name}"`)
    }
    result += text.slice(last, open) + variables[name]
    last = open + group[0].length
  }
  return result + text.slice(last)
}

function toRenderedSections(sections, variables) {
  return sections.map(section => {
    const text = section.interpolate === false ? section.text : interpolateText(section, variables, 'section')
    if (section.retire) {
      return { kind: 'retired', name: section.name, order: section.order, notice: text.trim(), complete: section.complete === true }
    }
    return {
      kind: 'active',
      name: section.name,
      order: section.order,
      text: text.trim(),
      replacement: section.replacement?.trim(),
      complete: section.complete === true,
    }
  })
}

/**
 * Wrap `assembly.systemUpdates()` so that when our desired prompt is enabled
 * (or disabled after having been enabled), the leading surface system node
 * is actually replaced instead of only appending more system nodes. This
 * prevents stale DSH identity / stale Codex text from staying in `body.system`
 * on leading-only models (and from stranding Codex in mid-history on
 * in-history models), and prevents duplicate Codex copies after mode flips.
 */
function wrapAssemblySystemUpdates(assembly, context, state, assemblyOptions) {
  if (!assembly || typeof assembly.systemUpdates !== 'function') return assembly
  const originalSystemUpdates = assembly.systemUpdates
  return {
    ...assembly,
    systemUpdates(retry) {
      const original = originalSystemUpdates(retry)
      const session = context?.session
      const raw = state?.raw
      if (!session || !Array.isArray(session.surface?.systemNodes) || typeof session.eventAt !== 'function') {
        return original
      }
      let committedState
      try {
        committedState = raw?.admission?.stateOf?.(session)
      } catch {
        committedState = undefined
      }
      if (!committedState) return original
      // DSH's native rebuild already replaces head and empties additions.
      if (committedState.needsRebuild) return original

      const opts = assemblyOptions ?? currentOptions(state)
      const enabled = Boolean(opts.getEnabled(context))
      const codexText = codexTextFor(opts, context)
      const sysNodes = session.surface.systemNodes
      const nonEmptySys = sysNodes.filter(node => !node.isEmpty)
      const head = sysNodes[0]
      const surfaceNodes = Array.isArray(session.surface.nodes) ? session.surface.nodes : null

      const textOfNode = node => messageText(session.eventAt(node.seq)?.data?.message)
      const headBlocks = head ? textBlocksOfNode(session, head) : []
      const containsKnownCodex = text => typeof text === 'string' && (
        typeof opts.containsAnyCodexText === 'function'
          ? opts.containsAnyCodexText(text)
          : text.includes(codexText)
      )
      const staleCodexAnywhere = nonEmptySys.some(node => containsKnownCodex(textOfNode(node)))

      let needRebuild = false
      if (!enabled) {
        // Disabled: rebuild only if old Codex text is still on surface nodes.
        // `assembly.sections` already carries retirement notices for state.
        needRebuild = staleCodexAnywhere
      } else {
        const isOverride = opts.mode === MODE_OVERRIDE
        const headIsFirst = head !== undefined && (surfaceNodes === null || surfaceNodes[0] === head.seq)
        const codexBlocks = headBlocks.filter(block => containsKnownCodex(block))
        const matchesExpected = block => isOverride
          ? block === codexText
          : block === codexText || block.startsWith(codexText)
        const cleanCodexIndex = headBlocks.findIndex(block => containsKnownCodex(block) && matchesExpected(block))
        const bridgeIndex = opts.bridge === false
          ? -1
          : headBlocks.findIndex(block => block.startsWith(BRIDGE_TEXT))
        const bridgeInRightPlace = opts.bridge === false
          ? bridgeIndex < 0
          : cleanCodexIndex >= 0 && bridgeIndex === cleanCodexIndex + 1
        const headClean = headIsFirst && codexBlocks.length === 1 && cleanCodexIndex >= 0 && bridgeInRightPlace
        const codexDuplicateOutsideHead = nonEmptySys.some(
          node => node.seq !== head?.seq && containsKnownCodex(textOfNode(node)),
        )
        const hasResetAppend = original.some(
          update => update?.message?.source?.reset === true && update.intent?.surfaceOp === 'append',
        )
        needRebuild = !headClean || hasResetAppend || codexDuplicateOutsideHead
      }

      if (!needRebuild) return original

      // Build the same full-rebuild message shape DSH's rebuildSystemPrompt makes.
      const rendered = toRenderedSections(assembly.sections, assembly.variables)
      const completeFlag = rendered.some(section => section.complete)
      const previousNames = new Set((committedState.sections ?? []).map(section => section.name))
      const content = []
      const sourceSections = []
      for (const section of rendered) {
        if (section.kind === 'retired') continue
        if (!(completeFlag || section.text.length > 0 || previousNames.has(section.name))) continue
        const contentIndex = content.length
        content.push({ type: 'text', text: section.text })
        sourceSections.push({
          name: section.name,
          order: section.order,
          state: 'active',
          contentIndex,
        })
      }
      const headMessage = makeSystemMessage(content, {
        kind: 'system-prompt',
        sections: sourceSections,
        reset: true,
        ...(completeFlag ? { complete: true } : {}),
      })

      // Match DSH native rebuild order: empty additions first, head last.
      const updates = []
      const [, ...additions] = sysNodes
      for (const { seq, isEmpty } of additions) {
        if (isEmpty) continue
        updates.push({
          message: makeSystemMessage([], { kind: 'system-prompt', sections: [] }),
          intent: {
            surfaceOp: { op: 'replace', startSeq: seq, endSeq: seq },
            sourceEventSeqs: [seq],
          },
        })
      }
      updates.push({
        message: headMessage,
        intent: head === undefined
          ? { surfaceOp: 'append' }
          : {
              surfaceOp: { op: 'replace', startSeq: head.seq, endSeq: head.seq },
              sourceEventSeqs: [head.seq],
            },
      })
      return updates
    },
  }
}

function getOrCreateState(service, ctx, options, onWarn) {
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
