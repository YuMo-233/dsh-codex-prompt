/**
 * Generic semantic-anchor stripping of Codex-host-only references.
 *
 * Shared by all bundled gpt-6+ Codex instruction templates. Anchors are
 * textual (section titles / paragraph starts / sentence patterns), never line
 * numbers, so every template is cleaned by the same rules. Remaining text is
 * kept byte for byte except for neutralising the `functions.exec` host tool
 * name so the parallel-call discipline survives without naming a dead tool;
 * only document-level whitespace is normalized (blank-line collapse, trailing
 * spaces, outer trim). A missing anchor or surviving forbidden reference
 * fails loudly instead of emitting a half-stripped prompt.
 */

const CUT_FROM_HEADING = '# Using skills'
const CHANNEL_PARA_ANCHOR = 'You have two channels for staying in conversation with the user:'
const PLUGINS_HEADING = '# Plugins and Apps'

const DEAD_ASK_MARKERS = Object.freeze([
  'request_user_input_async',
  'send_message_to_user_async',
  'send_user_message_async',
])

/**
 * Generic dead-tool families. DEAD_ASK_MARKERS is an exact-name list, so an
 * upstream rename would silently survive stripping; this catches the family
 * names in the final output instead.
 */
const DEAD_TOOL_RESIDUE = [
  /request_user_input/i,
  /send_message_to_user/i,
  /send_user_message/i,
]

/** Stripped output must keep at least this share of the original text. */
const MIN_STRIPPED_RATIO = 0.5

const FORBIDDEN_SUBSTRINGS = Object.freeze([
  '`commentary`',
  '`final`',
  '`analysis`',
  'commentary channel',
  'final channel',
  'exec_command',
  '$codex_home',
  'skills.list',
  'skills.read',
  'SKILL.md',
  'ALL_TOOLS',
  'list_mcp_resources',
  'list_mcp_resource_templates',
  'plugin://',
  'app://',
  '$SkillName',
  'ImageGen',
  'functions.exec',
  'functions.request_',
  'functions.send_',
])

const SENTENCE_SPLIT = /(?<=[.!?])\s+/

/** Neutralise the host shell tool name without discarding surrounding discipline. */
const HOST_TOOL_REWRITES = Object.freeze([
  [/\bin one functions\.exec\b/gi, 'in one call to the declared shell tool'],
  [/`functions\.exec`/g, 'the declared shell tool'],
  [/\bfunctions\.exec\b/gi, 'the declared shell tool'],
])

function rewriteHostToolNames(line) {
  let out = line
  for (const [pattern, replacement] of HOST_TOOL_REWRITES) out = out.replace(pattern, replacement)
  return out
}

function containsForbidden(text) {
  const lower = text.toLowerCase()
  return FORBIDDEN_SUBSTRINGS.some(marker => lower.includes(marker.toLowerCase()))
}

/** Split text into blank-line-separated paragraphs, preserving line structure. */
function splitParagraphs(lines) {
  const paragraphs = []
  let current = []
  for (const line of lines) {
    if (line.trim() === '') {
      paragraphs.push(current)
      current = []
    } else {
      current.push(line)
    }
  }
  paragraphs.push(current)
  return paragraphs
}

/**
 * Remove Codex-host-only references from any bundled Codex template.
 * @param {string} text integrity-checked full template text
 * @returns {string} stripped static text (no leading/trailing whitespace)
 */
export function stripCodexHostRefs(text) {
  if (typeof text !== 'string' || text.length === 0) {
    throw new TypeError('[dsh-codex-prompt] Codex prompt text must be a non-empty string')
  }

  const lines = text.split('\n')
  const cutAt = lines.findIndex(line => line.trim() === CUT_FROM_HEADING)
  if (cutAt < 0 || lines.findIndex((line, i) => i > cutAt && line.trim() === CUT_FROM_HEADING) >= 0) {
    throw new Error(`[dsh-codex-prompt] expected exactly one "${CUT_FROM_HEADING}" heading`)
  }
  if (!lines.slice(cutAt).some(line => line.trim() === PLUGINS_HEADING)) {
    throw new Error(`[dsh-codex-prompt] expected "${PLUGINS_HEADING}" after "${CUT_FROM_HEADING}"`)
  }

  const paragraphs = splitParagraphs(lines.slice(0, cutAt))
  const channelParas = paragraphs.filter(p => p[0]?.startsWith(CHANNEL_PARA_ANCHOR)).length
  if (channelParas !== 1) {
    throw new Error(`[dsh-codex-prompt] expected exactly one "${CHANNEL_PARA_ANCHOR}" paragraph, got ${channelParas}`)
  }

  const kept = []
  for (const paragraph of paragraphs) {
    const blob = paragraph.join('\n')
    if (blob.startsWith(CHANNEL_PARA_ANCHOR)) continue
    if (DEAD_ASK_MARKERS.some(marker => blob.includes(marker))) continue
    kept.push(paragraph)
  }

  const cleanedLines = []
  kept.forEach((paragraph, index) => {
    if (index > 0) cleanedLines.push('')
    cleanedLines.push(...paragraph)
  })

  const sentenceKept = []
  for (const line of cleanedLines) {
    const rewritten = rewriteHostToolNames(line)
    if (!containsForbidden(rewritten)) {
      sentenceKept.push(rewritten)
      continue
    }
    const match = /^(\s*(?:[-*]\s+|\d+\.\s+)?)/.exec(line)
    const prefix = match ? match[1] : ''
    const sentences = rewritten.slice(prefix.length).split(SENTENCE_SPLIT).filter(s => !containsForbidden(s))
    if (sentences.length > 0) sentenceKept.push(prefix + sentences.join(' '))
  }

  const stripped = sentenceKept.join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .split('\n')
    .map(line => line.replace(/[ \t]+$/, ''))
    .join('\n')
    .trim()

  if (containsForbidden(stripped)) {
    const left = FORBIDDEN_SUBSTRINGS.filter(marker => stripped.toLowerCase().includes(marker.toLowerCase()))
    throw new Error(`[dsh-codex-prompt] host references survived stripping: ${left.join(', ')}`)
  }
  // Relative floor: a fixed 8000-char minimum let a template lose >30% of its
  // text without tripping anything. Require stripping to remove a bounded share.
  if (stripped.length < text.length * MIN_STRIPPED_RATIO || stripped.length >= text.length) {
    throw new Error('[dsh-codex-prompt] stripped prompt size looks wrong')
  }
  // Residue check for renamed dead tools: DEAD_ASK_MARKERS is an exact-name
  // list, so an upstream rename would silently survive stripping. Catch the
  // generic tool-name families in the final output instead.
  const residue = DEAD_TOOL_RESIDUE.filter(re => re.test(stripped))
  if (residue.length > 0) {
    throw new Error(`[dsh-codex-prompt] dead host tool references survived stripping: ${residue.map(re => re.source).join(', ')}`)
  }
  return stripped
}

export { FORBIDDEN_SUBSTRINGS }
