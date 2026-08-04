/**
 * Verfuegbarkeit des BFF-Sidecars.
 *
 * Der Sidecar ist optional: laeuft er nicht, verhaelt sich die Oberflaeche wie
 * vorher und blendet die neuen Bereiche einfach aus. Deshalb wird einmal beim
 * Start /api/info abgefragt und das Ergebnis global bereitgestellt, statt in
 * jeder Komponente einen eigenen Fehlerpfad zu bauen.
 */

import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

import { bffApi, bffBaseUrl } from "./bffApi";
import type { BffInfo } from "../types/bffTypes";

interface BffContextValue {
    /** true, sobald /api/info erfolgreich beantwortet wurde. */
    available: boolean;
    /** Solange true, ist noch unklar, ob der Sidecar laeuft. */
    loading: boolean;
    info: BffInfo | null;
    /** Prueft erneut - z. B. nachdem der Sidecar neu gestartet wurde. */
    refresh: () => void;
}

const BffContext = createContext<BffContextValue>({
    available: false,
    loading: true,
    info: null,
    refresh: () => undefined,
});

export const BffProvider = ({ children }: { children: ReactNode }) => {
    const [info, setInfo] = useState<BffInfo | null>(null);
    const [loading, setLoading] = useState<boolean>(true);
    const [reloadToken, setReloadToken] = useState(0);

    useEffect(() => {
        let cancelled = false;

        if (bffBaseUrl() === "") {
            setLoading(false);
            return;
        }

        setLoading(true);
        bffApi
            .info()
            .then((result) => {
                if (!cancelled) setInfo(result);
            })
            .catch(() => {
                // Kein Fehler fuer den Nutzer: der Sidecar ist optional.
                if (!cancelled) setInfo(null);
            })
            .finally(() => {
                if (!cancelled) setLoading(false);
            });

        return () => {
            cancelled = true;
        };
    }, [reloadToken]);

    const value = useMemo<BffContextValue>(
        () => ({
            available: info !== null,
            loading,
            info,
            refresh: () => setReloadToken((token) => token + 1),
        }),
        [info, loading]
    );

    return <BffContext.Provider value={value}>{children}</BffContext.Provider>;
};

export const useBff = (): BffContextValue => useContext(BffContext);
