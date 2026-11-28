/**
 * In-process lock per path (ADR 0001, guardrail 5).
 *
 * The C core locks its files only within its own process
 * (include/mutex_manager.h), which another process cannot take part in. The
 * BFF therefore at least serializes its *own* writes strictly per file - two
 * parallel requests on the same resource cannot interfere with each other's
 * read-modify-write.
 *
 * Consequence, accepted deliberately: the BFF does not scale horizontally.
 */

interface Chain {
    /** The next access waits on this promise. */
    tail: Promise<void>;
    /** How many accesses hold or wait for this key. */
    waiters: number;
}

const chains = new Map<string, Chain>();

/** For tests/diagnostics only: how many paths are currently locked. */
export const activeLockCount = (): number => chains.size;

/**
 * Runs `fn` under the lock for `key`. Calls on the same key run strictly one
 * after another in call order; calls on different keys run in parallel.
 *
 * @param key Lock key, usually an absolute file path.
 * @param fn Critical section.
 * @returns Return value of `fn`.
 */
export const withLock = async <T>(key: string, fn: () => Promise<T>): Promise<T> => {
    const existing = chains.get(key);
    const previous = existing?.tail ?? Promise.resolve();

    let release!: () => void;
    const current = new Promise<void>((resolve) => {
        release = resolve;
    });

    const chain: Chain = {
        // Reason: append to the predecessor's chain so the order is preserved.
        tail: previous.then(() => current),
        waiters: (existing?.waiters ?? 0) + 1,
    };
    chains.set(key, chain);

    await previous;

    try {
        return await fn();
    } finally {
        release();
        // Reason: the last holder removes the entry, otherwise the map grows
        // with every path ever used. Re-read `chains.get` - waiters may have
        // increased during fn().
        const currentChain = chains.get(key);
        if (currentChain !== undefined) {
            currentChain.waiters -= 1;
            if (currentChain.waiters <= 0) {
                chains.delete(key);
            }
        }
    }
};
