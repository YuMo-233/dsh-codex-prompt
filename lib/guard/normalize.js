/**
 * Normalisation of competing/complete registrations against our Codex section.
 */







import { CANONICAL_MARK, OUR_SECTION_NAME, ourCanonical, visibleLayers } from './host.js'
import { DEFAULT_COMPAT_DROP, TOOL_DISCIPLINE_DROP } from '../config.js'
import { BRIDGE_SECTION_DEFINITION, BRIDGE_SECTION_NAME } from '../bridge.js'

/**
 * Normalisation of competing/complete registrations against our Codex section.
 */








/**
 * Normalisation of competing/complete registrations against our Codex section.
 */










export function normalizeRegistrations(raw, context, ourDefinition, codexText, mode, enabled, stats, onWarn) {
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

export function buildDropSet(options) {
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
export function codexTextFor(options, context) {
  return typeof options.resolveCodexText === 'function'
    ? options.resolveCodexText(context)
    : options.codexText
}

export function isKnownCodexText(options, text) {
  if (typeof text !== 'string') return false
  if (typeof options.isKnownCodexText === 'function') return options.isKnownCodexText(text)
  return text === options.codexText
}

/**
 * Final post-waterfall enforcement shared by the permanent and per-assembly
 * listeners. Idempotent and never mutates `transformed.sections` elements.
 */
