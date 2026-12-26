/**
 * Optional stripping of Codex-host-only references from the fixed Codex
 * snapshot (`compat.stripCodexRefs`, default off).
 *
 * Cuts whole semantic blocks only: Codex-only sections, paragraphs and
 * sentences. Remaining text is kept byte for byte; the only whitespace change
 * is trimming a trailing space that becomes document-final after the tail
 * sections are removed (DSH trims sections, so keeping it would break exact
 * byte equality with the rendered prompt). Every span is anchored and checked
 * so a future snapshot change fails loudly instead of half-stripping.
 */

// 1-based inclusive line ranges removed from the split-on-\n snapshot.
const LINE_REMOVALS = Object.freeze([
  { id: 'commentary-channel-para', start: 18, end: 19, anchorLine: 19, anchor: 'As you work, use the `commentary` channel' },
  { id: 'final-channel-para', start: 30, end: 31, anchorLine: 31, anchor: 'Treat your final answer in the `final` channel' },
  { id: 'user-channels-and-question-tools', start: 87, end: 92, anchorLine: 87, anchor: 'You have two channels for staying in conversation with the user:' },
  { id: 'imagegen-sentence', start: 104, end: 105, anchorLine: 105, anchor: 'For code-driven 2D and 3D animations in WebGL' },
  { id: 'skills-and-plugins-sections', start: 106, end: 145, anchorLine: 107, anchor: '# Using skills' },
])

const INLINE_EDITS = Object.freeze([
  {
    id: 'commentary-channel-sentence',
    remove: "If the user's request requires calling tools, start with a message in the `commentary` channel. ",
  },
  {
    id: 'commentary-disclosure-sentence',
    remove: 'Disclosure in commentary alone is not enough. ',
  },
])

const FORBIDDEN_AFTER_STRIP = Object.freeze([
  '`commentary` channel',
  '`final` channel',
  '`analysis` channel',
  'functions.send_message_to_user_async',
  'functions.request_user_input_async',
  '`skills.list`',
  '`skills.read`',
  '`ALL_TOOLS`',
  '`list_mcp_resources`',
  '`list_mcp_resource_templates`',
  'ImageGen',
  'plugin://',
  'app://',
  '$SkillName',
])

function countOccurrences(haystack, needle) {
  let count = 0
  for (let at = haystack.indexOf(needle); at >= 0; at = haystack.indexOf(needle, at + needle.length)) count++
  return count
}

/**
 * Remove Codex-host-only references from the Codex snapshot.
 * @param {string} text full snapshot text
 * @returns {string} stripped static text (no leading/trailing whitespace)
 */
export function stripCodexHostRefs(text) {
  if (typeof text !== 'string' || text.length === 0) {
    throw new TypeError('[dsh-codex-prompt] Codex prompt text must be a non-empty string')
  }
  const lines = text.split('\n')
  const dropped = new Set()
  for (const range of LINE_REMOVALS) {
    if (range.end > lines.length || range.start < 1 || range.end < range.start) {
      throw new Error(`[dsh-codex-prompt] strip span "${range.id}" is out of range (${range.start}-${range.end} of ${lines.length})`)
    }
    const anchor = lines[range.anchorLine - 1]
    if (!anchor || !anchor.startsWith(range.anchor)) {
      throw new Error(`[dsh-codex-prompt] strip span "${range.id}" anchor mismatch at line ${range.anchorLine}`)
    }
    for (let n = range.start; n <= range.end; n++) {
      if (dropped.has(n)) throw new Error(`[dsh-codex-prompt] strip span "${range.id}" overlaps another span`)
      dropped.add(n)
    }
  }

  let stripped = lines.filter((_, index) => !dropped.has(index + 1)).join('\n')
  for (const edit of INLINE_EDITS) {
    const occurrences = countOccurrences(stripped, edit.remove)
    if (occurrences !== 1) {
      throw new Error(`[dsh-codex-prompt] strip edit "${edit.id}" expected 1 occurrence, found ${occurrences}`)
    }
    stripped = stripped.replace(edit.remove, '')
  }

  for (const forbidden of FORBIDDEN_AFTER_STRIP) {
    if (stripped.includes(forbidden)) {
      throw new Error(`[dsh-codex-prompt] strip left forbidden host reference "${forbidden}"`)
    }
  }
  // The removed tail sections leave one trailing space on the new final line.
  stripped = stripped.replace(/[ \t]+$/, '')
  if (stripped.trim() !== stripped) {
    throw new Error('[dsh-codex-prompt] stripped prompt must not keep leading/trailing whitespace')
  }
  if (stripped.includes('\n\n\n')) {
    throw new Error('[dsh-codex-prompt] stripped prompt contains an accidental extra blank line')
  }
  if (stripped.length < 8000 || stripped.length >= text.length) {
    throw new Error('[dsh-codex-prompt] stripped prompt size looks wrong')
  }
  return stripped
}
