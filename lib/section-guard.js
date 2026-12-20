export class SectionGuard {
    entry;
    revokedReason;
    constructor(entry) {
        this.entry = entry;
    }
    static capture(read) {
        try {
            const value = read();
            return new SectionGuard(Object.freeze({ name: typeof value.name === 'string' ? value.name : '', epoch: typeof value.epoch === 'number' ? value.epoch : -1, usable: value.usable !== false }));
        }
        catch {
            return new SectionGuard(Object.freeze({ name: '', epoch: -1, usable: false }));
        }
    }
    get snapshot() { return this.entry; }
    /** Re-read the live source and return the current authority for this request only. */
    check(read) {
        let live;
        try {
            live = read();
        }
        catch {
            live = { name: '', epoch: -1, usable: false };
        }
        return this.checkValue(live);
    }
    /** Same revocation rules with an already-read live snapshot. */
    checkValue(live) {
        if (this.revokedReason === undefined) {
            if (!this.entry.usable || this.entry.name.length === 0) {
                this.revokedReason = 'display_disabled';
            }
            else if (live.usable === false || live.epoch !== this.entry.epoch || live.name !== this.entry.name) {
                this.revokedReason = live.usable === false || live.name.length === 0 ? 'display_disabled' : 'scope_changed';
            }
        }
        return this.revokedReason === undefined ? { allowed: true } : { allowed: false, reason: this.revokedReason };
    }
}
