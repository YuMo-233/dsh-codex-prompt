/**
 * Byte-exact Codex system prompt template loader + integrity check.
 *
 * All bundled templates come from `openai/codex` `rust-v0.180.0`
 * `codex-rs/models-manager/models.json` `model_messages.instructions_template`.
 * Only gpt-6+ templates are bundled; any other model falls back to
 * `gpt-6.3-astra`.
 */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { stripCodexHostRefs } from './strip.js'

export const DEFAULT_TEMPLATE_FILE = 'codex-system-prompt.md'

/** SHA-256 of each bundled full template (UTF-8 bytes, no BOM, no outer whitespace). */
export const CODEX_TEMPLATE_SHA256 = Object.freeze({
  'codex-system-prompt.md': '6e6fec53f844610a8e2283eb363f6796ac96ae04a6ac9cdbaab04edc1b968655',
  'templates/gpt-6.2-sol.md': '6c8bdad0f92784f908323ae3bcf7cb12c2fcd15fd7fbb36bc67d608da826165e',
  'templates/gpt-6.1-sol.md': '3c43dfaabb60f17def6b94fb672f4600b08b4f35ca4e27912595947329fe9da2',
  'templates/gpt-6-astra.md': '90d6721b2848a8462e1ca2bb5aac10fad29ab7707a669d982b504e98a332e9b1',
  'templates/gpt-6-sol.md': '8fa2135c6f2f3369f6f8e507c63371b097503bd6d02c248d45cb87b0c5185ca9',
  'templates/gpt-6-luna.md': '4a9dd6b80dd8acba9d82183141c9c1b0f7ac273558de414c6e2734e7b9fc2b29',
})

/** Backward-compatible alias for the default gpt-6.3-astra snapshot. */
export const CODEX_PROMPT_SHA256 = CODEX_TEMPLATE_SHA256[DEFAULT_TEMPLATE_FILE]

/** Exact official gpt-6+ slug -> bundled template file (shared templates share a file). */
export const MODEL_TEMPLATES = Object.freeze({
  'gpt-6.3-astra': DEFAULT_TEMPLATE_FILE,
  'gpt-6.2-sol': 'templates/gpt-6.2-sol.md',
  'gpt-6.2-astra': 'templates/gpt-6.2-sol.md',
  'gpt-6.1-sol': 'templates/gpt-6.1-sol.md',
  'gpt-6-astra': 'templates/gpt-6-astra.md',
  'gpt-6.1-terra': 'templates/gpt-6-astra.md',
  'gpt-6-sol': 'templates/gpt-6-sol.md',
  'gpt-6-luna': 'templates/gpt-6-luna.md',
})

/** @param {string} file relative to prompts/ */
function templateUrl(file) {
  return new URL(`../prompts/${file}`, import.meta.url)
}

/**
 * Load and verify one prompt snapshot.
 *
 * A hash mismatch is suffixed with the likely cause (BOM, CRLF checkout,
 * stray whitespace) so a Windows checkout problem is actionable rather than
 * an opaque digest delta. Accepts a URL or a `file:` URL string.
 * @param {URL | string} [fileUrl]
 * @param {string} [expectedSha256]
 */
export function loadCodexPrompt(
  fileUrl = templateUrl(DEFAULT_TEMPLATE_FILE),
  expectedSha256 = CODEX_PROMPT_SHA256,
) {
  const target = typeof fileUrl === 'string' && fileUrl.startsWith('file:') ? new URL(fileUrl) : fileUrl
  const bytes = readFileSync(target)
  const actual = createHash('sha256').update(bytes).digest('hex')
  if (actual !== expectedSha256) {
    throw new Error(
      `[dsh-codex-prompt] Codex prompt snapshot integrity check failed: ` +
      `expected sha256 ${expectedSha256}, got ${actual}` +
      snapshotDriftHint(bytes),
    )
  }
  return Object.freeze({ text: bytes.toString('utf8'), bytes: bytes.length, sha256: actual })
}

/**
 * Explain the most likely cause of a byte mismatch (Windows checkout damage,
 * wrong file, etc.) instead of leaving only the opaque hash delta.
 * Never throws: it is only a diagnostic suffix.
 * @param {Buffer} bytes
 * @returns {string}
 */
function snapshotDriftHint(bytes) {
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return ' — file starts with a UTF-8 BOM'
  }
  const text = bytes.toString('utf8')
  const cr = (text.match(/\r/g) ?? []).length
  if (cr > 0) return ` — file contains ${cr} CR byte(s), likely a CRLF checkout (see .gitattributes)`
  if (text.trim() !== text) return ' — file has leading/trailing whitespace (DSH trims sections)'
  return ''
}

/** Loaded once at module evaluation; fails loud if any template was altered. */
export const CODEX_TEMPLATES = Object.freeze(
  Object.fromEntries(
    Object.entries(CODEX_TEMPLATE_SHA256).map(([file, sha256]) => {
      const full = loadCodexPrompt(templateUrl(file), sha256)
      const strippedText = stripCodexHostRefs(full.text)
      const stripped = Object.freeze({
        text: strippedText,
        bytes: Buffer.byteLength(strippedText, 'utf8'),
        sha256: createHash('sha256').update(strippedText, 'utf8').digest('hex'),
      })
      return [file, Object.freeze({ file, full, stripped })]
    }),
  ),
)

/** Backward-compatible exports for the default gpt-6.3-astra template. */
export const CODEX_PROMPT = CODEX_TEMPLATES[DEFAULT_TEMPLATE_FILE].full
export const CODEX_STRIPPED_PROMPT = CODEX_TEMPLATES[DEFAULT_TEMPLATE_FILE].stripped

/**
 * Resolve the exact official template for a model selection, falling back to
 * gpt-6.3-astra for any model outside the bundled gpt-6+ slug list.
 * @param {{ model?: string, provider?: string }} info
 * @param {{ stripped?: boolean }} [options]
 */
export function resolveCodexPrompt(info, options = {}) {
  const raw = typeof info?.model === 'string' ? info.model.trim() : ''
  // Strip an optional provider prefix (e.g. "openai/gpt-6.2-sol").
  const bare = (raw.includes('/') ? raw.slice(raw.lastIndexOf('/') + 1) : raw).toLowerCase()
  const slug = Object.hasOwn(MODEL_TEMPLATES, bare) ? bare : null
  const file = slug ? MODEL_TEMPLATES[slug] : DEFAULT_TEMPLATE_FILE
  const variant = CODEX_TEMPLATES[file]
  return Object.freeze({
    ...(options.stripped ? variant.stripped : variant.full),
    file,
    slug,
  })
}

/** All known full texts (used for stale-surface detection across model switches). */
export const ALL_CODEX_TEXTS = Object.freeze(
  Object.values(CODEX_TEMPLATES).flatMap(variant => [variant.full.text, variant.stripped.text]),
)
