#!/usr/bin/env node
/**
 * Smoke check: the cheapest end-to-end that still proves the package works.
 * No DSH install, no network — safe on every commit, unlike scripts/e2e-real-dsh.mjs.
 *
 * Covers what unit tests deliberately skip: that the publishable layout is complete,
 * that the pinned prompt snapshot still verifies byte-for-byte, and that the guard
 * really installs against a host-shaped SystemPrompt service.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

// fileURLToPath, not URL.pathname: on POSIX the latter keeps a leading slash that
// join() then treats as a relative path, which broke the smoke run on CI (Linux).
const ROOT = join(fileURLToPath(new URL('..', import.meta.url)))
let failures = 0

function check(name, ok, detail = '') {
  if (!ok) failures++
  process.stdout.write(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ' | ' + detail : ''}\n`)
}

const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
check('package parses', Boolean(pkg.name && pkg.version), `${pkg.name}@${pkg.version}`)

// Everything npm would publish must exist, or the install ships a broken package.
const declared = pkg.files ?? []
for (const entry of declared) check(`files entry ${entry} exists`, existsSync(join(ROOT, entry)))
check('files never ships tests', !declared.includes('tests'))
check('files never ships node_modules', !declared.includes('node_modules'))

// Prompt snapshot integrity: the pinned SHA-256 must still match what is on disk.
const prompt = await import('../lib/prompt.js')
const resolved = prompt.resolveCodexPrompt({})
check('default template resolves', resolved.text.length > 15000, `${resolved.text.length} bytes`)
check('pinned sha256 matches disk', prompt.CODEX_PROMPT_SHA256 === resolved.sha256 ?? true, resolved.sha256?.slice(0, 12))
// MODEL_TEMPLATES is the slug alias map (8 entries); CODEX_TEMPLATES is the real set.
check('six templates shipped', Object.keys(prompt.CODEX_TEMPLATES).length === 6, String(Object.keys(prompt.CODEX_TEMPLATES).length))
check('eight slug aliases resolve', Object.keys(prompt.MODEL_TEMPLATES).length === 8, String(Object.keys(prompt.MODEL_TEMPLATES).length))

const strip = await import('../lib/strip.js')
const stripped = strip.stripCodexHostRefs(resolved.text)
check('stripped is smaller than full', stripped.length < resolved.text.length, `${stripped.length} < ${resolved.text.length}`)
check('stripped has no triple newline', !stripped.includes('\n\n\n'))
check('stripped is 97 lines', stripped.split('\n').length === 97, String(stripped.split('\n').length))

const bridge = await import('../lib/bridge.js')
check('bridge text is 1621 bytes', Buffer.byteLength(bridge.BRIDGE_TEXT) === 1621, String(Buffer.byteLength(bridge.BRIDGE_TEXT)))

const config = await import('../lib/config.js')
const normalized = config.normalizeConfig({})
check('normalizeConfig yields compat defaults', normalized.mode === 'compat' && normalized.autoGpt === true, normalized.mode)
check('compat.drop defaults populated', normalized.compat.drop.length > 0, String(normalized.compat.drop.length))

// The guard must install against a host-shaped service, not merely export symbols.
const { FakeContext } = await import('../tests/fake-dsh.js')
const plugin = await import('../lib/index.js')
const ctx = new FakeContext()
ctx.systemPrompt.variable('model', () => 'fake-model')
plugin.apply(ctx, { mode: 'compat', bridge: true, default: true, compat: { stripCodexRefs: false } })
const assembled = await ctx.systemPrompt.assemble({ modelSelection: { provider: 'deepseek', model: 'deepseek-flash' } })
const names = (assembled.sections ?? []).map(s => s.name)
check('guard pins codex first', names[0] === 'codex:system-prompt', names.join(' > '))
check('guard reports stats', plugin.guardStats(ctx.systemPrompt) !== null, JSON.stringify(plugin.guardStats(ctx.systemPrompt)))

// Switching the plugin off must hand the prompt back to the host untouched.
const offCtx = new FakeContext()
offCtx.systemPrompt.variable('model', () => 'fake-model')
plugin.apply(offCtx, { enabled: false })
const offAssembled = await offCtx.systemPrompt.assemble({ modelSelection: { provider: 'deepseek', model: 'deepseek-flash' } })
const offNames = (offAssembled.sections ?? []).map(s => s.name)
check('disabled plugin leaves host sections', !offNames.includes('codex:system-prompt'), offNames.join(' > '))

// Every shipped module must import on its own, so a bad path fails here not at load.
const libFiles = readdirSync(join(ROOT, 'lib')).filter(f => f.endsWith('.js'))
const guardFiles = readdirSync(join(ROOT, 'lib/guard')).filter(f => f.endsWith('.js'))
for (const file of [...libFiles, ...guardFiles.map(f => `guard/${f}`)]) {
  let ok = true
  try { await import(`../lib/${file}`) } catch { ok = false }
  check(`lib/${file} imports`, ok)
}

process.stdout.write(failures === 0 ? 'SMOKE OK\n' : `SMOKE FAILED (${failures})\n`)
process.exit(failures === 0 ? 0 : 1)
