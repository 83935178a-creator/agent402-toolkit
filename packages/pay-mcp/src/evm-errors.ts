// Base (EVM) error type kept apart from evm-wallet.ts, so the payment path can recognise it without loading viem or @x402/evm
// (those load only when a Base wallet is set up; see evm-load.ts).

/** Thrown when a signed authorization does not match what was checked; the caller records it as refused (signed, not sent) */
export class EvmAuthorizationMismatch extends Error {
  constructor(public readonly detail: string) { super(`evm_authorization_mismatch: ${detail}`); }
}
