/**
 * Minimal faithful fake of DSH's Cordis Context + SystemPrompt semantics.
 * Mirrors the real 0.3.0-rc.4 implementation for offline unit tests:
 * scoped layers, latest-registration-wins, multiple-complete rejection,
 * waterfall ordering (prepend => outermost => post-next runs last),
 * complete-section restoration, interpolation and admission updates.
 */

export class FakeSystemPrompt {
  constructor(ctx, config = {}) {
    this.ctx = ctx
    this.layers = {
      global: this._newLayer(undefined),
      chainLayers: scope => {
        const chain = []
        let current = scope
        const visited = new Set()
        while (current && !visited.has(current)) {
          visited.add(current)
          chain.unshift(this._newLayer(current, current.sections))
          current = current.parent
        }
        return chain
      },
      merge: (scope, key) => {
        const map = new Map()
        for (const layer of [this.layers.global, ...this.layers.chainLayers(scope)]) {
          for (const [name, value] of layer[key]) map.set(name, value)
        }
        return map
      },
    }
    this.variables = new Map()
    this.variable = (name, provider) => {
      this.variables.set(name, provider)
      return () => this.variables.delete(name)
    }
    if (config.personaPrefix !== false) {
      this.section({
        name: 'deployment:persona-prefix',
        order: -1000,
        text: 'You are a coding agent powered by the {{model}} model.',
        replace: false,
      })
    }
  }

  _newLayer(scope, sections = new Map()) {
    return {
      scope,
      sections: sections instanceof Map ? sections : new Map(),
      contexts: new Map(),
      runtimeContextSuppressors: { isEmpty: () => true },
      toolProviders: new Map(),
      variables: new Map(),
    }
  }

  section(section) {
    const registration = { definition: section }
    const list = this.layers.global.sections.get(section.name) ?? []
    list.push(registration)
    this.layers.global.sections.set(section.name, list)
    return () => {
      registration.disposedAt = Date.now() + Math.random()
      const index = list.indexOf(registration)
      if (index >= 0) list.splice(index, 1)
      if (list.length === 0) this.layers.global.sections.delete(section.name)
    }
  }

  sectionInScope(scope, section) {
    const registration = { definition: section }
    const list = scope.sections.get(section.name) ?? []
    list.push(registration)
    scope.sections.set(section.name, list)
    return () => {
      registration.disposedAt = Date.now() + Math.random()
      const index = list.indexOf(registration)
      if (index >= 0) list.splice(index, 1)
      if (list.length === 0) scope.sections.delete(section.name)
    }
  }

  async assemble(context = {}) {
    const visibleLayers = [this.layers.global, ...this.layers.chainLayers(context.scope)]
    const sectionByName = new Map()
    for (const layer of visibleLayers) {
      for (const [name, registrations] of layer.sections) {
        for (const registration of registrations) sectionByName.set(name, registration.definition)
      }
    }
    const variables = {}
    for (const [name, provider] of this.variables) variables[name] = provider(context)
    const definitions = [...sectionByName.values()].sort((a, b) => a.order - b.order)
    const completes = definitions.filter(section => section.complete === true)
    if (completes.length > 1) {
      throw new Error(`multiple complete prompt sections are active: ${completes.map(s => JSON.stringify(s.name)).join(', ')}`)
    }
    const sections = []
    let completeSection
    for (const section of definitions) {
      const text = typeof section.text === 'function' ? section.text(context) : section.text
      const assembled = { name: section.name, order: section.order, text }
      if (section.interpolate !== undefined) assembled.interpolate = section.interpolate
      if (section.complete !== undefined) assembled.complete = section.complete
      if (section.complete === true) completeSection = { ...assembled }
      sections.push(assembled)
    }
    const assembly = { sections, contexts: [], variables }
    const transformed = await this.ctx.waterfall('system-prompt/assemble', assembly, context)
    const presentation = {
      ...transformed,
      sections: [...transformed.sections].sort((a, b) => a.order - b.order),
    }
    if (completeSection !== undefined) presentation.sections = [completeSection]
    const rendered = presentation.sections.map(section => ({
      name: section.name,
      order: section.order,
      text: section.interpolate === false ? section.text : interpolate(section.text, presentation.variables),
      complete: section.complete === true,
    }))
    return {
      ...presentation,
      rendered,
      systemUpdates: () => rendered.map(entry => ({ kind: 'active', ...entry })),
    }
  }
}

function interpolate(text, variables) {
  return text.replace(/\{\{(\w+)\}\}/g, (match, name) => {
    if (Object.hasOwn(variables, name)) return String(variables[name])
    throw new Error(`unknown prompt variable "${match}"`)
  })
}

export class FakeContext {
  constructor() {
    this.logger = {
      info() {},
      warn(message) { this.warnings.push(message) },
      warnings: [],
    }
    this.disposers = []
    this.listeners = new Map()
    this.systemPrompt = new FakeSystemPrompt(this)
  }

  effect(execute) {
    const result = execute()
    if (typeof result === 'function') this.disposers.push(result)
    else if (result && typeof result.dispose === 'function') this.disposers.push(() => result.dispose())
    return () => {
      const index = this.disposers.indexOf(result)
      if (index >= 0) this.disposers.splice(index, 1)
      if (typeof result === 'function') result()
    }
  }

  on(event, listener, options = {}) {
    const list = this.listeners.get(event) ?? []
    if (options.prepend) list.unshift(listener)
    else list.push(listener)
    this.listeners.set(event, list)
    return () => {
      const index = list.indexOf(listener)
      if (index >= 0) list.splice(index, 1)
    }
  }

  async waterfall(event, assembly, context) {
    const listeners = this.listeners.get(event) ?? []
    let next = async (currentAssembly = assembly) => currentAssembly
    for (let i = listeners.length - 1; i >= 0; i--) {
      const current = listeners[i]
      const inner = next
      next = (currentAssembly = assembly, currentContext = context) =>
        current(
          currentAssembly,
          currentContext,
          (nextAssembly = currentAssembly, nextContext = currentContext) => inner(nextAssembly, nextContext),
        )
    }
    return next(assembly, context)
  }

  dispose() {
    for (const dispose of this.disposers.splice(0).reverse()) dispose()
    this.listeners.clear()
  }
}

/** Render final active system text, matching DSH's trim + blank-line join. */
export function renderPrompt(assembly) {
  return assembly.rendered.map(section => section.text.trim()).filter(Boolean).join('\n\n')
}
