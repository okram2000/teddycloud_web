/**
 * Shared cache for the tonie -> owner assignment.
 *
 * In the overview every card shows its owner. If each card asked on its own,
 * 50 tonies would mean 50 requests for information the BFF delivers in a
 * single response (`GET /api/v2/owners/assignments`). Hence a tiny store
 * instead of yet another context provider: it shares one in-flight request
 * among all cards and notifies them when the assignment has changed.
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
            // Reason: the sidecar is optional - without it the cards simply
            // show no owner instead of triggering an avalanche of errors.
            cache = EMPTY;
            subscribers.forEach((notify) => notify(EMPTY));
            return EMPTY;
        })
        .finally(() => {
            inflight = null;
        });

    return inflight;
};

/** Reloads the assignments and notifies all cards. Call after saving. */
export const reloadOwnerAssignments = (): Promise<AssignmentMap> => {
    cache = null;
    inflight = null;
    return load();
};

/**
 * Assignments as a map (key: RUID in lower case).
 *
 * @param enabled false as long as the sidecar is not known to be available.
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
