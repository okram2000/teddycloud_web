/**
 * Failed attempts per client IP, in memory.
 *
 * Complements the account lockout (users.locked_until): that locks one name, this
 * limit slows down trying many names from one address. Deliberately not
 * persistent - a BFF restart resets it, the account lockout remains.
 */

interface Bucket {
    failures: number[];
}

export class FailureLimiter {
    private readonly buckets = new Map<string, Bucket>();

    constructor(
        private readonly maxFailures: () => number,
        private readonly windowMs: () => number
    ) {}

    private prune(key: string, now: number): Bucket {
        const bucket = this.buckets.get(key) ?? { failures: [] };
        const cutoff = now - this.windowMs();
        bucket.failures = bucket.failures.filter((at) => at > cutoff);
        if (bucket.failures.length === 0) this.buckets.delete(key);
        else this.buckets.set(key, bucket);
        return bucket;
    }

    /** true if no further attempts are currently accepted from this address. */
    isBlocked(key: string, now = Date.now()): boolean {
        return this.prune(key, now).failures.length >= this.maxFailures();
    }

    recordFailure(key: string, now = Date.now()): void {
        const bucket = this.prune(key, now);
        bucket.failures.push(now);
        this.buckets.set(key, bucket);
    }

    reset(): void {
        this.buckets.clear();
    }
}
