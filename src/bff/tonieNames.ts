/**
 * Shared cache for the display names of the tonies (tonie -> name).
 *
 * Same pattern as ownerAssignments.ts: one request
 * (`GET /api/v2/tonie-names`) for all cards instead of one request per card.
 * Without an entry the model name from the catalog applies.
 */

import { useEffect, useState } from "react";

import { bffApi } from "./bffApi";

type NameMap = ReadonlyMap<string, string>;

const EMPTY: NameMap = new Map();

let cache: NameMap | null = null;
let inflight: Promise<NameMap> | null = null;
const subscribers = new Set<(map: NameMap) => void>();

const load = (): Promise<NameMap> => {
    if (inflight !== null) return inflight;

    inflight = bffApi
        .listTonieNames()
        .then(({ names }) => {
            const map = new Map(names.map((entry) => [entry.tonieUid.toLowerCase(), entry.name]));
            cache = map;
            subscribers.forEach((notify) => notify(map));
            return map as NameMap;
        })
        .catch(() => {
            // Reason: without a BFF (or with an older BFF without names) the cards
            // simply show the model name.
            cache = EMPTY;
            subscribers.forEach((notify) => notify(EMPTY));
            return EMPTY;
        })
        .finally(() => {
            inflight = null;
        });

    return inflight;
};

/** Reloads the names and notifies all cards. Call after saving. */
export const reloadTonieNames = (): Promise<NameMap> => {
    cache = null;
    inflight = null;
    return load();
};

/**
 * Display names as a map (key: RUID in lower case).
 *
 * @param enabled false as long as the BFF or the feature is not known.
 */
export const useTonieNames = (enabled: boolean): NameMap => {
    const [map, setMap] = useState<NameMap>(cache ?? EMPTY);

    useEffect(() => {
        if (!enabled) return;

        let cancelled = false;
        const notify = (next: NameMap) => {
            if (!cancelled) setMap(next);
        };
        subscribers.add(notify);

        if (cache === null) {
            void load();
        } else {
            notify(cache);
        }

        return () => {
            cancelled = true;
            subscribers.delete(notify);
        };
    }, [enabled]);

    return map;
};

/** Names once as a promise - for places outside of rendering (e.g. the box card). */
export const getTonieNames = (): Promise<NameMap> =>
    cache !== null ? Promise.resolve(cache) : load();
