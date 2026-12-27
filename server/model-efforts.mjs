import { hydrogenEffort, modelEffortRef, savedModelEffort } from '../web/shared/model-efforts.js'

const three = ['low', 'medium', 'high']
const miniMax = [...three, 'xhigh', 'max']
const qwen4 = ['off', 'low', 'high', 'xhigh']
const qwen38 = ['off', 'low', 'medium', 'xhigh']
const thinkingFields = new Set(['thinking', 'enable_thinking', 'thinking_budget', 'reasoning_effort', 'reasoning', 'output_config'])

function hostOf(provider) {
  return URL.canParse(provider.baseURL) ? new URL(provider.baseURL).hostname : ''
}

// Match the actual transport and provider. OpenAI-compatible routes can support different values.
export function availableEfforts(provider, id) {
  if (provider.api === 'local-cli') return provider.models?.find(model => model.id === id)?.reasoningEfforts ?? []
  const host = hostOf(provider)
  if (provider.api === 'openai-completions' && /^(token-plan\.maas\.qianwenaiapi\.com|dashscope(?:-intl|-us)?\.aliyuncs\.com)$/.test(host)) {
    if (id === 'qwen4-max') return qwen4
    if (/^qwen3\.8-(max(?:-0902)?|flash)$/.test(id)) return qwen38
    if (/^qwen3\.[67]-(max|plus|flash)$/.test(id) || id === 'glm-5.2') return ['off', 'on']
  }
  if (provider.api === 'openai-completions' && /^api\.minimax\.(cn|io)$/.test(host) && id === 'MiniMax-M3.1-Flash') return miniMax
  if (provider.api === 'openai-completions' && host === 'api.deepseek.com' && /^(deepseek-flash|deepseek-v4-pro)$/.test(id)) return ['off', 'low', 'high', 'max']
  if (provider.api === 'google-generative' && /^(?:(?:[a-z0-9-]+-)?aiplatform\.googleapis\.com|aiplatform\.(?:us|eu)\.rep\.googleapis\.com)$/.test(host)) {
    if (/^gemini-4-(hydrogen|neon)$/.test(id)) return [...three, 'xhigh']
    if (/^gemini-(4-(argon|carbon)|3\.(1-pro-preview|[78]-flash))$/.test(id)) return three
    if (/^gemini-3(?:\.1-flash-lite|-flash-preview|\.5-flash(?:-lite)?|\.6-flash)$/.test(id)) return ['minimal', ...three]
  }
  return []
}

export function configuredRequest(provider, id, requests, settings) {
  const originalRef = provider.id + '/' + id
  const ref = modelEffortRef(originalRef)
  const model = ref.slice(ref.indexOf('/') + 1)
  const choices = availableEfforts(provider, model)
  const role = requests.effortRole === 'chat' ? 'chat' : 'helper'
  const effort = [hydrogenEffort(originalRef), requests.effortOverride, savedModelEffort(settings, role, ref)].find(value => choices.includes(value))
  if (provider.api === 'local-cli') return { provider, model, request: { ...requests, reasoning: effort ? { effort } : undefined } }
  // Standard settings take effect for documented models, including "model default". Other advanced fields remain available.
  const extraBody = choices.length ? Object.fromEntries(Object.entries(provider.extraBody ?? {}).filter(([key]) => !thinkingFields.has(key))) : provider.extraBody
  const configured = { ...provider, ...(choices.length ? { thinking: '', extraBody } : {}) }
  return { provider: configured, model, request: { ...requests, reasoning: effort ? { effort, configured: true } : undefined } }
}

export function effortFields(provider, effort) {
  if (!effort) return {}
  const host = hostOf(provider)
  if (host === 'api.deepseek.com') return effort === 'off' ? { thinking: { type: 'disabled' } } : { reasoning_effort: effort }
  if (effort === 'off' || effort === 'on') return { enable_thinking: effort === 'on' }
  return { reasoning_effort: effort }
}
