// Online purchase is paused until checkout can issue license keys the app accepts.
export function onRequestPost() {
  return new Response(
    JSON.stringify({ error: 'Online purchase is not available. Contact par@datomer.eu.' }),
    { status: 410, headers: { 'Content-Type': 'application/json' } }
  )
}
