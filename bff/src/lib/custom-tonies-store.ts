/**
 * Ownership-Store fuer data/config/tonies.custom.json.
 *
 * Diese Datei gehoert dem BFF allein (ADR 0001, Leitplanke 1): der C-Core liest
 * sie beim Start in einen RAM-Cache (src/src/toniesJson.c:34-62) und schreibt sie
 * nie - er legt sie hoechstens als `[]` an.
 *
 * Jeder Write laeuft nach demselben Muster (Leitplanken 3-5):
 *   Lock auf den Pfad -> lesen -> aendern -> Backup -> atomar schreiben
 *   -> GET /api/toniesJsonReload -> bei Fehlschlag Rollback und 502.
 *
 * Der Reload ist Teil des Erfolgs: ohne ihn stuende die Aenderung zwar auf der
 * Platte, der Core wuerde sie aber erst beim naechsten Neustart sehen - und das
 * Frontend haette gemeldet, es habe geklappt.
 */

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { config } from "../config.ts";
import { withLock } from "./locks.ts";
import { atomicWriteJson, backupFile, restoreBackup, discardBackup } from "./atomic-write.ts";
import { coreClient, CoreError } from "./core-client.ts";
import { customToniesFileSchema, orderFields, type CustomTonie, type CustomToniePatch } from "./custom-tonies-schema.ts";

export type CustomTonieEntry = Record<string, unknown>;

/** Ein Modellschluessel ist doppelt vergeben. */
export class DuplicateModelError extends Error {
    constructor(model: string) {
        super(`Es gibt bereits einen eigenen Tonie mit model '${model}'.`);
        this.name = "DuplicateModelError";
    }
}

/** Der angefragte Modellschluessel steht nicht in der Datei. */
export class UnknownModelError extends Error {
    constructor(model: string) {
        super(`Kein eigener Tonie mit model '${model}'.`);
        this.name = "UnknownModelError";
    }
}

/** Die Datei auf der Platte ist kein JSON-Array - hier wird nicht geraten. */
export class CorruptFileError extends Error {
    constructor(path: string, reason: string) {
        super(`${path} ist unbrauchbar: ${reason}. Der BFF schreibt nicht blind darueber.`);
        this.name = "CorruptFileError";
    }
}

const filePath = (): string => join(config.paths.configDir, "tonies.custom.json");
const backupDir = (): string => join(config.paths.dataDir, "backups");

const modelOf = (entry: CustomTonieEntry): string => String(entry["model"] ?? "");

/**
 * Liest die Datei von der Platte.
 *
 * Eine fehlende Datei ist kein Fehler (der Core legt sie erst bei Bedarf an) -
 * eine kaputte schon.
 *
 * @throws CorruptFileError wenn der Inhalt kein JSON-Array ist.
 */
export const readFileEntries = async (): Promise<CustomTonieEntry[]> => {
    const path = filePath();
    let raw: string;
    try {
        raw = await readFile(path, "utf8");
    } catch (err) {
        if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
        throw err;
    }

    if (raw.trim() === "") return [];

    let parsed: unknown;
    try {
        parsed = JSON.parse(raw);
    } catch (err) {
        throw new CorruptFileError(path, `kein gueltiges JSON (${(err as Error).message})`);
    }

    const result = customToniesFileSchema.safeParse(parsed);
    if (!result.success) {
        throw new CorruptFileError(path, "kein Array von Objekten");
    }
    return result.data;
};

/**
 * Schreibt die Liste atomar und laesst den Core neu einlesen.
 *
 * @param entries Vollstaendiger neuer Inhalt.
 * @throws CoreError wenn der Reload scheitert - die Datei ist dann bereits
 *         zurueckgerollt.
 */
const writeAndReload = async (entries: CustomTonieEntry[]): Promise<void> => {
    const path = filePath();
    const backup = await backupFile(path, backupDir());

    try {
        await atomicWriteJson(path, entries.map(orderFields));
    } catch (err) {
        await discardBackup(backup);
        throw err;
    }

    try {
        await coreClient.reloadToniesJson();
    } catch (err) {
        // Leitplanke 4: kein Reload => kein Erfolg. Zurueck auf den alten Stand,
        // damit Platte und Core-Cache wieder uebereinstimmen. Ein zweiter Reload
        // ist nicht noetig: der Core haelt ohnehin noch den alten Zustand.
        await restoreBackup(backup);
        await discardBackup(backup);
        throw new CoreError(
            `Aenderung zurueckgenommen: der Core hat den Reload nicht bestaetigt (${(err as Error).message}).`
        );
    }

    await discardBackup(backup);
};

export const customToniesStore = {
    /** Alle Eintraege, so wie sie in der Datei stehen. */
    async list(): Promise<CustomTonieEntry[]> {
        return readFileEntries();
    },

    /** Ein Eintrag oder null. */
    async get(model: string): Promise<CustomTonieEntry | null> {
        const entries = await readFileEntries();
        return entries.find((entry) => modelOf(entry) === model) ?? null;
    },

    /**
     * Legt einen Eintrag an.
     *
     * @throws DuplicateModelError wenn der Modellschluessel schon vergeben ist.
     */
    async create(entry: CustomTonie): Promise<CustomTonieEntry> {
        return withLock(filePath(), async () => {
            const entries = await readFileEntries();
            if (entries.some((existing) => modelOf(existing) === entry.model)) {
                throw new DuplicateModelError(entry.model);
            }
            const created = orderFields({ ...entry });
            await writeAndReload([...entries, created]);
            return created;
        });
    },

    /**
     * Aendert einzelne Felder eines Eintrags.
     *
     * @throws UnknownModelError wenn es den Eintrag nicht gibt.
     */
    async update(model: string, patch: CustomToniePatch): Promise<CustomTonieEntry> {
        return withLock(filePath(), async () => {
            const entries = await readFileEntries();
            const index = entries.findIndex((entry) => modelOf(entry) === model);
            if (index === -1) throw new UnknownModelError(model);

            // Reason: unbekannte Felder eines von Hand gepflegten Eintrags bleiben
            // erhalten - der BFF ist Verwalter, nicht Eigentuemer des Formats.
            const updated = orderFields({ ...entries[index], ...patch, model });
            const next = [...entries];
            next[index] = updated;
            await writeAndReload(next);
            return updated;
        });
    },

    /**
     * Loescht einen Eintrag.
     *
     * @throws UnknownModelError wenn es den Eintrag nicht gibt.
     */
    async remove(model: string): Promise<void> {
        return withLock(filePath(), async () => {
            const entries = await readFileEntries();
            const next = entries.filter((entry) => modelOf(entry) !== model);
            if (next.length === entries.length) throw new UnknownModelError(model);
            await writeAndReload(next);
        });
    },

    /**
     * Legt viele Eintraege in **einem** Schreibvorgang mit **einem** Reload an
     * (Roadmap #9). Alles oder nichts.
     *
     * @param upsert true = vorhandene Modelle werden ersetzt (unbekannte Felder
     *        bleiben wie bei update), false = ein vorhandenes Modell bricht ab.
     * @throws DuplicateModelError bei false und schon vergebenem Modell.
     */
    async createMany(batch: CustomTonie[], upsert = false): Promise<{ created: number; updated: number }> {
        return withLock(filePath(), async () => {
            const next = await readFileEntries();
            let created = 0;
            let updated = 0;
            for (const entry of batch) {
                const index = next.findIndex((existing) => modelOf(existing) === entry.model);
                if (index === -1) {
                    next.push(orderFields({ ...entry }));
                    created += 1;
                } else if (upsert) {
                    next[index] = orderFields({ ...next[index], ...entry });
                    updated += 1;
                } else {
                    throw new DuplicateModelError(entry.model);
                }
            }
            if (batch.length > 0) await writeAndReload(next);
            return { created, updated };
        });
    },

    /**
     * Freie Aenderung unter dem Datei-Lock - fuer Katalog-Overrides, die einen
     * Eintrag nicht nur ueber `model`, sondern auch ueber audio_id/hash finden.
     *
     * @param change Bekommt den aktuellen Inhalt und liefert den neuen (oder
     *        null = nichts schreiben) samt Ergebnis.
     */
    async mutate<T>(
        change: (entries: CustomTonieEntry[]) => { next: CustomTonieEntry[] | null; result: T }
    ): Promise<T> {
        return withLock(filePath(), async () => {
            const { next, result } = change(await readFileEntries());
            if (next !== null) await writeAndReload(next);
            return result;
        });
    },

    /** Pfad der verwalteten Datei - fuer Tests und Diagnose. */
    path: filePath,
};
