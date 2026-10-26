/**
 * Erkennt "Tonie auf Box" durch Abfragen des Cores (ADR 0002, Entscheidung 3).
 *
 * Der Core haelt je Box-Overlay `internal.last_ruid` und
 * `internal.last_ruid_time` (src/src/handler.c:1062). Beides setzt er sowohl
 * bei RTNL-Ereignissen als auch bei Claim-/Content-Anfragen der Box - also fuer
 * jede Box, auch ohne Custom-Firmware. Ein neuer Zeitstempel ist ein Ereignis.
 */

import { config } from "../config.ts";
import { boxesRepo } from "../db/boxes-repo.ts";
import { coreClient } from "./core-client.ts";
import { handlePlacement, type PlacementOutcome } from "./auto-assign.ts";

/** Wert des Cores fuer "noch kein Tonie gesehen" (settings.c:215). */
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
            // Eine Box mit kaputtem Overlay darf die anderen nicht blockieren.
            console.warn(`[bff] Box ${box.ID}: last_ruid nicht lesbar: ${(err as Error).message}`);
            continue;
        }
        if (!RUID_PATTERN.test(ruid) || ruid === NO_RUID || !Number.isFinite(time)) continue;

        const previous = boxesRepo.getState(box.ID);
        if (previous !== null && previous.lastRuid === ruid && previous.lastRuidTime === time) continue;

        // Reason: Zustand erst nach der Regel speichern - stirbt der Prozess
        // dazwischen, wird das Ereignis beim naechsten Lauf erneut verarbeitet
        // (die Regel ist idempotent: zweimal zuordnen aendert nichts mehr).
        const outcome = handlePlacement(box.ID, ruid);
        boxesRepo.saveState({ boxId: box.ID, lastRuid: ruid, lastRuidTime: time });
        results.push({ boxId: box.ID, ruid, outcome });
    }
    return results;
};

/**
 * Ein Abfragedurchlauf. Laeufe ueberlappen nie - ein zweiter Aufruf waehrend
 * eines laufenden bekommt dessen Ergebnis.
 *
 * @throws CoreError wenn die Box-Liste nicht abrufbar ist.
 */
export const pollOnce = (): Promise<PollResult[]> => {
    running ??= pollBoxes().finally(() => {
        running = null;
    });
    return running;
};

/** Startet das periodische Abfragen. @returns Stopp-Funktion. */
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
            .catch((err: Error) => console.warn(`[bff] Box-Abfrage fehlgeschlagen: ${err.message}`));
    }, interval);
    return () => clearInterval(timer);
};
