/** Identifiers, idempotency keys and a deterministic corruption checksum. */

let fallbackCounter = 0

export function newId(prefix: string): string {
  const candidate =
    typeof globalThis.crypto !== 'undefined' && typeof globalThis.crypto.randomUUID === 'function'
      ? globalThis.crypto.randomUUID()
      : `${Date.now().toString(36)}-${(fallbackCounter++).toString(36)}`
  return `${prefix}_${candidate}`
}

/** Reusing a key must never produce a second rollback note or export. */
export function idempotencyKey(scope: string, ...parts: string[]): string {
  return `${scope}:${parts.join('|')}`
}

/** Detection of accidental corruption only — not a cryptographic signature. */
export function checksum(value: unknown): string {
  const text = JSON.stringify(value)
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}
