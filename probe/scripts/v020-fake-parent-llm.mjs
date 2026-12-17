// Offline scripted parent model for the S3 DSH runtime integration probe.
import { appendFileSync } from 'node:fs'
import { LlmAdapter } from '@deepseek-ai/dsh-llm'

export const name = 'v020-fake-parent-llm'
export const inject = ['llm']

class ParentFixture extends LlmAdapter {
  constructor(trace) { super(); this.trace = trace; this.calls = new Map() }
  providerInfo(provider) { return { id: provider, name: 'V020 parent fixture' } }
  async listModels(provider) { return [{ provider, id: 'parent', name: 'parent', contextWindow: 32768 }] }
  async *stream(options) {
    const tools = (options.tools ?? []).map(tool => tool.name)
    appendFileSync(this.trace, JSON.stringify({
      sessionId: options.sessionId, provider: options.provider, model: options.model,
      purpose: options.purpose, tools,
    }) + '\n')
    if (options.purpose !== undefined) { yield* text('S0'); return }
    const key = options.sessionId ?? 'sessionless'
    const count = this.calls.get(key) ?? 0
    this.calls.set(key, count + 1)
    if (process.env.V020_PARENT_MODE === 'disconnect' && count > 0) { yield* text('PARENT_DISCONNECT_DONE'); return }
    if (process.env.V020_PARENT_MODE === 'interrupt') {
      if (count >= 2) { yield* text('PARENT_INTERRUPT_DONE'); return }
      if (count === 1) await new Promise(resolve => { setTimeout(resolve, 100) })
      const callId = `v020-interrupt-${count + 1}`
      const toolName = count === 0 ? 'subagent_codex_local' : 'interrupt_agent'
      const args = count === 0
        ? JSON.stringify({ description: 'V020 interrupt probe', prompt: 's0-child-task' })
        : JSON.stringify({ agent: 'agent-1' })
      yield { type: 'block-start', index: 0, blockType: 'tool-call' }
      yield { type: 'tool-call-delta', index: 0, id: callId, name: toolName, argumentsDelta: args }
      yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: callId, name: toolName, arguments: args } }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
      return
    }
    if (count === 1) { yield* text('PARENT_WAIT'); return }
    if (count === 3) { yield* text('PARENT_WAIT_2'); return }
    if (count === 4) { yield* text('PARENT_DONE'); return }
    const sendFollowup = count === 2
    const callId = `v020-call-${count + 1}`
    const toolName = sendFollowup ? 'send_message' : 'subagent_codex_local'
    const args = sendFollowup
      ? JSON.stringify({ agent: 'agent-1', message: 's0-child-followup' })
      : JSON.stringify({ description: 'V020 child probe', prompt: 's0-child-task' })
    yield { type: 'block-start', index: 0, blockType: 'tool-call' }
    yield { type: 'tool-call-delta', index: 0, id: callId, name: toolName, argumentsDelta: args }
    yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: callId, name: toolName, arguments: args } }
    yield { type: 'finish', reason: { kind: 'tool-calls' } }
  }
}

async function* text(value) {
  yield { type: 'block-start', index: 0, blockType: 'text' }
  yield { type: 'text-delta', index: 0, text: value }
  yield { type: 'block-end', index: 0, block: { type: 'text', text: value } }
  yield { type: 'usage', usage: { inputTokens: 1, outputTokens: 1 } }
  yield { type: 'finish', reason: { kind: 'stop' } }
}

export function apply(ctx) {
  const trace = process.env.V020_PARENT_TRACE
  if (!trace) throw new Error('V020_PARENT_TRACE is required')
  const catalogTrace = process.env.V020_MODEL_CATALOG_TRACE
  if (catalogTrace) {
    let recorded = false
    let attempts = 0
    const record = async () => {
      if (recorded || attempts > 20) return
      const providers = ctx.llm.listProviders()
      if (!providers.some(provider => provider.id === 'codex-cli-work')
        || !providers.some(provider => provider.id === 'codex-cli-agent')) return
      attempts += 1
      try {
        const agentModels = await ctx.llm.listModels('codex-cli-agent')
        const workModels = await ctx.llm.listModels('codex-cli-work')
        const directories = ctx.llm.listConfigurableProviders()
        recorded = true
        appendFileSync(catalogTrace, JSON.stringify({
          providers: providers.map(provider => provider.id),
          configurable: directories.map(provider => provider.provider),
          agentModels: agentModels.map(model => `${model.provider}/${model.id}`),
          workModels: workModels.map(model => `${model.provider}/${model.id}`),
        }) + '\n')
      } catch (error) {
        if (attempts > 20) appendFileSync(catalogTrace, JSON.stringify({ error: error instanceof Error ? error.message : String(error) }) + '\n')
        else setTimeout(() => { void record() }, 200)
      }
    }
    ctx.on('llm/adapters-updated', () => { setTimeout(() => { void record() }, 20) })
    setTimeout(() => { void record() }, 100)
  }
  const adapter = new ParentFixture(trace)
  ctx.effect(() => ctx.llm.registerAdapter(['v020fake'], adapter))
}
