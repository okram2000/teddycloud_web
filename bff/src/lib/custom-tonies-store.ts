/**
 * Ownership store for data/config/tonies.custom.json.
 *
 * This file is owned by the BFF alone (ADR 0001, guardrail 1): the C core reads
 * it into a RAM cache at startup (src/src/toniesJson.c:34-62) and never writes
 * it - at most it creates it as `[]`.
 *
 * Every write follows the same pattern (guardrails 3-5):
 *   lock on the path -> read -> modify -> backup -> write atomically
 *   -> GET /api/toniesJsonReload -> on failure roll back and return 502.
 *
 * The reload is part of success: without it the change would be on disk, but
 * the core would only see it after the next restart - and the frontend would
 * have reported success.
 */

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { config } from "../config.ts";
import { withLock } from "./locks.ts";
import { atomicWriteJson, backupFile, restoreBackup, discardBackup } from "./atomic-write.ts";
import { coreClient, CoreError } from "./core-client.ts";
import { customToniesFileSchema, orderFields, type CustomTonie, type CustomToniePatch } from "./custom-tonies-schema.ts";

export type CustomTonieEntry = Record<string, unknown>;

/** A model key is already taken. */
export class DuplicateModelError extends Error {
    constructor(model: string) {
        super(`A custom tonie with model '${model}' already exists.`);
        this.name = "DuplicateModelError";
    }
}

/** The requested model key is not in the file. */
export class UnknownModelError extends Error {
    constructor(model: string) {
        super(`No custom tonie with model '${model}'.`);
        this.name = "UnknownModelError";
    }
}

/** The file on disk is not a JSON array - no guessing here. */
export class CorruptFileError extends Error {
    constructor(path: string, reason: string) {
        super(`${path} is unusable: ${reason}. The BFF will not blindly overwrite it.`);
        this.name = "CorruptFileError";
    }
}

const filePath = (): string => join(config.paths.configDir, "tonies.custom.json");
const backupDir = (): string => join(config.paths.dataDir, "backups");

const modelOf = (entry: CustomTonieEntry): string => String(entry["model"] ?? "");

/**
 * Reads the file from disk.
 *
 * A missing file is not an error (the core only creates it when needed) -
 * a broken one is.
 *
 * @throws CorruptFileError if the content is not a JSON array.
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
        throw new CorruptFileError(path, `not valid JSON (${(err as Error).message})`);
    }

    const result = customToniesFileSchema.safeParse(parsed);
    if (!result.success) {
        throw new CorruptFileError(path, "not an array of objects");
    }
    return result.data;
};

/**
 * Writes the list atomically and makes the core re-read it.
 *
 * @param entries Complete new content.
 * @throws CoreError if the reload fails - the file has then already been
 *         rolled back.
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
        // Guardrail 4: no reload => no success. Revert to the old state so that
        // disk and core cache match again. A second reload is not needed: the
        // core still holds the old state anyway.
        await restoreBackup(backup);
        await discardBackup(backup);
        throw new CoreError(
            `Change reverted: the core did not confirm the reload (${(err as Error).message}).`
        );
    }

    await discardBackup(backup);
};

export const customToniesStore = {
    /** All entries as they are in the file. */
    async list(): Promise<CustomTonieEntry[]> {
        return readFileEntries();
    },

    /** One entry or null. */
    async get(model: string): Promise<CustomTonieEntry | null> {
        const entries = await readFileEntries();
        return entries.find((entry) => modelOf(entry) === model) ?? null;
    },

    /**
     * Creates an entry.
     *
     * @throws DuplicateModelError if the model key is already taken.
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
     * Changes individual fields of an entry.
     *
     * @throws UnknownModelError if the entry does not exist.
     */
    async update(model: string, patch: CustomToniePatch): Promise<CustomTonieEntry> {
        return withLock(filePath(), async () => {
            const entries = await readFileEntries();
            const index = entries.findIndex((entry) => modelOf(entry) === model);
            if (index === -1) throw new UnknownModelError(model);

            // Reason: unknown fields of a hand-maintained entry are preserved -
            // the BFF manages the file but does not own the format.
            const updated = orderFields({ ...entries[index], ...patch, model });
            const next = [...entries];
            next[index] = updated;
            await writeAndReload(next);
            return updated;
        });
    },

    /**
     * Deletes an entry.
     *
     * @throws UnknownModelError if the entry does not exist.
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
     * Creates many entries in **one** write with **one** reload.
     * All or nothing.
     *
     * @param upsert true = existing models are replaced (unknown fields are
     *        kept as with update), false = an existing model aborts.
     * @throws DuplicateModelError if false and a model is already taken.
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
     * Arbitrary change under the file lock - for catalog overrides that find
     * an entry not only by `model` but also by audio_id/hash.
     *
     * @param change Receives the current content and returns the new one (or
     *        null = write nothing) together with a result.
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

    /** Path of the managed file - for tests and diagnostics. */
    path: filePath,
};
