/**
 * In-Process-Lock je Pfad (ADR 0001, Leitplanke 5).
 *
 * Der C-Core sperrt seine Dateien nur prozessintern (include/mutex_manager.h),
 * daran kann ein fremder Prozess nicht teilnehmen. Der BFF serialisiert deshalb
 * wenigstens seine *eigenen* Writes strikt pro Datei - zwei parallele Requests
 * auf dieselbe Ressource koennen sich damit nicht ins read-modify-write graetschen.
 *
 * Folge, bewusst in Kauf genommen: der BFF ist nicht horizontal skalierbar.
 */

interface Chain {
    /** Auf dieses Promise wartet der naechste Zugriff. */
    tail: Promise<void>;
    /** Wie viele Zugriffe halten oder warten auf diesen Key. */
    waiters: number;
}

const chains = new Map<string, Chain>();

/** Nur fuer Tests/Diagnose: wie viele Pfade sind gerade belegt. */
export const activeLockCount = (): number => chains.size;

/**
 * Fuehrt `fn` unter dem Lock fuer `key` aus. Aufrufe auf denselben Key laufen
 * strikt nacheinander in Aufrufreihenfolge, Aufrufe auf verschiedene Keys parallel.
 *
 * @param key Lock-Schluessel, ueblicherweise ein absoluter Dateipfad.
 * @param fn Kritischer Abschnitt.
 * @returns Rueckgabewert von `fn`.
 */
export const withLock = async <T>(key: string, fn: () => Promise<T>): Promise<T> => {
    const existing = chains.get(key);
    const previous = existing?.tail ?? Promise.resolve();

    let release!: () => void;
    const current = new Promise<void>((resolve) => {
        release = resolve;
    });

    const chain: Chain = {
        // Reason: an die Kette des Vorgaengers anhaengen, damit die Reihenfolge stimmt.
        tail: previous.then(() => current),
        waiters: (existing?.waiters ?? 0) + 1,
    };
    chains.set(key, chain);

    await previous;

    try {
        return await fn();
    } finally {
        release();
        // Reason: der letzte Halter raeumt den Eintrag weg, sonst waechst die Map
        // mit jedem je benutzten Pfad. `chains.get` neu lesen - waiters kann sich
        // waehrend fn() erhoeht haben.
        const currentChain = chains.get(key);
        if (currentChain !== undefined) {
            currentChain.waiters -= 1;
            if (currentChain.waiters <= 0) {
                chains.delete(key);
            }
        }
    }
};
