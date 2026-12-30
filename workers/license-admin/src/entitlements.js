export function validEntitlements(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const { features, limits } = value
  if (!Array.isArray(features)
    || !features.every((feature) => typeof feature === 'string' && feature.length > 0)
    || new Set(features).size !== features.length) return false
  if (!limits || typeof limits !== 'object' || Array.isArray(limits)) return false
  return Object.entries(limits).every(([name, definition]) =>
    name.length > 0
    && definition && typeof definition === 'object' && !Array.isArray(definition)
    && Number.isSafeInteger(definition.value)
    && typeof definition.unit === 'string' && definition.unit.length > 0
  )
}
