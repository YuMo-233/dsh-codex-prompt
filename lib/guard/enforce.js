/**
 * Post-waterfall enforcement of section order, uniqueness and compat trimming.
 */








import { MODE_OVERRIDE, committedSectionList, ourCanonical, retirementSection } from './host.js'
import { buildDropSet, codexTextFor, isKnownCodexText } from './normalize.js'
import { BRIDGE_SECTION_DEFINITION, BRIDGE_SECTION_NAME } from '../bridge.js'
import { BRIDGE_ORDER, RETIRE_ORDER } from '../order.js'

/**
 * Post-waterfall enforcement of section order, uniqueness and compat trimming.
 */









/**
 * Post-waterfall enforcement of section order, uniqueness and compat trimming.
 */











export function enforceAssembly(transformed, context, options, raw, state, assemblyToken) {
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
