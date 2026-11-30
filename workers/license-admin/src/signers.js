export const SIGNING_KEY_SETS = new Set(['default', 'tools'])

const KEY_SET_ENV = {
  default: {
    pem: 'LICENSE_V2_SIGNING_KEY_PEM',
    keyId: 'LICENSE_V2_KEY_ID',
    label: 'V2 license signing',
  },
  tools: {
    pem: 'TOOLS_LICENSE_SIGNING_KEY_PEM',
    keyId: 'TOOLS_LICENSE_KEY_ID',
    label: 'Tools license signing',
  },
}

function present(value) {
  return typeof value === 'string' && value.length > 0
}

export function signingKeySetLabel(keySet) {
  return KEY_SET_ENV[keySet]?.label || 'License signing'
}

// Returns the signer for a product's key set, or null when it is unknown or unconfigured.
export function resolveSigner(env, keySet) {
  const names = KEY_SET_ENV[keySet ?? 'default']
  if (!names) return null
  const privateKeyPem = env?.[names.pem]
  const keyId = env?.[names.keyId]
  if (!present(privateKeyPem) || !present(keyId)) return null
  return { privateKeyPem, keyId }
}

export function signingConfiguration(env) {
  return Object.fromEntries(Object.entries(KEY_SET_ENV).map(([keySet, names]) => [
    keySet,
    { private_key_present: present(env?.[names.pem]), key_id_present: present(env?.[names.keyId]) },
  ]))
}
