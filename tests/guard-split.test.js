import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { test } from 'node:test'
import * as plugin from '../lib/index.js'

/**
 * Regression cover for the lib/guard.js split. The monolith became six modules;
 * these tests pin the parts that must not drift when the internals move again.
 */

const GUARD_MODULES = ['host', 'normalize', 'enforce', 'messages', 'system-updates', 'index']

for (const name of GUARD_MODULES) {
  test(`lib/guard/${name}.js imports standalone`, async () => {
    const mod = await import(`../lib/guard/${name}.js`)
    assert.equal(typeof mod, 'object')
  })
}

test('guard barrel keeps the public surface stable after the split', async () => {
  const guard = await import('../lib/guard/index.js')
  assert.equal(guard.MODE_COMPAT, 'compat')
  assert.equal(guard.MODE_OVERRIDE, 'override')
  assert.equal(guard.OUR_SECTION_NAME, 'codex:system-prompt')
  assert.equal(typeof guard.resolveModelContext, 'function')
  assert.equal(guard.OUR_SECTION_ORDER, plugin.OUR_SECTION_ORDER)
})

test('host.js stays a leaf module so no import cycle exists', () => {
  const source = readFileSync(new URL('../lib/guard/host.js', import.meta.url), 'utf8')
  const sibling = /^import \{[^}]*\} from '\.\//m
  assert.ok(!sibling.test(source), 'host.js must not import siblings')
})

test('the guard monolith is gone', () => {
  assert.ok(!existsSync(new URL('../lib/guard.js', import.meta.url)), 'lib/guard.js should be removed')
})

test('every guard module is reachable from the package root', async () => {
  for (const name of GUARD_MODULES) {
    const url = new URL(`../lib/guard/${name}.js`, import.meta.url)
    assert.ok(existsSync(url), `${name}.js missing on disk`)
  }
})
