// Shared client-state primitives: the error type, the control-base
// validator, and the browser-storage interface shared by the two handoff
// modules (client-state-handoff.ts, entry-handoff.ts).
//
// This is a leaf module — it imports nothing. It exists so the two
// handoff modules do not have to import each other for these symbols:
// entry-handoff.ts used to import them from client-state-handoff.ts
// while client-state-handoff.ts imported the entry-migration helpers
// from entry-handoff.ts, forming the repo's only import cycle.
// Everything below is moved verbatim; behaviour is locked by
// handoff.test.tsx. client-state-handoff.ts re-exports these symbols
// so existing importers are untouched.
export type ClientStateStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

export class ClientStateError extends Error {
  readonly code: string
  constructor(code: string) {
    super('Browser storage could not safely preserve the original operation. Keep its original reference and query it.')
    this.name = 'ClientStateError'; this.code = code
  }
}

export function clientStateControlBase(value: string): string {
  if (typeof value !== 'string' || !value.startsWith('/') || !value.endsWith('/api/control/v1') || /[?#%{}\\\s\p{Cc}]/u.test(value) || value.includes('//') || value.split('/').some(part => part === '.' || part === '..')) throw new ClientStateError('storage_scope_invalid')
  return value
}
