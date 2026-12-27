/**
 * systemUpdates() wrapper repairing committed session head nodes.
 */








import { MODE_OVERRIDE, currentOptions } from './host.js'
import { codexTextFor } from './normalize.js'
import { makeSystemMessage, messageText, textBlocksOfNode, toRenderedSections } from './messages.js'
import { BRIDGE_TEXT } from '../bridge.js'

/**
 * systemUpdates() wrapper repairing committed session head nodes.
 */









/**
 * systemUpdates() wrapper repairing committed session head nodes.
 */











export function wrapAssemblySystemUpdates(assembly, context, state, assemblyOptions) {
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

