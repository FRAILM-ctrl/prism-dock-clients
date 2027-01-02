/** Preserve the existing default-model service while recording explicit user overrides in the Prism Dock account scope. */
import { Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { AgentDefaultModelConfig } from '@deepseek-ai/dsh-agent-default-model'
import { initialization, nativeRequest, onConfig, onDefaultPolicy } from './bridge.mjs'
import { isClaudeModel } from './model-efforts.mjs'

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
    this.policyRevision = 0
    this.official = null
    this.initialized = false
    ctx.effect(() => onConfig(content => this.setOfficial(content)), 'myarthub: official default updates')
    ctx.effect(() => onDefaultPolicy(policy => {
      if (typeof policy.manualDefault !== 'boolean') return
      this.policyRevision++
      this.setManual(policy.manualDefault)
    }), 'myarthub: explicit recommendation restore')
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
    this.claudeMessages = new Set(content.models
      .filter(m => m.kind === 'text' && m.protocol === 'messages' && isClaudeModel(m.publicId))
      .map(m => m.publicId))
  }
  currentSelection() {
    if (!this.initialized) throw new Error('Prism Dock model selection is not initialized')
    if (!this.manual || !this.profileConfig.provider.get() || !this.profileConfig.model.get()) return { ...this.official }
    const saved = super.currentSelection()
    // Resolve stale Prism defaults against the exact advertised ID without rewriting the user's profile.
    if (['myarthub-chat', 'myarthub-responses'].includes(saved.provider) && this.claudeMessages.has(saved.model)) {
      return { ...saved, provider: 'myarthub-messages' }
    }
    return saved
  }
  setManual(manual) {
    if (this.manual === manual) return
    this.manual = manual
    if (!this.initialized) return
    // The shared catalog holds the fallback for blank sessions. Recorded choices stay in the Session.
    const { provider } = this.currentSelection()
    try { this.ctx.emit('llm/models-updated', provider) }
    catch (error) { this.ctx.logger.warn('Prism Dock: default model changed but catalog notification failed', error) }
  }
  async saveSelection(next) {
    const revision = this.policyRevision
    const requested = { ...next }
    await super.saveSelection(requested)
    if (this.manual || revision !== this.policyRevision) return
    // The base service can keep the old profile when no editor is installed.
    const saved = super.currentSelection()
    if (saved.provider !== requested.provider || saved.model !== requested.model ||
        saved.reasoningEffort !== requested.reasoningEffort) return
    await nativeRequest('personal-default', {})
    if (revision === this.policyRevision) this.setManual(true)
  }
}
