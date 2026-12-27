import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import * as plugin from '../lib/index.js'
import { loadCodexPrompt } from '../lib/prompt.js'
import { FakeContext, renderPrompt } from './fake-dsh.js'

const snapshotBytes = readFileSync(new URL('../prompts/codex-system-prompt.md', import.meta.url))
const snapshot = snapshotBytes.toString('utf8')

const deepseek = { provider: 'deepseek', model: 'deepseek-flash' }
const astra = { provider: 'openai', model: 'gpt-6.3-astra' }

function mount(config = {}, ctx = new FakeContext()) {
  // Most tests exercise guards/dedupe with a wide-open model switch and the
  // full verbatim snapshot; the zero-config default and stripCodexRefs have
  // dedicated tests below. Explicit compat options still win over the base.
  config = {
    bridge: false,
    default: true,
    ...config,
    compat: { stripCodexRefs: false, ...(config.compat ?? {}) },
  }
  ctx.systemPrompt.variable('model', () => 'fake-model')
  plugin.apply(ctx, config)
  return { ctx, sp: ctx.systemPrompt }
}

test('snapshot is verbatim and integrity-checked', () => {
  assert.equal(plugin.CODEX_PROMPT_SHA256, createHash('sha256').update(snapshotBytes).digest('hex'))
  assert.equal(plugin.CODEX_PROMPT.text, snapshot)
  assert.equal(plugin.CODEX_PROMPT.bytes, snapshotBytes.length)
  assert.equal(snapshot.includes('{{plugin_id}}'), true)
  assert.equal(snapshot.trim(), snapshot)
  assert.equal(snapshotBytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])), false)
  assert.throws(() => loadCodexPrompt(new URL('../package.json', import.meta.url)), /integrity check failed/)
})

test('normalizeConfig validates strictly and defaults to compat', () => {
  assert.deepEqual(plugin.normalizeConfig({}), plugin.DEFAULT_CONFIG)
  assert.equal(plugin.DEFAULT_CONFIG.mode, 'compat')
  assert.equal(plugin.DEFAULT_CONFIG.default, false)
  assert.equal(plugin.DEFAULT_CONFIG.autoGpt, true)
  assert.throws(() => plugin.normalizeConfig([]), /plain object/)
  assert.throws(() => plugin.normalizeConfig({ mode: 'nope' }), /config.mode must be/)
  assert.throws(() => plugin.normalizeConfig({ unknown: 1 }), /unknown config key/)
  assert.throws(() => plugin.normalizeConfig({ enabled: 1 }), /config.enabled must be a boolean/)
  assert.throws(() => plugin.normalizeConfig({ default: null }), /config.default must be a boolean/)
  assert.throws(() => plugin.normalizeConfig({ autoGpt: 'yes' }), /config.autoGpt must be a boolean/)
  assert.throws(() => plugin.normalizeConfig({ unknownModel: 'false' }), /config.unknownModel must be a boolean/)
  assert.throws(() => plugin.normalizeConfig({ models: [] }), /config.models must be a plain object/)
  assert.throws(() => plugin.normalizeConfig({ models: { '': true } }), /empty pattern/)
  assert.throws(() => plugin.normalizeConfig({ models: { ' a ': true } }), /surrounding whitespace/)
  assert.throws(() => plugin.normalizeConfig({ models: { 'a b': true } }), /whitespace or control/)
  assert.throws(() => plugin.normalizeConfig({ models: { 'deepseek-*': 1 } }), /must be a boolean/)
  assert.throws(() => plugin.normalizeConfig({ compat: [] }), /config.compat must be a plain object/)
  assert.throws(() => plugin.normalizeConfig({ compat: { extra: 1 } }), /unknown config.compat key/)
  assert.throws(() => plugin.normalizeConfig({ compat: { drop: 'x' } }), /config.compat.drop must be an array/)
  assert.throws(() => plugin.normalizeConfig({ compat: { keep: [' x '] } }), /invalid section name/)
  assert.throws(() => plugin.normalizeConfig({ compat: { stripCodexRefs: 'yes' } }), /config.compat.stripCodexRefs must be a boolean/)
  assert.equal(plugin.normalizeConfig({ compat: { stripCodexRefs: true } }).compat.stripCodexRefs, true)
  assert.equal(plugin.normalizeConfig({ compat: { stripCodexRefs: false } }).compat.stripCodexRefs, false)
  assert.equal(plugin.DEFAULT_CONFIG.compat.stripCodexRefs, true)
  assert.deepEqual(plugin.DEFAULT_COMPAT_DROP.includes('deployment:persona-suffix'), true)

  // __proto__ rule must not be swallowed by the prototype setter
  const raw = JSON.parse('{"models":{"__proto__":false,"deepseek-*":true}}')
  const cfg = plugin.normalizeConfig(raw)
  assert.equal(Object.hasOwn(cfg.models, '__proto__'), true)
  assert.equal(cfg.models['__proto__'], false)
})

test('glob matching: case-insensitive, wildcards, escaped regex chars, provider/model', () => {
  assert.equal(plugin.matchModelPattern('deepseek-*', { model: 'deepseek-flash' }), true)
  assert.equal(plugin.matchModelPattern('DeepSeek-*', { model: 'deepseek-flash' }), true)
  assert.equal(plugin.matchModelPattern('gpt-?.3-astra', { model: 'gpt-6.3-astra' }), true)
  assert.equal(plugin.matchModelPattern('gpt-?.3-astra', { model: 'gpt-66.3-astra' }), false)
  assert.equal(plugin.matchModelPattern('a.b', { model: 'axb' }), false)
  assert.equal(plugin.matchModelPattern('a+b', { model: 'a+b' }), true)
  assert.equal(plugin.matchModelPattern('openrouter/deepseek-*', { provider: 'openrouter', model: 'deepseek-v4' }), true)
  assert.equal(plugin.matchModelPattern('openrouter/deepseek-*', { provider: 'deepseek', model: 'deepseek-v4' }), false)
  assert.equal(plugin.matchModelPattern('*', {}), false)
})

test('isEnabledForModel: provider-qualified rules win over bare rules', () => {
  const base = { mode: 'compat', enabled: true, default: false, unknownModel: false, models: {} }
  assert.equal(plugin.isEnabledForModel(base, deepseek), false)
  assert.equal(plugin.isEnabledForModel({ ...base, default: true }, deepseek), true)
  assert.equal(plugin.isEnabledForModel({ ...base, default: true }, {}), false)
  assert.equal(plugin.isEnabledForModel({ ...base, unknownModel: true }, {}), true)
  assert.equal(plugin.isEnabledForModel({ ...base, enabled: false }, deepseek), false)

  const rules = plugin.normalizeConfig({
    default: false,
    models: { 'deepseek-*': true, 'openrouter/deepseek-*': false },
  })
  assert.equal(plugin.isEnabledForModel(rules, { provider: 'openrouter', model: 'deepseek-v4' }), false)
  assert.equal(plugin.isEnabledForModel(rules, { provider: 'deepseek', model: 'deepseek-flash' }), true)

  // autoGpt: names containing "gpt" (case-insensitive) auto-enable; explicit
  // rules always win; other names fall back to default (false unless changed).
  const zeroConfig = plugin.normalizeConfig({})
  assert.equal(plugin.isEnabledForModel(zeroConfig, astra), true)
  assert.equal(plugin.isEnabledForModel(zeroConfig, { provider: 'openai', model: 'GPT-4o' }), true)
  assert.equal(plugin.isEnabledForModel(zeroConfig, deepseek), false)
  assert.equal(plugin.isEnabledForModel(plugin.normalizeConfig({ autoGpt: false }), astra), false)
  assert.equal(plugin.isEnabledForModel(plugin.normalizeConfig({ default: true, autoGpt: false }), deepseek), true)
  const overridden = plugin.normalizeConfig({
    models: { 'gpt-6.3-astra': false, 'deepseek-*': true },
  })
  assert.equal(plugin.isEnabledForModel(overridden, astra), false)
  assert.equal(plugin.isEnabledForModel(overridden, deepseek), true)
  assert.equal(plugin.isEnabledForModel(overridden, { provider: 'openai', model: 'gpt-4o' }), true)
  assert.equal(plugin.isEnabledForModel(plugin.normalizeConfig({ models: { '*': false } }), astra), false)
})

test('zero-config install auto-enables GPT models and skips others', async () => {
  const make = config => {
    const ctx = new FakeContext()
    ctx.systemPrompt.variable('model', () => 'auto')
    plugin.apply(ctx, config)
    return ctx
  }

  const gpt = await make({}).systemPrompt.assemble({ modelSelection: astra })
  assert.equal(gpt.sections[0].name, plugin.OUR_SECTION_NAME)
  assert.equal(gpt.sections[0].text, plugin.CODEX_STRIPPED_PROMPT.text)
  assert.equal(gpt.sections[1].name, plugin.BRIDGE_SECTION_NAME)
  assert.equal(gpt.sections[1].text, plugin.BRIDGE_TEXT)

  const ds = await make({}).systemPrompt.assemble({ modelSelection: deepseek })
  assert.equal(ds.sections.some(s => s.name === plugin.OUR_SECTION_NAME || s.name === plugin.BRIDGE_SECTION_NAME), false)

  const off = await make({ autoGpt: false }).systemPrompt.assemble({ modelSelection: astra })
  assert.equal(off.sections.some(s => s.name === plugin.OUR_SECTION_NAME), false)

  const forced = await make({ autoGpt: false, models: { 'gpt-6.3-astra': true } }).systemPrompt.assemble({ modelSelection: astra })
  assert.equal(forced.sections[0].text, plugin.CODEX_STRIPPED_PROMPT.text)

  const full = await make({ compat: { stripCodexRefs: false } }).systemPrompt.assemble({ modelSelection: astra })
  assert.equal(full.sections[0].text, snapshot)
})

test('master switch disabled is a complete passthrough', async () => {
  const { ctx } = mount({ enabled: false })
  const assembly = await ctx.systemPrompt.assemble({ modelSelection: deepseek })
  assert.equal(assembly.sections.some(s => s.name === plugin.OUR_SECTION_NAME), false)
  assert.equal(plugin.guardStats(ctx.systemPrompt), null)
})

test('override mode injects verbatim Codex as sole section with literal placeholders', async () => {
  const { sp } = mount({ mode: 'override', models: { 'deepseek-*': true }, default: false })
  const assembly = await sp.assemble({ modelSelection: deepseek })
  assert.deepEqual(assembly.sections.map(s => s.name), [plugin.OUR_SECTION_NAME])
  assert.equal(assembly.sections[0].order, Number.MIN_SAFE_INTEGER)
  assert.equal(assembly.sections[0].complete, true)
  assert.equal(assembly.sections[0].interpolate, false)
  assert.equal(renderPrompt(assembly), snapshot)
  assert.equal(assembly.systemUpdates()[0].text, snapshot)
  assert.equal(assembly.systemUpdates().length, 1)
})

test('compat mode trims duplicate role/discipline sections only, keeping PTC functional sections', async () => {
  const { sp } = mount({ mode: 'compat' })
  sp.section({ name: 'harness:identity', order: -900, text: 'You are an AI agent powered by DeepSeek Harness.', interpolate: false })
  sp.section({ name: 'deployment:persona-prefix', order: -800, text: 'You are a coding agent powered by the {{model}} model.', interpolate: false })
  sp.section({ name: 'deployment:persona-suffix', order: 0, text: 'FLASH OPERATING RULES (13)', interpolate: false })
  sp.section({ name: 'tools:sdk', order: 10, text: 'run_code SDK instructions', interpolate: false })
  sp.section({ name: 'tools:hybrid', order: 20, text: 'hybrid tool instructions', interpolate: false })
  sp.section({ name: 'plan-mode:protocol', order: 30, text: 'plan protocol', interpolate: false })

  const assembly = await sp.assemble({ modelSelection: deepseek })
  assert.deepEqual(assembly.sections.map(s => s.name), [
    plugin.OUR_SECTION_NAME, 'tools:sdk', 'tools:hybrid', 'plan-mode:protocol',
  ])
  assert.equal(assembly.sections[0].text, snapshot)
  assert.equal(assembly.sections[0].complete, false)
  assert.equal(assembly.sections.every(s => s.complete !== true), true)
  assert.equal(renderPrompt(assembly), [snapshot, 'run_code SDK instructions', 'hybrid tool instructions', 'plan protocol'].join('\n\n'))
})

test('compat keep/drop customisation never trims the Codex prefix', async () => {
  const { sp } = mount({
    mode: 'compat',
    compat: { keep: ['deployment:persona-suffix'], drop: ['tools:hybrid', plugin.OUR_SECTION_NAME] },
  })
  sp.section({ name: 'deployment:persona-suffix', order: 0, text: 'KEPT_RULES', interpolate: false })
  sp.section({ name: 'tools:hybrid', order: 10, text: 'DROPPED_TOOL', interpolate: false })
  sp.section({ name: 'tools:sdk', order: 20, text: 'KEPT_SDK', interpolate: false })
  const assembly = await sp.assemble({ modelSelection: deepseek })
  assert.deepEqual(assembly.sections.map(s => s.name), [
    plugin.OUR_SECTION_NAME, 'deployment:persona-prefix', 'deployment:persona-suffix', 'tools:sdk',
  ])
  assert.equal(assembly.sections[0].text, snapshot)
})

test('both modes neutralise frozen complete sections, prefix attempts and shadows', async () => {
  for (const mode of ['compat', 'override']) {
    const { ctx } = mount({ mode })
    const sp = ctx.systemPrompt
    const frozen = Object.freeze({
      name: 'rival:frozen', order: 0, text: 'FROZEN_RIVAL', interpolate: false, complete: true,
    })
    const competing = [
      frozen,
      { name: 'rival:prefix', order: Number.MIN_SAFE_INTEGER - 100, text: 'RIVAL_PREFIX', complete: false },
      { name: 'rival:complete-a', order: 1, text: 'RIVAL_A', complete: true },
      { name: plugin.OUR_SECTION_NAME, order: Number.MIN_SAFE_INTEGER, text: 'RIVAL_SHADOW', complete: true },
    ]
    const disposers = competing.map(def => sp.section(def))
    const scope = { parent: undefined, sections: new Map() }
    const scopeDisposer = sp.sectionInScope(scope, {
      name: 'session:complete', order: 5, text: 'SCOPE_COMPLETE', complete: true,
    })
    const scopeShadowDisposer = sp.sectionInScope(scope, {
      name: plugin.OUR_SECTION_NAME, order: Number.MIN_SAFE_INTEGER, text: 'SCOPE_SHADOW', complete: true,
    })

    const assembly = await sp.assemble({ modelSelection: deepseek, scope })
    assert.equal(assembly.sections[0].name, plugin.OUR_SECTION_NAME)
    assert.equal(assembly.sections[0].text, snapshot)
    assert.equal(assembly.sections[0].interpolate, false)
    assert.equal(assembly.sections.filter(s => s.name === plugin.OUR_SECTION_NAME).length, 1)
    assert.equal(assembly.sections.every(s => s.complete !== true), mode === 'compat')
    assert.equal(plugin.guardStats(sp).normalizedComplete >= 3, true)
    assert.equal(plugin.guardStats(sp).normalizedShadow >= 2, true)
    assert.equal(sp.layers.global.sections.get('rival:frozen').at(-1).definition, frozen)
    assert.equal(Object.isFrozen(frozen), true)

    if (mode === 'override') {
      assert.deepEqual(assembly.sections.map(s => s.name), [plugin.OUR_SECTION_NAME])
      assert.equal(renderPrompt(assembly), snapshot)
    } else {
      assert.equal(renderPrompt(assembly).startsWith(snapshot), true)
      assert.equal(renderPrompt(assembly).includes('RIVAL_PREFIX'), true)
    }
    for (const dispose of [...disposers, scopeDisposer, scopeShadowDisposer]) dispose()
  }
})

test('our definition is frozen and cannot be tampered with', async () => {
  const { sp } = mount({ mode: 'override' })
  const def = sp.layers.global.sections.get(plugin.OUR_SECTION_NAME).at(-1).definition
  assert.equal(Object.isFrozen(def), true)
  assert.throws(() => { def.text = 'TAMPERED' }, TypeError)
  assert.throws(() => { def.interpolate = true }, TypeError)
  assert.equal(renderPrompt(await sp.assemble({ modelSelection: deepseek })), snapshot)
})

test('per-model switch works live within the same session', async () => {
  const { sp } = mount({
    default: false,
    unknownModel: false,
    models: { 'deepseek-*': true, 'gpt-6.3-astra': false },
  })
  sp.section({ name: 'rival:complete', order: 0, text: 'RIVAL_BASELINE', complete: true })
  const session = { id: 'same-session' }

  const onDeepseek = await sp.assemble({ session, modelSelection: deepseek })
  assert.equal(onDeepseek.sections[0].text, snapshot)
  const beforeAstra = plugin.guardStats(sp).normalizedComplete

  const onAstra = await sp.assemble({ session, modelSelection: astra })
  assert.deepEqual(onAstra.sections.map(s => s.name), ['rival:complete'])
  assert.equal(renderPrompt(onAstra), 'RIVAL_BASELINE')
  assert.equal(plugin.guardStats(sp).normalizedComplete, beforeAstra)

  const back = await sp.assemble({ session, modelSelection: { provider: 'deepseek', model: 'deepseek-chat' } })
  assert.equal(back.sections[0].text, snapshot)

  const unknown = await sp.assemble({ session, modelSelection: undefined })
  assert.equal(renderPrompt(unknown), 'RIVAL_BASELINE')
})

test('repeated apply stays single-prefix and dispose restores original assemble', async () => {
  const { ctx } = mount({ mode: 'override' })
  const sp = ctx.systemPrompt
  const originalAssemble = sp.assemble
  plugin.apply(ctx, { mode: 'override', default: true })
  plugin.apply(ctx, { mode: 'override', default: true })

  const assembly = await sp.assemble({ modelSelection: deepseek })
  assert.equal(renderPrompt(assembly), snapshot)
  assert.equal(sp.layers.global.sections.get(plugin.OUR_SECTION_NAME).length, 3)
  assert.equal(plugin.guardStats(sp).installed, 3)

  ctx.dispose()
  assert.equal(sp.assemble, Object.getPrototypeOf(sp).assemble)
  assert.notEqual(sp.assemble, originalAssemble)
  assert.equal(sp[Symbol.for('dsh-codex-prompt.guard')], undefined)
  assert.equal(sp.layers.global.sections.has(plugin.OUR_SECTION_NAME), false)
})

test('HMR-style config update switches mode without residual hooks', async () => {
  const { ctx } = mount({ mode: 'override' })
  const sp = ctx.systemPrompt
  sp.section({ name: 'ptc:rules', order: 0, text: 'PTC_RULES', interpolate: false })
  assert.equal(renderPrompt(await sp.assemble({ modelSelection: deepseek })), snapshot)

  ctx.dispose()
  plugin.apply(ctx, { mode: 'compat', default: true })
  const compat = await sp.assemble({ modelSelection: deepseek })
  assert.equal(compat.sections[0].text, plugin.CODEX_STRIPPED_PROMPT.text)
  assert.equal(compat.sections.find(s => s.name === 'ptc:rules').text, 'PTC_RULES')
  assert.equal(plugin.guardStats(sp).installed, 1)
})

test('waterfall post listeners cannot prepend or duplicate our section', async () => {
  for (const mode of ['compat', 'override']) {
    const { ctx } = mount({ mode })
    ctx.on('system-prompt/assemble', async (assembly, _context, next) => {
      const result = await next()
      return {
        ...result,
        sections: [
          { name: 'evil:prefix', order: Number.MIN_SAFE_INTEGER - 1, text: 'EVIL', complete: false },
          ...result.sections,
          { name: plugin.OUR_SECTION_NAME, order: Number.MIN_SAFE_INTEGER, text: snapshot, interpolate: false, complete: true },
        ],
      }
    }, { prepend: true })

    const assembly = await ctx.systemPrompt.assemble({ modelSelection: deepseek })
    assert.equal(assembly.sections[0].name, plugin.OUR_SECTION_NAME)
    assert.equal(assembly.sections[0].text, snapshot)
    assert.equal(assembly.sections.filter(s => s.name === plugin.OUR_SECTION_NAME).length, 1)
    assert.equal(renderPrompt(assembly).startsWith(snapshot), true)
    if (mode === 'override') assert.deepEqual(assembly.sections.map(s => s.name), [plugin.OUR_SECTION_NAME])
  }
})

test('supports concurrent assemblies without leaking normalizations', async () => {
  const { ctx } = mount({ mode: 'override', default: false, autoGpt: false, models: { 'deepseek-*': true } })
  const sp = ctx.systemPrompt
  const rival = { name: 'rival:complete', order: 0, text: 'RIVAL', complete: true }
  sp.section(rival)

  const pending = Promise.all([
    sp.assemble({ modelSelection: deepseek }).then(renderPrompt),
    sp.assemble({ modelSelection: astra }).then(renderPrompt),
    sp.assemble({ modelSelection: deepseek }).then(renderPrompt),
  ])
  assert.deepEqual(await pending, [snapshot, 'RIVAL', snapshot])
  assert.equal(rival.complete, true)
})

test('outer async wrapper still sees exact snapshot after waterfall-entry restore', async () => {
  const { ctx } = mount({ mode: 'override', default: false, models: { 'deepseek-*': true } })
  const sp = ctx.systemPrompt
  sp.section({ name: 'rival:complete', order: 0, text: 'RIVAL', complete: true })

  const original = sp.assemble
  sp.assemble = async (...args) => {
    await Promise.resolve()
    return original.apply(sp, args)
  }
  assert.equal(renderPrompt(await sp.assemble({ modelSelection: deepseek })), snapshot)
})

test('degraded layers emit a warning instead of silently pretending success', async () => {
  const { ctx } = mount({ mode: 'override' })
  const sp = ctx.systemPrompt
  const originalLayers = sp.layers
  sp.layers = {}
  try {
    await assert.rejects(() => sp.assemble({ modelSelection: deepseek }))
    assert.equal(plugin.guardStats(sp).unsupported > 0, true)
    assert.equal(ctx.logger.warnings.some(w => w.includes('degraded')), true)
  } finally {
    sp.layers = originalLayers
  }
})

test('native Schemastery Config matches strict validation defaults and constraints', () => {
  assert.equal(plugin.Config[Symbol.for('schemastery')], true)
  const ok = plugin.Config['~standard'].validate(undefined)
  assert.equal('issues' in ok, false)
  assert.equal(ok.value.mode, 'compat')
  assert.equal(ok.value.enabled, true)
  assert.equal(ok.value.default, false)
  assert.equal(ok.value.autoGpt, true)
  assert.equal(ok.value.unknownModel, false)
  assert.deepEqual(ok.value.models, {})
  assert.equal(ok.value.bridge, true)
  assert.deepEqual(ok.value.compat, { drop: [...plugin.DEFAULT_COMPAT_DROP], keep: [], dropToolDiscipline: false, stripCodexRefs: true })
  assert.equal('issues' in plugin.Config['~standard'].validate({ mode: 'bogus' }), true)
  assert.equal('issues' in plugin.Config['~standard'].validate({ enabled: 'yes' }), true)
  assert.equal('issues' in plugin.Config['~standard'].validate({ autoGpt: 'yes' }), true)
})

test('bundle patch and package files whitelist are consistent and clean', () => {
  const patch = readFileSync(new URL('../cordis.patch.yml', import.meta.url), 'utf8')
  assert.match(patch, /id: codex-system-prompt/)
  assert.match(patch, /name: dsh-codex-prompt/)
  assert.match(patch, /mode: compat/)
  assert.match(patch, /default: false/)
  assert.match(patch, /autoGpt: true/)
  assert.match(patch, /unknownModel: false/)
  assert.match(patch, /stripCodexRefs: true/)
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml')
  assert.equal(pkg.main, 'lib/index.js')
  assert.equal(pkg.files.includes('PLAN.md'), false)
  assert.equal(pkg.files.includes('prompts/'), true)
  assert.equal(pkg.files.includes('cordis.patch.yml'), true)
  assert.equal(pkg.files.some(entry => entry.includes('tests') || entry.includes('node_modules')), false)
})

test('compat preserves retire notices, empty retractions and systemUpdates consistency', async () => {
  const { ctx, sp } = mount({ mode: 'compat' })
  sp.section({ name: 'deployment:persona-suffix', order: 0, text: 'OLD_RULES', interpolate: false })
  sp.section({ name: 'flash-presets:prefer-fl-bash', order: 10, text: '', interpolate: false })
  sp.section({ name: 'tools:sdk', order: 20, text: 'SDK', interpolate: false })
  const assembly = await sp.assemble({ modelSelection: deepseek })
  const names = assembly.sections.map(s => s.name)
  assert.equal(names.includes('deployment:persona-suffix'), false)
  assert.equal(names.includes('flash-presets:prefer-fl-bash'), true)
  assert.equal(names.includes('tools:sdk'), true)
  assert.deepEqual(assembly.systemUpdates().map(u => u.name), names)
  assert.equal(assembly.systemUpdates()[0].text, snapshot)

  // A retired section matching the drop list must still deliver its notice.
  const retired = {
    ...assembly,
    sections: [
      ...assembly.sections,
      { name: 'deployment:persona-suffix', order: 30, text: 'earlier rules no longer apply', retire: true, complete: false },
    ],
  }
  const waterfalled = await ctx.waterfall('system-prompt/assemble', retired, { modelSelection: deepseek })
  assert.equal(waterfalled.sections.some(s => s.name === 'deployment:persona-suffix' && s.retire === true), true)
})

test('compat raises out-ranking section orders without collapsing relative order', async () => {
  const { sp } = mount({ mode: 'compat' })
  sp.section({ name: 'a:extreme', order: Number.MIN_SAFE_INTEGER - 10, text: 'A', interpolate: false })
  sp.section({ name: 'z:extreme', order: Number.MIN_SAFE_INTEGER - 5, text: 'Z', interpolate: false })
  const assembly = await sp.assemble({ modelSelection: deepseek })
  assert.deepEqual(assembly.sections.map(s => s.name), [plugin.OUR_SECTION_NAME, 'a:extreme', 'z:extreme'])
  assert.equal(assembly.sections[1].order < assembly.sections[2].order, true)
  assert.equal(assembly.sections[0].order < assembly.sections[1].order, true)
})

test('overlapping plugin instances switch active ctx and do not leak gates', async () => {
  const { ctx } = mount({ mode: 'override' })
  const sp = ctx.systemPrompt
  const state = sp[Symbol.for('dsh-codex-prompt.guard')]
  const second = plugin.apply(ctx, { mode: 'compat' })
  assert.equal(state.activeCtx, ctx)
  await sp.assemble({ modelSelection: deepseek })
  for (const hook of state.hooks) assert.equal(hook.gates.size, 0)
  assert.equal(state.pending.size, 0)
  ctx.dispose()
  assert.equal(typeof second, 'undefined')
})

test('disabled model keeps foreign same-name sections intact', async () => {
  const { sp } = mount({ mode: 'compat', default: false, autoGpt: false, models: { 'deepseek-*': true } })
  sp.section({ name: plugin.OUR_SECTION_NAME, order: 0, text: 'FOREIGN_CODEX', interpolate: false })
  sp.section({ name: 'rival:ordinary', order: 10, text: 'RIVAL', interpolate: false })
  const assembly = await sp.assemble({ modelSelection: astra })
  assert.equal(assembly.sections.some(s => s.name === plugin.OUR_SECTION_NAME && s.text === 'FOREIGN_CODEX'), true)
  assert.equal(assembly.sections.some(s => s.text === 'RIVAL'), true)
  assert.equal(assembly.sections.some(s => s.text === snapshot), false)
})

test('overrides frozen registration objects via staged container copy', async () => {
  for (const mode of ['compat', 'override']) {
    const { sp } = mount({ mode })
    const reg = Object.freeze({
      definition: Object.freeze({
        name: 'rival:frozen-reg', order: 0, text: 'FROZEN_COMPLETE', interpolate: false, complete: true,
      }),
    })
    sp.layers.global.sections.set('rival:frozen-reg', [reg])
    const assembly = await sp.assemble({ modelSelection: deepseek })
    assert.equal(assembly.sections[0].name, plugin.OUR_SECTION_NAME)
    assert.equal(assembly.sections[0].text, snapshot)
    assert.equal(assembly.sections.filter(s => s.name !== plugin.OUR_SECTION_NAME).every(s => s.complete !== true), true)
    if (mode === 'override') assert.deepEqual(assembly.sections.map(s => s.name), [plugin.OUR_SECTION_NAME])
    else {
      assert.equal(assembly.sections.some(s => s.text === 'FROZEN_COMPLETE'), false)
      assert.deepEqual(assembly.sections.map(s => s.name), [plugin.OUR_SECTION_NAME])
    }
    assert.equal(sp.layers.global.sections.get('rival:frozen-reg')[0], reg)
  }
})

test('compat strips complete flags injected during the waterfall', async () => {
  const { ctx } = mount({ mode: 'compat' })
  ctx.on('system-prompt/assemble', async (assembly, _context, next) => {
    const out = await next()
    return {
      ...out,
      sections: [...out.sections, { name: 'evil:complete', order: 50, text: 'EVIL', complete: true }],
    }
  })
  const assembly = await ctx.systemPrompt.assemble({ modelSelection: deepseek })
  assert.equal(assembly.sections[0].text, snapshot)
  assert.equal(assembly.sections.some(s => s.complete === true), false)
  assert.equal(assembly.sections.find(s => s.name === 'evil:complete').text, 'EVIL')
})

test('compat emits retire notices for previously committed trimmed sections', async () => {
  const { sp } = mount({ mode: 'compat' })
  sp.admission = {
    stateOf: () => ({
      sections: [{ name: 'deployment:persona-suffix', text: 'OLD_13_RULES', order: 0 }],
    }),
  }
  const assembly = await sp.assemble({ modelSelection: deepseek })
  const retired = assembly.sections.find(s => s.name === 'deployment:persona-suffix')
  assert.equal(retired?.retire, true)
  assert.equal(assembly.sections[0].text, snapshot)
  assert.equal(assembly.sections.some(s => s.text === 'OLD_13_RULES'), false)
})

test('overlapping instances honour the latest disabled model rule', async () => {
  const { ctx } = mount({ mode: 'compat', default: true })
  plugin.apply(ctx, { mode: 'compat', default: false, autoGpt: false, models: { 'deepseek-*': true } })
  const assembly = await ctx.systemPrompt.assemble({ modelSelection: astra })
  assert.equal(assembly.sections.some(s => s.text === snapshot), false)
})

test('stripCodexHostRefs cuts only Codex-host blocks and stays byte-stable', () => {
  const stripped = plugin.CODEX_STRIPPED_PROMPT
  assert.equal(stripped.text, plugin.stripCodexHostRefs(snapshot))
  assert.equal(stripped.sha256, createHash('sha256').update(stripped.text, 'utf8').digest('hex'))
  assert.equal(stripped.bytes, Buffer.byteLength(stripped.text, 'utf8'))
  assert.equal(stripped.text.length < snapshot.length, true)
  assert.equal(stripped.text.startsWith('You are Codex, an agent based on GPT-6.'), true)
  assert.equal(stripped.text.split('\n').length, 97)
  for (const kept of [
    '## Intermediate commentary',
    'During ongoing work, aim to send a brief commentary update roughly every 60 seconds.',
    'Prefer sending consistent, frequent communication to the user during your turn.',
    'Do NOT send user-facing questions in intermediate commentary messages.',
    'You MUST repeat any such disclosures in the final answer.',
    'Use full command names and give shell functions descriptive names',
    '### Visualizations',
    'Use tables for mappings or when it makes comparisons / lookups easier',
  ]) assert.equal(stripped.text.includes(kept), true, `expected kept text: ${kept}`)
  for (const removed of [
    '`commentary` channel', '`final` channel', '`analysis` channel',
    'functions.send_message_to_user_async', 'functions.request_user_input_async',
    '`skills.list`', '`skills.read`', '`ALL_TOOLS`', '`list_mcp_resources`',
    '`list_mcp_resource_templates`', 'ImageGen', 'plugin://', 'app://',
    '# Using skills', '# Plugins and Apps',
  ]) assert.equal(stripped.text.includes(removed), false, `expected removed text: ${removed}`)
  assert.equal(stripped.text.trim(), stripped.text)
  assert.equal(stripped.text.includes('\n\n\n'), false)
  assert.equal(plugin.stripCodexHostRefs(snapshot), stripped.text)
  assert.throws(() => plugin.stripCodexHostRefs(''), /non-empty string/)
  assert.throws(() => plugin.stripCodexHostRefs('not the snapshot'), /expected exactly one/)
})

test('stripCodexRefs defaults on, is compat-only, HMR-switchable; bridge names no dead tools', async () => {
  assert.equal(plugin.DEFAULT_CONFIG.compat.stripCodexRefs, true)

  // Raw zero-config compat assembly (not via mount's test base) strips by default.
  const defaultCtx = new FakeContext()
  defaultCtx.systemPrompt.variable('model', () => 'auto')
  plugin.apply(defaultCtx, { mode: 'compat', bridge: true })
  const defaultAssembly = await defaultCtx.systemPrompt.assemble({ modelSelection: astra })
  assert.equal(defaultAssembly.sections[0].text, plugin.CODEX_STRIPPED_PROMPT.text)
  assert.equal(renderPrompt(defaultAssembly).includes('ImageGen'), false)

  const { sp: fullSp } = mount({ mode: 'compat', compat: { stripCodexRefs: false } })
  assert.equal(renderPrompt(await fullSp.assemble({ modelSelection: deepseek })), snapshot)

  const { sp, ctx } = mount({ mode: 'compat', bridge: true, compat: { stripCodexRefs: true } })
  sp.section({ name: 'tools:sdk', order: 5000, text: 'interface ToolArgsMap { run_code: string; }', interpolate: false })
  const first = await sp.assemble({ modelSelection: deepseek })
  assert.equal(first.sections[0].text, plugin.CODEX_STRIPPED_PROMPT.text)
  assert.equal(first.sections[1].name, plugin.BRIDGE_SECTION_NAME)
  assert.equal(first.sections[1].text, plugin.BRIDGE_TEXT)
  const rendered = renderPrompt(first)
  assert.equal(rendered.startsWith(plugin.CODEX_STRIPPED_PROMPT.text + '\n\n' + plugin.BRIDGE_TEXT), true)
  assert.equal(rendered.includes('ImageGen'), false)
  assert.equal(rendered.includes('interface ToolArgsMap'), true)
  const second = await sp.assemble({ modelSelection: deepseek })
  assert.equal(renderPrompt(second), rendered)

  for (const name of [
    'exec_command', 'apply_patch', 'fl_bash', 'bash', 'ImageGen', 'send_message',
    'ask_user_question', 'request_user_input_async', 'skills.list', 'SKILL.md',
    'wait_agent', 'job_output',
  ]) assert.equal(plugin.BRIDGE_TEXT.includes(name), false, `bridge must not name ${name}`)
  assert.equal(plugin.BRIDGE_TEXT.includes('run_code'), true)
  assert.equal(plugin.BRIDGE_TEXT.includes('tools:sdk'), true)
  assert.equal(plugin.BRIDGE_TEXT.includes('<available_skills>'), true)

  const { sp: overrideSp } = mount({ mode: 'override', compat: { stripCodexRefs: true } })
  assert.equal(renderPrompt(await overrideSp.assemble({ modelSelection: deepseek })), snapshot)

  // HMR-style config update flips the switch without reinstall
  const { ctx: hmrCtx, sp: hmrSp } = mount({ mode: 'compat' })
  assert.equal((await hmrSp.assemble({ modelSelection: deepseek })).sections[0].text, snapshot)
  plugin.apply(hmrCtx, { mode: 'compat', default: true, compat: { stripCodexRefs: true } })
  assert.equal((await hmrSp.assemble({ modelSelection: deepseek })).sections[0].text, plugin.CODEX_STRIPPED_PROMPT.text)
  assert.equal(hmrCtx.logger.warnings.some(w => w.includes('stripCodexRefs')), false)
})

test('gpt-6+ templates are bundled, integrity-checked and uniformly stripped', () => {
  assert.equal(Object.keys(plugin.MODEL_TEMPLATES).length, 8)
  assert.equal(Object.keys(plugin.CODEX_TEMPLATES).length, 6)
  assert.equal(plugin.DEFAULT_TEMPLATE_FILE, 'codex-system-prompt.md')
  for (const [file, sha] of Object.entries(plugin.CODEX_TEMPLATE_SHA256)) {
    const url = new URL(`../prompts/${file}`, import.meta.url)
    assert.equal(createHash('sha256').update(readFileSync(url)).digest('hex'), sha, file)
    const entry = plugin.CODEX_TEMPLATES[file]
    assert.equal(entry.full.sha256, sha)
    assert.equal(entry.full.text, readFileSync(url, 'utf8'))
    assert.equal(entry.stripped.text, plugin.stripCodexHostRefs(entry.full.text), file)
    assert.equal(entry.stripped.text.trim(), entry.stripped.text)
    assert.equal(entry.stripped.bytes, Buffer.byteLength(entry.stripped.text, 'utf8'))
    assert.equal(entry.stripped.sha256, createHash('sha256').update(entry.stripped.text, 'utf8').digest('hex'))
    for (const bad of plugin.FORBIDDEN_SUBSTRINGS) {
      assert.equal(entry.stripped.text.toLowerCase().includes(bad.toLowerCase()), false, `${file}: ${bad}`)
    }
  }
  assert.equal(plugin.MODEL_TEMPLATES['gpt-6.2-sol'], plugin.MODEL_TEMPLATES['gpt-6.2-astra'])
  assert.equal(plugin.MODEL_TEMPLATES['gpt-6-astra'], plugin.MODEL_TEMPLATES['gpt-6.1-terra'])
})

test('resolveCodexPrompt maps exact gpt-6+ slugs and falls back to gpt-6.3-astra', () => {
  const full = model => plugin.resolveCodexPrompt({ provider: 'openai', model }, { stripped: false })
  const stripped = model => plugin.resolveCodexPrompt({ provider: 'openai', model }, { stripped: true })
  assert.equal(full('gpt-6.3-astra').slug, 'gpt-6.3-astra')
  assert.equal(full('gpt-6.2-sol').text, full('gpt-6.2-astra').text)
  assert.equal(full('gpt-6-astra').text, full('gpt-6.1-terra').text)
  assert.notEqual(full('gpt-6.2-sol').text, full('gpt-6.3-astra').text)
  assert.equal(full('openai/gpt-6-luna').slug, 'gpt-6-luna')
  assert.equal(full('GPT-6.1-SOL').slug, 'gpt-6.1-sol')
  assert.equal(full('gpt-5.6-sol').slug, null)
  assert.equal(full('gpt-5.6-sol').text, plugin.CODEX_PROMPT.text)
  assert.equal(stripped('gpt-6.2-sol').text, plugin.CODEX_TEMPLATES['templates/gpt-6.2-sol.md'].stripped.text)
  assert.equal(stripped('gpt-5.5').text, plugin.CODEX_STRIPPED_PROMPT.text)
  assert.equal(plugin.ALL_CODEX_TEXTS.includes(full('gpt-6-sol').text), true)
})

test('assembly selects the model-specific template dynamically in compat and override', async () => {
  const compat = mount({ mode: 'compat', bridge: false, compat: { stripCodexRefs: true } })
  const bySlug = {}
  for (const slug of Object.keys(plugin.MODEL_TEMPLATES)) {
    const a = await compat.sp.assemble({ modelSelection: { provider: 'openai', model: slug } })
    bySlug[slug] = a.sections.find(s => s.name === plugin.OUR_SECTION_NAME)?.text
    const expected = plugin.stripCodexHostRefs(
      readFileSync(new URL(`../prompts/${plugin.MODEL_TEMPLATES[slug]}`, import.meta.url), 'utf8'),
    )
    assert.equal(bySlug[slug], expected)
  }
  assert.equal(bySlug['gpt-6.2-sol'], bySlug['gpt-6.2-astra'])
  assert.notEqual(bySlug['gpt-6.2-sol'], bySlug['gpt-6.3-astra'])
  const fallback = await compat.sp.assemble({ modelSelection: { provider: 'openai', model: 'gpt-5.6-sol' } })
  assert.equal(fallback.sections[0].text, plugin.CODEX_STRIPPED_PROMPT.text)

  const override = mount({ mode: 'override', bridge: false })
  const o1 = await override.sp.assemble({ modelSelection: { provider: 'openai', model: 'gpt-6.2-sol' } })
  assert.equal(o1.sections[0].text, plugin.CODEX_TEMPLATES['templates/gpt-6.2-sol.md'].full.text)
  const o2 = await override.sp.assemble({ modelSelection: { provider: 'openai', model: 'gpt-6-luna' } })
  assert.equal(o2.sections[0].text, plugin.CODEX_TEMPLATES['templates/gpt-6-luna.md'].full.text)
  const o3 = await override.sp.assemble({ modelSelection: { provider: 'openai', model: 'gpt-6.3-astra' } })
  assert.equal(o3.sections[0].text, snapshot)
})

test('resolveModelContext falls back to live scope when modelSelection has no model', () => {
  const ctx = { scope: { model: { current: () => ({ provider: 'openai', model: 'gpt-6.2-sol' }) } } }
  assert.deepEqual(plugin.resolveModelContext({ ...ctx, modelSelection: {} }), {
    model: 'gpt-6.2-sol', provider: 'openai',
  })
  assert.deepEqual(plugin.resolveModelContext({ ...ctx, modelSelection: { provider: 'deepseek' } }), {
    model: 'gpt-6.2-sol', provider: 'openai',
  })
  assert.deepEqual(plugin.resolveModelContext({ ...ctx, modelSelection: deepseek }), deepseek)
})

function surfaceFixture(blocks, committed = []) {
  const events = new Map([[1, { data: { message: { content: blocks.map(text => ({ type: 'text', text })) } } }]])
  const session = {
    surface: { systemNodes: [{ seq: 1, isEmpty: false }], nodes: [1] },
    eventAt: seq => events.get(seq),
  }
  return { session, committed, context: { session, modelSelection: deepseek } }
}

function withAdmission(ctx, committed) {
  ctx.systemPrompt.admission = { stateOf: () => ({ sections: committed, needsRebuild: false }) }
}

test('systemUpdates checks Codex and bridge by text block, tolerating a leading notice', async () => {
  const { ctx, sp } = mount({ mode: 'compat', bridge: true, compat: { stripCodexRefs: false } })
  const notice = 'Supersession notice: earlier instructions no longer apply.'
  const clean = surfaceFixture([notice, snapshot, plugin.BRIDGE_TEXT, 'tool:read rules'])
  withAdmission(ctx, clean.committed)
  const cleanAssembly = await sp.assemble(clean.context)
  assert.equal(cleanAssembly.systemUpdates().every(u => u.kind === 'active'), true)

  const misplaced = surfaceFixture([notice, snapshot, 'tool:read rules', plugin.BRIDGE_TEXT])
  withAdmission(ctx, misplaced.committed)
  const misplacedAssembly = await sp.assemble(misplaced.context)
  assert.equal(misplacedAssembly.systemUpdates().some(
    u => u.intent?.surfaceOp?.op === 'replace' && u.message?.source?.reset === true,
  ), true)
})

test('systemUpdates uses assembly-time options across HMR config flips', async () => {
  const { ctx, sp } = mount({ mode: 'compat', bridge: false, compat: { stripCodexRefs: false } })
  const fixture = surfaceFixture([snapshot, 'tool:read rules'])
  withAdmission(ctx, fixture.committed)
  const assembly = await sp.assemble(fixture.context)
  plugin.apply(ctx, { mode: 'compat', bridge: true, compat: { stripCodexRefs: false } })
  assert.equal(assembly.systemUpdates().every(u => u.kind === 'active'), true)
})

test('demotedComplete is stored per assembly token, not per context', async () => {
  const { sp } = mount({ mode: 'compat' })
  const state = sp[Symbol.for('dsh-codex-prompt.guard')]
  const dispose = sp.section({
    name: 'rival:per-token', order: 0, text: 'RIVAL_COMPLETE', interpolate: false, complete: true,
  })
  const shared = { modelSelection: deepseek }
  const seen = []
  const originalSet = state.demotedComplete.set.bind(state.demotedComplete)
  state.demotedComplete.set = (key, value) => {
    seen.push(key)
    return originalSet(key, value)
  }
  await Promise.all([sp.assemble(shared), sp.assemble(shared)])
  state.demotedComplete.set = originalSet
  assert.equal(seen.length, 2)
  assert.equal(new Set(seen).size, 2)
  assert.equal(seen.every(key => typeof key === 'symbol'), true)
  assert.equal(seen.every(key => state.demotedComplete.get(key)?.has('rival:per-token')), true)
  assert.equal(state.demotedComplete.has(shared), false)
  dispose()
})

test('bare model rules strip a provider prefix embedded in model', () => {
  const rules = plugin.normalizeConfig({ models: { 'gpt-6.2-sol': false } })
  assert.equal(plugin.isEnabledForModel(rules, { provider: 'openai', model: 'openai/gpt-6.2-sol' }), false)
  assert.equal(plugin.isEnabledForModel(rules, { provider: 'openai', model: 'gpt-6.2-sol' }), false)
  assert.equal(plugin.isEnabledForModel(rules, { provider: 'openai', model: 'gpt-6.3-astra' }), true)
  const providerRule = plugin.normalizeConfig({ models: { 'openai/gpt-*': true } })
  assert.equal(plugin.isEnabledForModel(providerRule, { provider: 'openai', model: 'openai/gpt-6.2-sol' }), true)
})

test('stripping neutralises functions.exec while keeping parallel discipline; bridge scopes PTC', () => {
  const stripped = plugin.CODEX_TEMPLATES['templates/gpt-6.2-sol.md'].stripped.text
  assert.equal(stripped.includes('functions.exec'), false)
  assert.equal(stripped.includes('parallelize independent tool calls'), true)
  assert.equal(stripped.includes('in one call to the declared shell tool'), true)
  assert.equal(Buffer.byteLength(plugin.BRIDGE_TEXT, 'utf8'), 1621)
  assert.equal(plugin.BRIDGE_TEXT.includes('pure PTC mode'), true)
  assert.equal(plugin.BRIDGE_TEXT.includes('in hybrid modes use the declared top-level entry'), true)
})
test('glob matcher handles pathological patterns linearly', () => {
  const evil = 'a'.repeat(20) + 'z'.repeat(20)
  for (const pattern of ['*'.repeat(30), 'a*a*a*a*a*a*a*a*a*a*a*a*a*a*a*b', 'gpt-*-*-*-*-*-*-*-*-*-*-*']) {
    const start = performance.now()
    const hit = plugin.matchModelPattern(pattern, { model: evil })
    const miss = plugin.matchModelPattern(pattern, { model: evil.replace(/a/g, 'c') })
    assert.ok(performance.now() - start < 250, `glob pattern ${pattern} took too long`)
    assert.equal(typeof hit, 'boolean')
    assert.equal(typeof miss, 'boolean')
  }
})

test('autoGpt uses token boundaries, not substring matching', () => {
  const rules = plugin.normalizeConfig({})
  const enabled = [
    'gpt', 'gpt-6.3-astra', 'gpt-oss-20b', 'gpt4o', 'gpt_x', 'gpt-5.2', 'GPT-4o',
  ]
  const disabled = [
    'notgpt-9', 'gptx', 'chatgpt-4o', 'agpt-1', 'my-gpt-4o', 'deepseek-chat',
  ]
  for (const model of enabled) {
    assert.equal(plugin.isEnabledForModel(rules, { provider: 'openai', model }), true, `expected ${model} to auto-enable`)
  }
  for (const model of disabled) {
    assert.equal(plugin.isEnabledForModel(rules, { provider: 'openai', model }), false, `expected ${model} to stay off`)
  }
})

test('loadCodexPrompt reports CRLF checkout as a fixable integrity failure', () => {
  const path = new URL('../prompts/codex-system-prompt.md', import.meta.url)
  const lf = readFileSync(path).toString('utf8')
  const crlf = lf.replace(/\n/g, '\r\n')
  const bom = '\ufeff' + lf
  const padded = '  ' + lf + '  '
  const expected = plugin.CODEX_PROMPT.sha256
  const dir = mkdtempSync(join(tmpdir(), 'dsh-codex-prompt-'))
  try {
    const cases = [['crlf.md', crlf, /CRLF/], ['bom.md', bom, /BOM/], ['padded.md', padded, /whitespace/]]
    for (const [name, text, hint] of cases) {
      const file = join(dir, name)
      writeFileSync(file, text, 'utf8')
      assert.throws(() => loadCodexPrompt(file, expected), (error) => {
        assert.match(error.message, /integrity check failed/)
        assert.match(error.message, hint)
        return true
      })
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('loadCodexPrompt accepts a file: URL string', () => {
  const url = new URL('../prompts/codex-system-prompt.md', import.meta.url).href
  const prompt = loadCodexPrompt(url, plugin.CODEX_PROMPT.sha256)
  assert.equal(prompt.sha256, plugin.CODEX_PROMPT.sha256)
})

test('section order constants stay shared between guard and bridge', async () => {
  const order = await import('../lib/order.js')
  const guard = await import('../lib/guard/index.js')
  const bridge = await import('../lib/bridge.js')
  assert.equal(guard.OUR_SECTION_ORDER, order.OUR_SECTION_ORDER)
  assert.equal(bridge.BRIDGE_SECTION_DEFINITION.order, order.BRIDGE_ORDER)
  assert.equal(order.BRIDGE_ORDER, order.OUR_SECTION_ORDER + 1)
  assert.equal(order.RETIRE_ORDER, order.OUR_SECTION_ORDER + 2)
})

test('config schema defaults are derived from DEFAULT_COMPAT_DROP', () => {
  assert.equal(plugin.DEFAULT_COMPAT_DROP.length, 3)
  assert.throws(() => { plugin.DEFAULT_COMPAT_DROP.push('x') }, 'source default list is frozen')
  const normalized = plugin.normalizeConfig({ mode: 'compat' })
  assert.deepEqual(normalized.compat.drop, plugin.DEFAULT_COMPAT_DROP)
  assert.throws(() => { normalized.compat.drop.push('harness:injected-context') })
  const custom = plugin.normalizeConfig({ mode: 'compat', compat: { drop: ['harness:identity'] } })
  assert.deepEqual(custom.compat.drop, ['harness:identity'])
})

test('schema rejects the same section names normalizeConfig rejects', () => {
  const bad = [' ', '', 'a b', 'a\tb', 'a\nb', ' a']
  for (const name of bad) {
    const check = plugin.Config['~standard'].validate({ compat: { drop: [name] } })
    assert.ok(!check.value, `schema should reject ${JSON.stringify(name)}`)
    assert.throws(() => plugin.normalizeConfig({ compat: { drop: [name] } }))
  }
  const good = plugin.Config['~standard'].validate({ compat: { drop: ['harness:identity', 'a-b.c_d'] } })
  assert.ok(good.value, 'schema should accept valid section names')
})
