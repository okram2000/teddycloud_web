/**
 * Fehlversuche je Client-IP, im Speicher.
 *
 * Ergaenzt die Kontosperre (users.locked_until): die sperrt einen Namen, dieses
 * Limit bremst das Durchprobieren vieler Namen von einer Adresse. Bewusst nicht
 * persistent - ein BFF-Neustart setzt es zurueck, die Kontosperre bleibt.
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

    /** true, wenn von dieser Adresse aktuell keine Versuche mehr angenommen werden. */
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
