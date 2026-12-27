/**
 * dsh-codex-prompt — inject the verbatim latest Codex system prompt into
 * DeepSeek Harness with highest-priority override, prefix preservation and
 * per-model switches.
 */
import z from '@deepseek-ai/schemastery'
import { DEFAULT_COMPAT_DROP, isEnabledForModel, normalizeConfig, SECTION_NAME_PATTERN } from './config.js'
import { BRIDGE_SECTION_DEFINITION } from './bridge.js'
import {
  installAssemblyGuard,
  installWaterfallFallback,
  MODE_COMPAT,
  OUR_SECTION_NAME,
  OUR_SECTION_ORDER,
  resolveModelContext,
} from './guard/index.js'
import {
  ALL_CODEX_TEXTS,
  CODEX_PROMPT,
  CODEX_PROMPT_SHA256,
  CODEX_STRIPPED_PROMPT,
  CODEX_TEMPLATE_SHA256,
  CODEX_TEMPLATES,
  DEFAULT_TEMPLATE_FILE,
  MODEL_TEMPLATES,
  resolveCodexPrompt,
} from './prompt.js'

export const name = 'dsh-codex-prompt'
export const inject = ['systemPrompt']

/** Native Schemastery config schema for DSH's GUI / --dump-config-schema. */
export const Config = z.object({
  mode: z.union([z.const('compat'), z.const('override')]).default('compat')
    .description('注入模式：compat=兼容式（Codex 原文逐字节第一段，保留 PTC/fl_bash 功能段并裁剪重复角色段）；override=完全覆盖（仅 Codex 单段，PTC 提示与规则全部失效）'),
  enabled: z.boolean().default(true)
    .description('主开关：false 时插件完全不注册任何段与守卫，原样透传宿主提示词'),
  default: z.boolean().default(false)
    .description('未命中 models 规则且未命中 autoGpt 自动规则时的默认开关（默认 false；设 true 则所有模型都注入）'),
  autoGpt: z.boolean().default(true)
    .description('自动启用模型名以 gpt 开头的模型（如 gpt、gpt-6.3-astra、gpt-oss-20b；chatgpt-4o / notgpt-9 不算）；默认开启，models 规则优先于它，可用 "gpt-6.3-astra": false 单独关闭'),
  unknownModel: z.boolean().default(false)
    .description('装配上下文解析不到模型名时的开关（如裸 assemble({}) 调用）；false 表示无模型上下文时不注入'),
  bridge: z.boolean().default(true)
    .description('仅 compat 生效：在 Codex 原文后紧跟一段固定的 DSH 环境映射说明（桥接死工具名/技能读取/通道差异，提升 GPT 环境拟合度；Codex 原文本身仍逐字节不变）'),
  models: z.dict(z.boolean()).default({})
    .description('按模型 glob 覆盖开关：大小写不敏感，* 任意串、? 单字符；先按 provider/model 匹配一轮、再按纯 model（含剥离 model 自带的 provider 前缀）匹配一轮，每轮按书写顺序首个命中生效（如 "openai/gpt-*": true, "deepseek-*": false）'),
  compat: z.object({
    drop: z.array(z.string().pattern(SECTION_NAME_PATTERN)).default([...DEFAULT_COMPAT_DROP])
      .description('compat 完整裁剪名单（覆盖默认名单，不是追加）：默认裁掉 3 个角色段（DSH 身份与 persona 前后缀，含 flash-presets 13 条规则所在段）；写 [] 表示不裁任何段。被降级的异己 complete 预设段默认也会裁掉，可用 keep 豁免'),
    keep: z.array(z.string().pattern(SECTION_NAME_PATTERN)).default([])
      .description('豁免名单：即使名字在 drop 或被降级的 complete 段中，也强制保留这些 section 名'),
    dropToolDiscipline: z.boolean().default(false)
      .description('进阶：额外裁掉纯工具选择说教段 tool:read/write/edit/glob/grep/workflow（默认 false，保留以兼容 DSH 工具习惯）'),
    stripCodexRefs: z.boolean().default(true)
      .description('引用净化：仅 compat 生效，默认开启。从 Codex 原文中整块剔除宿主专有引用（通道、死工具名、skills/plugins 章节、ImageGen），其余原文保持原样；关闭后恢复完整 18,161 字节快照'),
  }).default({ drop: [...DEFAULT_COMPAT_DROP], keep: [], dropToolDiscipline: false, stripCodexRefs: true })
    .description('仅 mode=compat 时生效的兼容裁剪配置（override 模式忽略整组）'),
})

/** @param {import('@deepseek-ai/cordis').Context} ctx */
export function apply(ctx, rawConfig) {
  const config = normalizeConfig(rawConfig)
  const logger = ctx.logger ?? console
  const info = message => logger.info?.(`[dsh-codex-prompt] ${message}`)
  const warn = message => {
    if (logger.warn) logger.warn(`[dsh-codex-prompt] ${message}`)
    else logger.info?.(`[dsh-codex-prompt] WARN: ${message}`)
  }

  if (!config.enabled) {
    info('master switch disabled; passing through untouched')
    return
  }

  const dropIsDefault =
    config.compat.drop.length === DEFAULT_COMPAT_DROP.length &&
    config.compat.drop.every((name, i) => name === DEFAULT_COMPAT_DROP[i])
  if (config.mode !== MODE_COMPAT && (!dropIsDefault || config.compat.keep.length > 0 || config.compat.dropToolDiscipline)) {
    warn('mode=override ignores compat.drop / compat.keep / compat.dropToolDiscipline; switch to mode=compat to use them')
  }

  // `stripCodexRefs` is compat-only and on by default; override always uses the full snapshot.
  const stripRefs = config.mode === MODE_COMPAT && config.compat.stripCodexRefs
  const resolveCodexText = context =>
    resolveCodexPrompt(resolveModelContext(context), { stripped: stripRefs }).text
  // No model => DEFAULT_TEMPLATE_FILE; keeps this path from pinning a slug name.
  const codexPrompt = resolveCodexPrompt({}, { stripped: stripRefs })

  // Frozen so no other plugin can mutate our prompt text, order or interpolation.
  const ourDefinition = Object.freeze({
    name: OUR_SECTION_NAME,
    order: OUR_SECTION_ORDER,
    text: codexPrompt.text,
    interpolate: false,
    complete: false, // compat mode; override switch uses a transient canonical definition
  })
  const getEnabled = context => isEnabledForModel(config, resolveModelContext(context))
  const guardOptions = {
    ourDefinition,
    codexText: codexPrompt.text, // backward-compatible default; guard uses resolveCodexText per assembly
    resolveCodexText,
    isKnownCodexText: text => ALL_CODEX_TEXTS.includes(text),
    containsAnyCodexText: text => ALL_CODEX_TEXTS.some(known => text.includes(known)),
    mode: config.mode,
    bridge: config.bridge,
    compatDrop: config.compat.drop,
    compatKeep: config.compat.keep,
    compatDropToolDiscipline: config.compat.dropToolDiscipline,
    getEnabled,
    onWarn: warn,
  }

  // L1: registered sections. In override mode L2 promotes ours to complete: true.
  ctx.effect(() => ctx.systemPrompt.section(ourDefinition), 'codex-prompt:section')
  if (config.mode === MODE_COMPAT && config.bridge) {
    ctx.effect(() => ctx.systemPrompt.section(BRIDGE_SECTION_DEFINITION), 'codex-prompt:bridge-section')
  }

  // L2: neutralise competing complete flags and same-name shadows before
  // DSH's pre-waterfall duplicate check; restore at waterfall entry / finally;
  // repair session head surface updates when append would leave stale text.
  const disposeGuard = installAssemblyGuard(ctx.systemPrompt, ctx, guardOptions)

  // L3: waterfall post-processing fallback + dedupe.
  const disposeFallback = installWaterfallFallback(ctx, guardOptions)

  ctx.effect(() => () => {
    disposeFallback()
    disposeGuard()
  }, 'codex-prompt:guard-dispose')

  info(`loaded mode=${config.mode} bridge=${config.bridge} stripCodexRefs=${stripRefs} templates=${Object.keys(CODEX_TEMPLATES).length} defaultSha256=${codexPrompt.sha256} defaultBytes=${codexPrompt.bytes} rules=${Object.keys(config.models).length} default=${config.default} autoGpt=${config.autoGpt} unknownModel=${config.unknownModel}`)
}

export { BRIDGE_SECTION_DEFINITION, BRIDGE_SECTION_NAME, BRIDGE_TEXT } from './bridge.js'
export {
  ALL_CODEX_TEXTS,
  CODEX_PROMPT,
  CODEX_PROMPT_SHA256,
  CODEX_STRIPPED_PROMPT,
  CODEX_TEMPLATE_SHA256,
  CODEX_TEMPLATES,
  DEFAULT_TEMPLATE_FILE,
  MODEL_TEMPLATES,
  resolveCodexPrompt,
} from './prompt.js'
export { FORBIDDEN_SUBSTRINGS, stripCodexHostRefs } from './strip.js'
export { DEFAULT_COMPAT_DROP, DEFAULT_CONFIG, TOOL_DISCIPLINE_DROP, isEnabledForModel, matchModelPattern, normalizeConfig } from './config.js'
export {
  guardStats,
  installAssemblyGuard,
  installWaterfallFallback,
  MODE_COMPAT,
  MODE_OVERRIDE,
  OUR_SECTION_NAME,
  OUR_SECTION_ORDER,
  resolveModelContext,
} from './guard/index.js'
