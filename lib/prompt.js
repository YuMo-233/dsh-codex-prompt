/**
 * Byte-exact Codex system prompt snapshot loader + integrity check.
 */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { stripCodexHostRefs } from './strip.js'

/** SHA-256 of prompts/codex-system-prompt.md (UTF-8 bytes). */
export const CODEX_PROMPT_SHA256 = '6e6fec53f844610a8e2283eb363f6796ac96ae04a6ac9cdbaab04edc1b968655'

/** @param {URL | string} [fileUrl] */
export function loadCodexPrompt(fileUrl = new URL('../prompts/codex-system-prompt.md', import.meta.url)) {
  const bytes = readFileSync(fileUrl)
  const actual = createHash('sha256').update(bytes).digest('hex')
  if (actual !== CODEX_PROMPT_SHA256) {
    throw new Error(
      `[dsh-codex-prompt] Codex prompt snapshot integrity check failed: ` +
      `expected sha256 ${CODEX_PROMPT_SHA256}, got ${actual}`,
    )
  }
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    throw new Error('[dsh-codex-prompt] Codex prompt snapshot must not contain a UTF-8 BOM')
  }
  const text = bytes.toString('utf8')
  if (text.trim() !== text) {
    throw new Error('[dsh-codex-prompt] Codex prompt snapshot must not have leading/trailing whitespace (DSH trims sections)')
  }
  return Object.freeze({ text, bytes: bytes.length, sha256: actual })
}

/** Loaded once at module evaluation; fails loud if the snapshot was altered. */
export const CODEX_PROMPT = loadCodexPrompt()

/**
 * Opt-in host-reference-stripped variant (compat.stripCodexRefs). Derived
 * once from the integrity-checked snapshot; static and prefix-stable.
 */
const strippedText = stripCodexHostRefs(CODEX_PROMPT.text)
export const CODEX_STRIPPED_PROMPT = Object.freeze({
  text: strippedText,
  bytes: Buffer.byteLength(strippedText, 'utf8'),
  sha256: createHash('sha256').update(strippedText, 'utf8').digest('hex'),
})
