/**
 * Gemeinsamer Cache fuer die Zuordnung Figur -> Besitzer.
 *
 * In der Uebersicht traegt jede Karte den Besitzer. Wuerde jede Karte selbst
 * fragen, waeren das bei 50 Figuren 50 Requests fuer eine Information, die der
 * BFF in einer Antwort liefert (`GET /api/v2/owners/assignments`). Deshalb ein
 * winziger Store statt eines weiteren Context-Providers: er teilt einen
 * laufenden Request unter allen Karten auf und benachrichtigt sie, wenn sich
 * die Zuordnung geaendert hat.
 */

import { useEffect, useState } from "react";

import { bffApi } from "./bffApi";
import type { BffOwnerAssignment } from "../types/bffTypes";

type AssignmentMap = ReadonlyMap<string, BffOwnerAssignment>;

const EMPTY: AssignmentMap = new Map();

let cache: AssignmentMap | null = null;
let inflight: Promise<AssignmentMap> | null = null;
const subscribers = new Set<(map: AssignmentMap) => void>();

const load = (): Promise<AssignmentMap> => {
    if (inflight !== null) return inflight;

    inflight = bffApi
        .listOwnerAssignments()
        .then(({ assignments }) => {
            const map = new Map(assignments.map((entry) => [entry.tonieUid.toLowerCase(), entry]));
            cache = map;
            subscribers.forEach((notify) => notify(map));
            return map as AssignmentMap;
        })
        .catch(() => {
            // Reason: der Sidecar ist optional - ohne ihn zeigen die Karten
            // einfach keinen Besitzer, statt eine Fehlerlawine auszuloesen.
            cache = EMPTY;
            subscribers.forEach((notify) => notify(EMPTY));
            return EMPTY;
        })
        .finally(() => {
            inflight = null;
        });

    return inflight;
};

/** Laedt die Zuordnungen neu und informiert alle Karten. Nach dem Speichern zu rufen. */
export const reloadOwnerAssignments = (): Promise<AssignmentMap> => {
    cache = null;
    inflight = null;
    return load();
};

/**
 * Zuordnungen als Map (Schluessel: RUID in Kleinschreibung).
 *
 * @param enabled false, solange der Sidecar nicht als verfuegbar bekannt ist.
 */
export const useOwnerAssignments = (enabled: boolean): AssignmentMap => {
    const [map, setMap] = useState<AssignmentMap>(cache ?? EMPTY);

    useEffect(() => {
        if (!enabled) return;

        let cancelled = false;
        const notify = (next: AssignmentMap) => {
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
