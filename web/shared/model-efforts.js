const hydrogen = /^local-antigravity\/gemini-4-hydrogen-(low|medium|high|xhigh)$/
export const hydrogenRef = 'local-antigravity/gemini-4-hydrogen'
export const hydrogenEffort = ref => hydrogen.exec(ref ?? '')?.[1]
export const modelEffortRef = ref => hydrogenEffort(ref) ? hydrogenRef : ref

export function savedModelEffort(settings, role, ref) {
  const picked = settings?.modelEfforts?.[role]?.[modelEffortRef(ref)]
  if (typeof picked === 'string') return picked
  if (ref?.startsWith('local-codex/')) return settings?.codexEfforts?.[ref.slice('local-codex/'.length)] ?? ''
  return ''
}
