#!/usr/bin/env node
/**
 * End-to-end check against the REAL DSH SystemPrompt implementation.
 *
 * The desktop app packs `@deepseek-ai/dsh-system-prompt` inside `app.asar`, and the
 * published npm version (0.0.1-rc.1) is far older than what ships in the app, so the
 * only faithful host is the one on this machine. This script unpacks the needed
 * packages from the asar into a temp dir, mounts the real service, applies this
 * plugin, and asserts the assembled section order/text for a matrix of configs.
 *
 * Skips cleanly (exit 0) when no asar is found, so CI stays green on machines
 * without a DSH desktop install. See docs/debug_md/e2e.md for the pitfalls.
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const REPO = dirname(dirname(fileURLToPath(import.meta.url)))
const ASAR_CANDIDATES = [
  process.env.DSH_APP_ASAR,
  'D:/dsh/resources/app.asar',
  'C:/Program Files/dsh/resources/app.asar',
  join(process.env.LOCALAPPDATA ?? '', 'dsh/resources/app.asar'),
].filter(Boolean)

function findAsar() {
  for (const candidate of ASAR_CANDIDATES) {
    try {
      if (existsSync(candidate)) return { path: candidate, stamp: statSync(candidate).size + ':' + statSync(candidate).mtimeMs }
    } catch {
      /* next candidate */
    }
  }
  return null
}

/** Unpack every file under `prefix` of an asar archive. Offsets are strings; base is 8 + headerSize. */
function unpackAsar(asarPath, prefix, destRoot) {
  const fd = readFileSync(asarPath)
  const headerSize = fd.readUInt32LE(4)
  const jsonStart = 16
  const jsonLen = fd.readUInt32LE(12)
  const header = JSON.parse(fd.subarray(jsonStart, jsonStart + jsonLen).toString('utf8'))
  const base = 8 + headerSize
  let count = 0
  const walk = (node, rel) => {
    for (const [name, child] of Object.entries(node.files ?? {})) {
      const next = rel ? `${rel}/${name}` : name
      if (child.files) {
        walk(child, next)
        continue
      }
      const offset = Number(child.offset)
      if (!Number.isFinite(offset) || child.unpacked || child.size === undefined) continue
      const target = join(destRoot, next)
      mkdirSync(dirname(target), { recursive: true })
      writeFileSync(target, fd.subarray(base + offset, base + offset + child.size))
      count++
    }
  }
  // `prefix` is rooted at the archive root, e.g. `dsh/node_modules/@deepseek-ai`.
  const parts = prefix.split('/')
  // The accumulator is the archive root node itself (`header.files` is its children map).
  const target = parts.reduce((node, part) => node?.files?.[part], header)
  if (!target) throw new Error(`asar has no ${prefix}`)
  // Walk the subtree itself so files land under `destRoot/<package name>`; scoped
  // names keep their `@scope/` segment instead of collapsing to the bare name.
  const scope = parts.at(-2)?.startsWith('@') ? parts.at(-2) : null
  const rel = scope ? scope + '/' + parts.at(-1) : parts.at(-1)
  walk(target, rel)
  return count
}

/** Read one file out of an opened asar archive; returns null when absent. */
function readAsarFile(archive, segments) {
  let node = archive.header
  for (const segment of segments) node = node?.files?.[segment]
  if (!node || node.files || node.offset === undefined) return null
  const offset = Number(node.offset)
  if (!Number.isFinite(offset)) return null
  return archive.fd.subarray(archive.base + offset, archive.base + offset + node.size)
}

/** Open an asar once so its header is not reparsed per package. */
function openAsar(asarPath) {
  const fd = readFileSync(asarPath)
  const jsonLen = fd.readUInt32LE(12)
  return { fd, header: JSON.parse(fd.subarray(16, 16 + jsonLen).toString('utf8')), base: 8 + fd.readUInt32LE(4) }
}

/**
 * Walk the runtime dependency graph from the packages this E2E imports, so only the
 * needed subset of the app's node_modules is unpacked (the full tree is ~266MB).
 * Scoped package names are two path segments deep.
 */
function dependencyClosure(archive, entryPoints) {
  const modules = archive.header.files?.dsh?.files?.node_modules?.files ?? {}
  const known = new Map()
  for (const [name, node] of Object.entries(modules)) {
    if (name.startsWith('@')) {
      for (const [inner, child] of Object.entries(node.files ?? {})) known.set(name + '/' + inner, child)
    } else {
      known.set(name, node)
    }
  }
  const wanted = new Set()
  const queue = [...entryPoints]
  while (queue.length > 0) {
    const name = queue.shift()
    if (wanted.has(name) || !known.has(name)) continue
    wanted.add(name)
    const manifest = readAsarFile(archive, ['dsh', 'node_modules'].concat(name.split('/'), ['package.json']))
    if (!manifest) continue
    let dependencies
    try {
      dependencies = JSON.parse(manifest.toString('utf8')).dependencies ?? {}
    } catch {
      continue
    }
    queue.push(...Object.keys(dependencies))
  }
  return [...wanted]
}
const asar = findAsar()
if (!asar) {
  console.log('SKIP: no DSH app.asar found (set DSH_APP_ASAR to enable)')
  process.exit(0)
}

const cacheKey = createHash('sha256').update(asar.path + asar.stamp).digest('hex').slice(0, 16)
const workDir = join(tmpdir(), `dsh-codex-prompt-e2e-${cacheKey}`)
if (!existsSync(join(workDir, '.complete'))) {
  rmSync(workDir, { recursive: true, force: true })
  mkdirSync(join(workDir, 'node_modules'), { recursive: true })
  const archive = openAsar(asar.path)
  // Every `@deepseek-ai/*` package is a candidate entry: the host wires services
  // together by name, so a transitive import may not appear in any manifest.
  const scoped = Object.keys(archive.header.files?.dsh?.files?.node_modules?.files?.['@deepseek-ai']?.files ?? {})
    .map(inner => '@deepseek-ai/' + inner)
  const packages = dependencyClosure(archive, scoped.concat(['@deepseek-ai/cordis', '@deepseek-ai/dsh-system-prompt']))
  const prefix = packages.length + ' packages'
  console.log(`unpacking ${prefix} from ${asar.path} ...`)
  let files = 0
  for (const name of packages) files += unpackAsar(asar.path, 'dsh/node_modules/' + name, join(workDir, 'node_modules'))
  writeFileSync(join(workDir, '.complete'), String(files))
  console.log(`unpacked ${files} files`)
}

// Windows needs file:// URLs for absolute paths in dynamic import().
const load = relative => import(pathToFileURL(join(workDir, relative)).href)

const { Context, Service } = await load('node_modules/@deepseek-ai/cordis/lib/index.js')
const { SystemPrompt } = await load('node_modules/@deepseek-ai/dsh-system-prompt/lib/index.js')
const plugin = await import(pathToFileURL(join(REPO, 'lib/index.js')).href)

// The real SystemPrompt declares `static inject = ['sessionProjections']`; cordis
// silently skips mounting when an injected service is absent, so supply a stub that
// registers under that name. `Service` must come from the same cordis instance.
class SessionProjectionsStub extends Service {
  constructor(ctx) {
    super(ctx, 'sessionProjections')
  }
}

// Mounting is asynchronous: cordis resolves the injection graph on the next tick,
// so every fresh host has to yield once before `ctx.systemPrompt` exists.
async function freshService() {
  const ctx = new Context()
  ctx.plugin(SessionProjectionsStub, {})
  await new Promise(resolve => setTimeout(resolve, 50))
  // `personaPrefix`/`personaSuffix` are volatile config fields: they must be
  // getter objects, not plain strings, or the constructor throws.
  const sp = new SystemPrompt(ctx, {
    includeHarnessIdentity: false,
    includeRuntimeContext: false,
    personaPrefix: { get: () => '' },
    personaSuffix: { get: () => '' },
    toolOrder: undefined,
  })
  if (!ctx.systemPrompt) throw new Error('SystemPrompt failed to mount on the real host')
  return { ctx, sp }
}

function hostSections(ctx, sp) {
  sp.section({ name: 'harness:identity', order: 100, text: 'HOST IDENTITY MARKER', interpolate: false })
  sp.section({ name: 'deployment:persona-prefix', order: 110, text: 'HOST PERSONA MARKER', interpolate: false })
  sp.section({ name: 'host-runtime', order: 200, text: 'HOST RUNTIME MARKER', interpolate: false })
  sp.section({ name: 'deployment:persona-suffix', order: 10200, text: '', interpolate: false })
  void ctx
}

const BASE = { default: true, bridge: true }

const SCENARIOS = [
  { id: 'compat-default', model: 'deepseek-v4', expect: ['codex:system-prompt', 'codex:environment-bridge', 'host-runtime', 'deployment:persona-suffix'] },
  { id: 'strip-off', model: 'deepseek-v4', config: { compat: { stripCodexRefs: false } }, expect: ['codex:system-prompt', 'codex:environment-bridge', 'host-runtime', 'deployment:persona-suffix'] },
  { id: 'override', model: 'deepseek-v4', config: { mode: 'override' }, expect: ['codex:system-prompt'] },
  { id: 'switch-off', model: 'deepseek-v4', config: { default: false }, expect: ['harness:identity', 'deployment:persona-prefix', 'host-runtime', 'deployment:persona-suffix'] },
  { id: 'autogpt-astra', model: 'gpt-6.3-astra', config: { default: false }, expect: ['codex:system-prompt', 'codex:environment-bridge', 'host-runtime', 'deployment:persona-suffix'] },
  { id: 'autogpt-chatgpt-excluded', model: 'chatgpt-4o', config: { default: false }, expect: ['harness:identity', 'deployment:persona-prefix', 'host-runtime', 'deployment:persona-suffix'] },
  { id: 'autogpt-gptx-excluded', model: 'gptx', config: { default: false }, expect: ['harness:identity', 'deployment:persona-prefix', 'host-runtime', 'deployment:persona-suffix'] },
  { id: 'models-rule-false-wins', model: 'gpt-6.3-astra', config: { default: false, models: { 'gpt-6.3-astra': false } }, expect: ['harness:identity', 'deployment:persona-prefix', 'host-runtime', 'deployment:persona-suffix'] },
  { id: 'drop-empty', model: 'deepseek-v4', config: { compat: { drop: [] } }, expect: ['codex:system-prompt', 'codex:environment-bridge', 'harness:identity', 'deployment:persona-prefix', 'host-runtime', 'deployment:persona-suffix'] },
  { id: 'unknown-model-default-false', model: '', config: { default: false }, expect: ['harness:identity', 'deployment:persona-prefix', 'host-runtime', 'deployment:persona-suffix'] },
]

let failures = 0
for (const scenario of SCENARIOS) {
  const { ctx, sp } = await freshService()
  hostSections(ctx, sp)
  plugin.apply(ctx, { ...BASE, ...scenario.config })
  const context = { modelSelection: { model: scenario.model, provider: 'deepseek' }, scope: { surface: { nodes: [] } } }
  const assembled = await sp.assemble(context)
  const names = assembled.sections.map(section => section.name)
  const ok = JSON.stringify(names) === JSON.stringify(scenario.expect)
  if (!ok) failures++
  const first = assembled.sections[0]
  console.log(`${ok ? 'PASS' : 'FAIL'} ${scenario.id} | model=${scenario.model || '(none)'} | ${names.join(' > ')} | first=${first ? first.text.length : 0}b`)
  if (!ok) console.log(`       expected: ${scenario.expect.join(' > ')}`)
}

// Two consecutive assemblies must each put Codex first and never duplicate it.
{
  const { ctx, sp } = await freshService()
  hostSections(ctx, sp)
  plugin.apply(ctx, { ...BASE, compat: { drop: ['deployment:persona-prefix'] } })
  const context = { modelSelection: { model: 'deepseek-v4', provider: 'deepseek' }, scope: { surface: { nodes: [] } } }
  const first = await sp.assemble(context)
  const second = await sp.assemble(context)
  const codexFirst = assembled => assembled.sections[0]?.name === 'codex:system-prompt'
  const noDupes = assembled => new Set(assembled.sections.map(section => section.name)).size === assembled.sections.length
  const ok = codexFirst(first) && codexFirst(second) && noDupes(first) && noDupes(second)
  if (!ok) failures++
  console.log(`${ok ? 'PASS' : 'FAIL'} repeat-assemble | ${first.sections.map(s => s.name).join(' > ')}`)
}

const stats = plugin.guardStats((await freshService()).sp)
console.log('guardStats(installed):', JSON.stringify(stats))
console.log(failures === 0 ? 'E2E OK' : `E2E FAILED (${failures})`)
process.exit(failures === 0 ? 0 : 1)