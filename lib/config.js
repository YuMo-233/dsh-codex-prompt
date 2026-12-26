/**
 * Configuration parsing/validation and per-model enablement rules.
 * Pure functions, no DSH runtime dependency.
 */

/**
 * Role/behaviour-discipline sections dropped by default in compat mode.
 * They duplicate or conflict with the verbatim Codex prompt; functional
 * sections (tools:sdk, tools:hybrid, plan-mode:protocol, delivery-gate, etc.)
 * are always kept so PTC / fl_bash still work. Our own Codex section is never
 * subject to dropping.
 */
export const DEFAULT_COMPAT_DROP = Object.freeze([
  'harness:identity',
  'deployment:persona-prefix',
  'deployment:persona-suffix',
])

/**
 * Optional pure tool-choice discipline sections (opt-in via
 * `compat.dropToolDiscipline: true`). Runtime-mechanics sections such as
 * `tool:bash` (exit-code marker), `tool:apply_patch` (patch semantics),
 * `tool:jobs` and `tool:subagent` (turn-yield wake contract) are deliberately
 * NOT in this list because removing them breaks tool usage.
 */
export const TOOL_DISCIPLINE_DROP = Object.freeze([
  'tool:read',
  'tool:write',
  'tool:edit',
  'tool:glob',
  'tool:grep',
  'tool:workflow',
])

export const DEFAULT_CONFIG = Object.freeze({
  mode: 'compat',
  enabled: true,
  default: false,
  autoGpt: true,
  unknownModel: false,
  bridge: true,
  models: Object.freeze({}),
  compat: Object.freeze({
    drop: DEFAULT_COMPAT_DROP,
    keep: Object.freeze([]),
    dropToolDiscipline: false,
    stripCodexRefs: true,
  }),
})

const KNOWN_KEYS = new Set(['mode', 'enabled', 'default', 'autoGpt', 'unknownModel', 'bridge', 'models', 'compat'])
const VALID_MODES = new Set(['compat', 'override'])

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function assertBoolean(value, label) {
  if (typeof value !== 'boolean') {
    throw new TypeError(`[dsh-codex-prompt] config.${label} must be a boolean, got ${typeof value}`)
  }
  return value
}

/**
 * Validate a raw plugin config and fill defaults. Throws TypeError on any
 * invalid field so the plugin fails loud at load/apply time.
 * @param {unknown} raw
 */
export function normalizeConfig(raw) {
  if (raw === undefined || raw === null) raw = {}
  if (!isPlainObject(raw)) {
    throw new TypeError('[dsh-codex-prompt] config must be a plain object')
  }
  for (const key of Object.keys(raw)) {
    if (!KNOWN_KEYS.has(key)) {
      throw new TypeError(`[dsh-codex-prompt] unknown config key "${key}"`)
    }
  }
  const mode = raw.mode === undefined ? DEFAULT_CONFIG.mode : raw.mode
  if (!VALID_MODES.has(mode)) {
    throw new TypeError(`[dsh-codex-prompt] config.mode must be "compat" or "override", got ${JSON.stringify(mode)}`)
  }
  const enabled = raw.enabled === undefined ? DEFAULT_CONFIG.enabled : assertBoolean(raw.enabled, 'enabled')
  const fallback = raw.default === undefined ? DEFAULT_CONFIG.default : assertBoolean(raw.default, 'default')
  const autoGpt = raw.autoGpt === undefined
    ? DEFAULT_CONFIG.autoGpt
    : assertBoolean(raw.autoGpt, 'autoGpt')
  const unknownModel = raw.unknownModel === undefined
    ? DEFAULT_CONFIG.unknownModel
    : assertBoolean(raw.unknownModel, 'unknownModel')
  const bridge = raw.bridge === undefined
    ? DEFAULT_CONFIG.bridge
    : assertBoolean(raw.bridge, 'bridge')

  const models = {}
  if (raw.models !== undefined) {
    if (!isPlainObject(raw.models)) {
      throw new TypeError('[dsh-codex-prompt] config.models must be a plain object mapping model glob -> boolean')
    }
    for (const [rawKey, value] of Object.entries(raw.models)) {
      const pattern = rawKey.trim()
      if (pattern.length === 0) {
        throw new TypeError('[dsh-codex-prompt] config.models contains an empty pattern')
      }
      if (pattern !== rawKey) {
        throw new TypeError(`[dsh-codex-prompt] config.models pattern "${rawKey}" must not have surrounding whitespace`)
      }
      if (/\s/.test(pattern) || /[\u0000-\u001f\u007f]/.test(pattern)) {
        throw new TypeError(`[dsh-codex-prompt] config.models pattern "${rawKey}" contains whitespace or control characters`)
      }
      if (typeof value !== 'boolean') {
        throw new TypeError(`[dsh-codex-prompt] config.models["${rawKey}"] must be a boolean, got ${typeof value}`)
      }
      // defineProperty avoids __proto__ prototype-setter hijacking.
      Object.defineProperty(models, pattern, {
        value,
        enumerable: true,
        writable: true,
        configurable: true,
      })
    }
  }

  // `drop` is the complete drop list (defaults to DEFAULT_COMPAT_DROP), so an
  // explicit `drop: []` disables default trimming. `keep` exempts names.
  const compat = { drop: [...DEFAULT_COMPAT_DROP], keep: [], dropToolDiscipline: false, stripCodexRefs: true }
  if (raw.compat !== undefined) {
    if (!isPlainObject(raw.compat)) {
      throw new TypeError('[dsh-codex-prompt] config.compat must be a plain object')
    }
    for (const key of Object.keys(raw.compat)) {
      if (key !== 'drop' && key !== 'keep' && key !== 'dropToolDiscipline' && key !== 'stripCodexRefs') {
        throw new TypeError(`[dsh-codex-prompt] unknown config.compat key "${key}"`)
      }
    }
    for (const key of ['drop', 'keep']) {
      const value = raw.compat[key]
      if (value === undefined) continue
      if (key === 'drop') compat.drop = []
      if (!Array.isArray(value)) {
        throw new TypeError(`[dsh-codex-prompt] config.compat.${key} must be an array of section names`)
      }
      for (const name of value) {
        if (typeof name !== 'string' || name.trim().length === 0 || name !== name.trim()) {
          throw new TypeError(`[dsh-codex-prompt] config.compat.${key} contains an invalid section name`)
        }
        compat[key].push(name)
      }
    }
    if (raw.compat.dropToolDiscipline !== undefined) {
      compat.dropToolDiscipline = assertBoolean(raw.compat.dropToolDiscipline, 'compat.dropToolDiscipline')
    }
    if (raw.compat.stripCodexRefs !== undefined) {
      compat.stripCodexRefs = assertBoolean(raw.compat.stripCodexRefs, 'compat.stripCodexRefs')
    }
  }

  return Object.freeze({
    mode,
    enabled,
    default: fallback,
    autoGpt,
    unknownModel,
    bridge,
    models: Object.freeze(models),
    compat: Object.freeze({
      drop: Object.freeze(compat.drop),
      keep: Object.freeze(compat.keep),
      dropToolDiscipline: compat.dropToolDiscipline,
      stripCodexRefs: compat.stripCodexRefs,
    }),
  })
}

/** Escape one literal character for use inside a RegExp. */
function escapeRegExpChar(ch) {
  return /[\\^$.*+?()[\]{}|]/.test(ch) ? `\\${ch}` : ch
}

/**
 * Compile a case-insensitive, anchored glob (`*` = any run, `?` = one char).
 * All other regex metacharacters are matched literally.
 * @param {string} pattern
 * @returns {RegExp}
 */
export function globToRegExp(pattern) {
  let source = '^'
  for (const ch of pattern.toLowerCase()) {
    if (ch === '*') source += '.*'
    else if (ch === '?') source += '.'
    else source += escapeRegExpChar(ch)
  }
  source += '$'
  return new RegExp(source, 'i')
}

/**
 * Test one pattern against `provider/model` then bare `model`.
 * @param {string} pattern
 * @param {{ model?: string, provider?: string }} info
 */
export function matchModelPattern(pattern, info) {
  return matchModelScope(pattern, info, 'full') || matchModelScope(pattern, info, 'bare')
}

function matchModelScope(pattern, info, scope) {
  const model = typeof info?.model === 'string' ? info.model.trim() : ''
  if (model.length === 0) return false
  const provider = typeof info?.provider === 'string' ? info.provider.trim() : ''
  const re = globToRegExp(pattern)
  if (scope === 'full') {
    return provider.length > 0 && re.test(`${provider}/${model}`)
  }
  // `model` may itself carry a provider prefix (e.g. "openai/gpt-6.2-sol");
  // match both the raw string and its bare model name so bare rules agree
  // with resolveCodexPrompt's provider-prefix stripping.
  const bare = model.includes('/') ? model.slice(model.lastIndexOf('/') + 1) : model
  return re.test(model) || (bare !== model && re.test(bare))
}

/**
 * Resolve whether the Codex prompt should be injected for a model selection.
 * Two passes: first every explicit rule against full `provider/model`, then
 * every rule against bare `model`; more specific provider-qualified rules
 * therefore win regardless of key insertion order. Within a pass, first match
 * wins. Unmatched models then fall through built-in GPT auto-enable (model
 * name contains "gpt", case-insensitive — unless `autoGpt` is false), and
 * finally `default`.
 * @param {ReturnType<typeof normalizeConfig>} config
 * @param {{ model?: string, provider?: string }} info
 */
export function isEnabledForModel(config, info) {
  if (!config.enabled) return false
  const model = typeof info?.model === 'string' ? info.model.trim() : ''
  if (model.length === 0) return config.unknownModel
  for (const [pattern, enabled] of Object.entries(config.models)) {
    if (matchModelScope(pattern, info, 'full')) return enabled
  }
  for (const [pattern, enabled] of Object.entries(config.models)) {
    if (matchModelScope(pattern, info, 'bare')) return enabled
  }
  if (config.autoGpt && model.toLowerCase().includes('gpt')) return true
  return config.default
}
