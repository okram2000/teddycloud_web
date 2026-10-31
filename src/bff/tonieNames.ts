/**
 * Gemeinsamer Cache fuer die Anzeigenamen der Figuren (Figur -> Name).
 *
 * Gleiches Muster wie ownerAssignments.ts: ein Request
 * (`GET /api/v2/tonie-names`) fuer alle Karten statt einer Anfrage je Karte.
 * Ohne Eintrag gilt der Modellname aus dem Katalog.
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
            // Reason: ohne BFF (oder aelteren BFF ohne Namen) zeigen die Karten
            // einfach den Modellnamen.
            cache = EMPTY;
            subscribers.forEach((notify) => notify(EMPTY));
            return EMPTY;
        })
        .finally(() => {
            inflight = null;
        });

    return inflight;
};

/** Laedt die Namen neu und informiert alle Karten. Nach dem Speichern zu rufen. */
export const reloadTonieNames = (): Promise<NameMap> => {
    cache = null;
    inflight = null;
    return load();
};

/**
 * Anzeigenamen als Map (Schluessel: RUID in Kleinschreibung).
 *
 * @param enabled false, solange der BFF bzw. das Feature nicht bekannt ist.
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

/** Namen einmalig als Promise - fuer Stellen ausserhalb des Renderns (z. B. Box-Karte). */
export const getTonieNames = (): Promise<NameMap> => (cache !== null ? Promise.resolve(cache) : load());
