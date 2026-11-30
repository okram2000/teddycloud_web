/**
 * Availability of the BFF sidecar.
 *
 * The sidecar is optional: if it is not running, the UI behaves as before
 * and simply hides the new sections. That is why /api/info is queried once
 * at startup and the result is provided globally, instead of building a
 * separate error path in every component.
 */

import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

import { bffApi, bffBaseUrl } from "./bffApi";
import type { BffInfo } from "../types/bffTypes";

interface BffContextValue {
    /** true as soon as /api/info has answered successfully. */
    available: boolean;
    /** While true, it is still unknown whether the sidecar is running. */
    loading: boolean;
    info: BffInfo | null;
    /** Checks again - e.g. after the sidecar was restarted. */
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
    // Reason: without a configured BFF URL there is nothing to wait for, so the first
    // render already matches upstream (no extra loading spinner).
    const [loading, setLoading] = useState<boolean>(() => bffBaseUrl() !== "");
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
                // Not an error for the user: the sidecar is optional.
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
        [info, loading],
    );

    return <BffContext.Provider value={value}>{children}</BffContext.Provider>;
};

export const useBff = (): BffContextValue => useContext(BffContext);
