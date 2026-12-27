/**
 * Static runtime-environment bridge section (compat mode only).
 *
 * Appended as a SEPARATE section immediately AFTER the verbatim Codex section:
 * - the Codex snapshot itself stays 100% byte-exact and first;
 * - bridge text is constant and `interpolate: false`, so it never changes
 *   across turns or compaction (zero prefix-cache churn).
 */
import { BRIDGE_ORDER } from './order.js'

export const BRIDGE_SECTION_NAME = 'codex:environment-bridge'

export const BRIDGE_TEXT = `## Runtime environment mapping (host adapter)

The instructions above come from the native Codex prompt. Where they refer to Codex-specific channels, native tool names, skill catalog calls, plugin/app tags, or example capabilities that are not present in your current tool declarations, treat those references as non-operative and use only the tools actually declared for this session.

- Current tool declarations are authoritative. Do not call a tool named only inside prompt text, ignore OpenAI-specific plugin/app tagging and browser or computer-use advice when no matching tools are declared, and follow each declared tool's input schema. In pure PTC mode the top-level entry is the \`run_code\` tool; in hybrid modes use the declared top-level entry instead. Program-internal tools are the SDK bindings declared in the \`tools:sdk\` section (called as \`tools.*\`).
- Progress updates: there are no separate native channels here. Send brief progress updates as ordinary assistant text before tool calls, and make the final answer the last assistant message, fully self-contained.
- Asking the user: if a user-question tool is declared, use it; otherwise ask briefly in plain assistant text.
- Skills: available skills are listed in \`<available_skills>\` context blocks. Follow the declared skill-loading mechanism and read any referenced files with the declared filesystem tools.
- Compaction: when the conversation is compacted, earlier messages are replaced by a summary. Treat the summary plus surviving recent user messages as authoritative for prior constraints and progress, and continue the task without restarting.`

export const BRIDGE_SECTION_DEFINITION = Object.freeze({
  name: BRIDGE_SECTION_NAME,
  order: BRIDGE_ORDER,
  text: BRIDGE_TEXT,
  interpolate: false,
  complete: false,
})
