/**
 * Message and section rendering: interpolation, freezing, text extraction.
 */





import { GROUP_AT, VARIABLE_NAME } from './host.js'
import { randomUUID } from 'node:crypto'

/**
 * Message and section rendering: interpolation, freezing, text extraction.
 */






/**
 * Message and section rendering: interpolation, freezing, text extraction.
 */








export function freezeDeep(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freezeDeep(child)
    Object.freeze(value)
  }
  return value
}

export function makeSystemMessage(content, source) {
  return freezeDeep({
    id: randomUUID(),
    role: 'system',
    content: structuredClone(content),
    source: structuredClone(source),
  })
}

export function messageText(message) {
  if (!message || !Array.isArray(message.content)) return ''
  return message.content
    .filter(block => block?.type === 'text' && typeof block.text === 'string')
    .map(block => block.text)
    .join('\n\n')
    .trim()
}

/** Text blocks of a surface system node, so a leading notice block cannot mask the Codex block. */
export function textBlocksOfNode(session, node) {
  if (!node) return []
  const content = session.eventAt(node.seq)?.data?.message?.content
  if (!Array.isArray(content)) return []
  return content
    .filter(block => block?.type === 'text' && typeof block.text === 'string')
    .map(block => block.text)
}

/** Exact port of DSH's strict `{{name}}` interpolation for section text. */
export function interpolateText(input, variables, kind) {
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

export function toRenderedSections(sections, variables) {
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
