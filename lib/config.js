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

/**
 * Section names are matched as exact keys, so anything blank, padded,
 * whitespace-bearing or control-character-bearing is a misspelling that would
 * silently never match. Shared by normalizeConfig and the exported schema so
 * both layers reject it.
 */
export const SECTION_NAME_PATTERN = /^[^\s\u0000-\u001f\u007f]+$/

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
        if (typeof name !== 'string' || !SECTION_NAME_PATTERN.test(name)) {
          throw new TypeError(`[dsh-codex-prompt] config.compat.${key} contains an invalid section name (blank, padded, or with whitespace/control characters)`)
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


/**
 * Test one pattern against `provider/model` then bare `model`.
 * @param {string} pattern
 * @param {{ model?: string, provider?: string }} info
 */
export function matchModelPattern(pattern, info) {
  return matchModelScope(pattern, info, 'full') || matchModelScope(pattern, info, 'bare')
}

/**
 * Case-insensitive, anchored glob match (`*` = any run, `?` = one char).
 * All other characters are matched literally.
 *
 * Implemented as a linear scan, not a RegExp: compiling `*` to `.*` makes a
 * non-matching tail backtrack exponentially, and model rules run on the
 * synchronous assembly path — one multi-star pattern could freeze the whole
 * DSH process. This matcher is O(pattern * value) with no backtracking blowup.
 * @param {string} pattern
 * @param {string} value
 */
export function globMatch(pattern, value) {
  const p = pattern.toLowerCase()
  const v = value.toLowerCase()
  let pi = 0
  let vi = 0
  let star = -1
  let mark = 0
  while (vi < v.length) {
    if (pi < p.length && (p[pi] === '?' || p[pi] === v[vi])) {
      pi++
      vi++
    } else if (pi < p.length && p[pi] === '*') {
      star = pi
      mark = vi
      pi++
    } else if (star >= 0) {
      pi = star + 1
      vi = ++mark
    } else {
      return false
    }
  }
  while (pi < p.length && p[pi] === '*') pi++
  return pi === p.length
}

function matchModelScope(pattern, info, scope) {
  const model = typeof info?.model === 'string' ? info.model.trim() : ''
  if (model.length === 0) return false
  const provider = typeof info?.provider === 'string' ? info.provider.trim() : ''
  if (scope === 'full') {
    return provider.length > 0 && globMatch(pattern, `${provider}/${model}`)
  }
  // `model` may itself carry a provider prefix (e.g. "openai/gpt-6.2-sol");
  // match both the raw string and its bare model name so bare rules agree
  // with resolveCodexPrompt's provider-prefix stripping.
  const bare = model.includes('/') ? model.slice(model.lastIndexOf('/') + 1) : model
  return globMatch(pattern, model) || (bare !== model && globMatch(pattern, bare))
}

/**
 * Resolve whether the Codex prompt should be injected for a model selection.
 * Two passes: first every explicit rule against full `provider/model`, then
 * every rule against bare `model`; more specific provider-qualified rules
 * therefore win regardless of key insertion order. Within a pass, first match
 * wins. Unmatched models then fall through built-in GPT auto-enable (bare
 * model name starts with the `gpt` family token, case-insensitive — unless
 * `autoGpt` is false), and finally `default`.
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
  if (config.autoGpt && isGptFamilyModel(model)) return true
  return config.default
}

/** `gpt`, `gpt-6.3-astra`, `gpt-oss-20b` — but not `notgpt`, `gptx`, `chatgpt-4o`. */
const GPT_FAMILY_AT = /^gpt(?:[-._0-9]|$)/i

function isGptFamilyModel(model) {
  const bare = model.includes('/') ? model.slice(model.lastIndexOf('/') + 1) : model
  return GPT_FAMILY_AT.test(bare)
}
