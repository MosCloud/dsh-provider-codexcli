/**
 * Per-request threadSection authority guard (Step 20 / 09c).
 * The entry snapshot is the upper bound; later changes can only shrink/revoke,
 * never expand. Once revoked the first reason is retained for the whole turn.
 */
export interface SectionSnapshot { readonly name: string; readonly epoch: number; readonly usable: boolean }
export type SectionRevokeReason = 'display_disabled' | 'scope_changed'
export type SectionDecision = { readonly allowed: true } | { readonly allowed: false; readonly reason: SectionRevokeReason }

export class SectionGuard {
  private revokedReason: SectionRevokeReason | undefined
  private constructor(private readonly entry: SectionSnapshot) {}

  static capture(read: () => { name: string; epoch: number; usable?: boolean }): SectionGuard {
    try {
      const value = read()
      return new SectionGuard(Object.freeze({ name: typeof value.name === 'string' ? value.name : '', epoch: typeof value.epoch === 'number' ? value.epoch : -1, usable: value.usable !== false }))
    } catch {
      return new SectionGuard(Object.freeze({ name: '', epoch: -1, usable: false }))
    }
  }

  get snapshot(): SectionSnapshot { return this.entry }

  /** Re-read the live source and return the current authority for this request only. */
  check(read: () => { name: string; epoch: number; usable?: boolean }): SectionDecision {
    let live: { name: string; epoch: number; usable?: boolean }
    try { live = read() } catch { live = { name: '', epoch: -1, usable: false } }
    return this.checkValue(live)
  }

  /** Same revocation rules with an already-read live snapshot. */
  checkValue(live: { name: string; epoch: number; usable?: boolean }): SectionDecision {
    if (this.revokedReason === undefined) {
      if (!this.entry.usable || this.entry.name.length === 0) {
        this.revokedReason = 'display_disabled'
      } else if (live.usable === false || live.epoch !== this.entry.epoch || live.name !== this.entry.name) {
        this.revokedReason = live.usable === false || live.name.length === 0 ? 'display_disabled' : 'scope_changed'
      }
    }
    return this.revokedReason === undefined ? { allowed: true } : { allowed: false, reason: this.revokedReason }
  }
}
