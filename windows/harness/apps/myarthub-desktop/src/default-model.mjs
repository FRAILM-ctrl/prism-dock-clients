/** Preserve the existing default-model service while recording explicit user overrides in the Prism Dock account scope. */
import { Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { AgentDefaultModelConfig } from '@deepseek-ai/dsh-agent-default-model'
import { initialization, nativeRequest, onConfig, onDefaultPolicy } from './bridge.mjs'

/** Official defaults follow releases until the user explicitly saves a personal default. */
export default class MyArtHubDefaultModel extends AgentDefaultModelConfig {
  static Config = z.object({
    provider: z.string().volatile(),
    model: z.string().volatile(),
    reasoningEffort: z.string().volatile(),
  })

  constructor(ctx, config) {
    super(ctx, config)
    this.profileConfig = config
    this.manual = true
    this.official = null
    this.initialized = false
    ctx.effect(() => onConfig(content => this.setOfficial(content)), 'myarthub: official default updates')
    ctx.effect(() => onDefaultPolicy(policy => { if (typeof policy.manualDefault === 'boolean') this.manual = policy.manualDefault }), 'myarthub: explicit recommendation restore')
  }
  async [Service.init]() {
    const initial = await initialization()
    this.manual = initial.manualDefault
    this.setOfficial(initial.content)
    this.initialized = true
  }
  setOfficial(content) {
    const model = content.models.find(model => model.kind === 'text' && model.publicId === content.defaults.text)
    if (!model) throw new Error('官方默认文本模型缺失')
    this.official = { provider: 'myarthub-' + model.protocol, model: model.publicId }
  }
  currentSelection() {
    if (!this.initialized) throw new Error('Prism Dock model selection is not initialized')
    return this.manual && this.profileConfig.provider.get() && this.profileConfig.model.get()
      ? super.currentSelection() : { ...this.official }
  }
  async saveSelection(next) { await nativeRequest('personal-default', {}); await super.saveSelection(next); this.manual = true }
}
