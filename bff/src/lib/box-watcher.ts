/**
 * Detects "tonie placed on box" by polling the core (ADR 0002, decision 3).
 *
 * The core keeps `internal.last_ruid` and `internal.last_ruid_time` per box
 * overlay (src/src/handler.c:1062). It sets both on RTNL events as well as on
 * claim/content requests from the box - so for every box, even without custom
 * firmware. A new timestamp is an event.
 */

import { config } from "../config.ts";
import { boxesRepo } from "../db/boxes-repo.ts";
import { coreClient } from "./core-client.ts";
import { handlePlacement, type PlacementOutcome } from "./auto-assign.ts";

/** Core value for "no tonie seen yet" (settings.c:215). */
const NO_RUID = "ffffffffffffffff";
const RUID_PATTERN = /^[0-9a-f]{16}$/;

export interface PollResult {
    boxId: string;
    ruid: string;
    outcome: PlacementOutcome;
}

let running: Promise<PollResult[]> | null = null;

const pollBoxes = async (): Promise<PollResult[]> => {
    const results: PollResult[] = [];
    for (const box of await coreClient.getBoxes()) {
        if (typeof box.ID !== "string" || box.ID === "") continue;
        let ruid: string;
        let time: number;
        try {
            ruid = (await coreClient.getBoxSetting("internal.last_ruid", box.ID)).toLowerCase();
            time = Number.parseInt(await coreClient.getBoxSetting("internal.last_ruid_time", box.ID), 10);
        } catch (err) {
            // A box with a broken overlay must not block the others.
            console.warn(`[bff] Box ${box.ID}: last_ruid not readable: ${(err as Error).message}`);
            continue;
        }
        if (!RUID_PATTERN.test(ruid) || ruid === NO_RUID || !Number.isFinite(time)) continue;

        const previous = boxesRepo.getState(box.ID);
        if (previous !== null && previous.lastRuid === ruid && previous.lastRuidTime === time) continue;

        // Reason: save the state only after applying the rule - if the process
        // dies in between, the event is processed again on the next run
        // (the rule is idempotent: assigning twice changes nothing).
        const outcome = handlePlacement(box.ID, ruid);
        boxesRepo.saveState({ boxId: box.ID, lastRuid: ruid, lastRuidTime: time });
        results.push({ boxId: box.ID, ruid, outcome });
    }
    return results;
};

/**
 * One polling pass. Passes never overlap - a second call during a running
 * pass gets that pass's result.
 *
 * @throws CoreError if the box list cannot be fetched.
 */
export const pollOnce = (): Promise<PollResult[]> => {
    running ??= pollBoxes().finally(() => {
        running = null;
    });
    return running;
};

/** Starts periodic polling. @returns Stop function. */
export const startBoxWatcher = (): (() => void) => {
    const interval = config.boxPollMs;
    if (interval <= 0) return () => undefined;
    const timer = setInterval(() => {
        pollOnce()
            .then((results) => {
                for (const { boxId, ruid, outcome } of results) {
                    if (outcome.action === "assigned" || outcome.action === "foreign") {
                        console.log(`[bff] Box ${boxId}, Tonie ${ruid}: ${outcome.action}`);
                    }
                }
            })
            .catch((err: Error) => console.warn(`[bff] Box polling failed: ${err.message}`));
    }, interval);
    return () => clearInterval(timer);
};
