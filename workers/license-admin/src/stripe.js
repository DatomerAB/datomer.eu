const encoder = new TextEncoder()
const DEFAULT_TOLERANCE_SECONDS = 300

function constantTimeEqual(a, b) {
  if (a.length !== b.length) return false
  let difference = 0
  for (let index = 0; index < a.length; index += 1) {
    difference |= a.charCodeAt(index) ^ b.charCodeAt(index)
  }
  return difference === 0
}

function toHex(buffer) {
  return [...new Uint8Array(buffer)]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')
}

export async function verifyStripeSignature(rawBody, header, secret, {
  now = Date.now(),
  toleranceSeconds = DEFAULT_TOLERANCE_SECONDS,
} = {}) {
  if (typeof header !== 'string' || !header || !secret) return false

  const pieces = header.split(',').map((piece) => piece.trim())
  const timestampPiece = pieces.find((piece) => piece.startsWith('t='))
  const timestamp = timestampPiece ? Number(timestampPiece.slice(2)) : Number.NaN
  const signatures = pieces
    .filter((piece) => piece.startsWith('v1='))
    .map((piece) => piece.slice(3))
  if (!Number.isFinite(timestamp) || signatures.length === 0) return false
  if (Math.abs(now / 1000 - timestamp) > toleranceSeconds) return false

  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  )
  const mac = await crypto.subtle.sign(
    'HMAC',
    key,
    encoder.encode(`${timestamp}.${rawBody}`)
  )
  const expected = toHex(mac)
  return signatures.some((signature) => constantTimeEqual(signature, expected))
}

export async function fetchCheckoutPriceIds(sessionId, secretKey, fetchImpl = fetch) {
  const response = await fetchImpl(
    `https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(sessionId)}/line_items?limit=20`,
    { headers: { Authorization: `Bearer ${secretKey}` } }
  )
  if (!response.ok) {
    throw new Error(`Stripe line items request failed with status ${response.status}`)
  }
  const body = await response.json()
  if (body.has_more) {
    throw new Error('Checkout session has more line items than supported')
  }
  return (body.data || []).map((item) => item.price?.id).filter(Boolean)
}
