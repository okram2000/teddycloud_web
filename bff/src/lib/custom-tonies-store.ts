/**
 * Store for data/config/tonies.custom.json.
 *
 * Single writer = the core (core develop abc91d5, ADR 0001 amendment of
 * 2026-11-30): the BFF never writes the file itself. Every change goes
 *
 *   lock on the path -> read the file -> compute the change
 *   -> POST /api/toniesCustomJsonUpsert and/or /api/toniesCustomJsonDelete
 *
 * The core validates the whole resulting file, writes it atomically
 * (.tmp + rename) with a timestamped backup and reloads its catalog itself,
 * so success of the core call is success of the change - no rollback and no
 * extra /api/toniesJsonReload on our side.
 *
 * Reading stays a direct read of the file (the mount can be read-only):
 * GET /api/toniesCustomJson answers `[]` for a broken file, which would hide
 * the problem and switch off the "image in use" guard.
 *
 * The per-path lock still serializes the BFF's own read-modify-write. The
 * core has no lock of its own, so a parallel edit in the core's own UI can
 * still be lost (last writer wins) - acceptable for an admin tool.
 */

import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { config } from "../config.ts";
import { withLock } from "./locks.ts";
import { coreClient, CoreRejectedError } from "./core-client.ts";
import {
    customToniesFileSchema,
    orderFields,
    samePairCount,
    type CustomTonie,
    type CustomToniePatch,
} from "./custom-tonies-schema.ts";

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

const modelOf = (entry: CustomTonieEntry): string => String(entry["model"] ?? "");
/** The core matches model keys case-insensitively (osStrcasecmp) - so do we. */
const keyOf = (entry: CustomTonieEntry): string => modelOf(entry).toLowerCase();
const sameModel = (entry: CustomTonieEntry, model: string): boolean => keyOf(entry) === model.toLowerCase();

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
 * Hands the difference between two states to the core: changed or new
 * entries in one upsert, removed models in one delete.
 *
 * Reason: the core API works per entry, not per file. Unchanged entries are
 * not sent, so hand-maintained entries are only touched by the core's own
 * normalization when it rewrites the file.
 * Upsert and delete are two calls; every caller in the BFF produces only one
 * of the two kinds, so in practice a change is still all or nothing.
 *
 * @throws CoreRejectedError if the core refuses the content (-> 422).
 * @throws CoreError if the core is unreachable or fails (-> 502).
 */
const applyChange = async (before: CustomTonieEntry[], after: CustomTonieEntry[]): Promise<void> => {
    const previous = new Map(before.map((entry) => [keyOf(entry), entry]));
    const remaining = new Set(after.map(keyOf));
    const changed = after.filter((entry) => {
        const old = previous.get(keyOf(entry));
        return old === undefined || (old !== entry && JSON.stringify(old) !== JSON.stringify(entry));
    });
    const removed = before.filter((entry) => !remaining.has(keyOf(entry))).map(modelOf);

    for (const entry of changed) {
        // Reason: a patch may change audio_id or hash alone; the core refuses
        // different lengths, so say it here with the model key.
        if (!samePairCount(entry as { audio_id?: unknown[]; hash?: unknown[] })) {
            throw new CoreRejectedError(`'${modelOf(entry)}': audio_id and hash must have the same number of entries.`);
        }
    }

    if (changed.length > 0) await coreClient.upsertCustomTonies(changed.map(orderFields));
    if (removed.length > 0) await coreClient.deleteCustomTonies(removed);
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
            // Reason: the core upserts case-insensitively - "abc" would replace "ABC".
            if (entries.some((existing) => sameModel(existing, entry.model))) {
                throw new DuplicateModelError(entry.model);
            }
            const created = orderFields({ ...entry });
            await applyChange(entries, [...entries, created]);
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
            await applyChange(entries, next);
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
            await applyChange(entries, next);
        });
    },

    /**
     * Creates many entries in **one** core upsert (one write, one reload in
     * the core). All or nothing: the core validates the whole file first.
     *
     * @param upsert true = existing models are replaced (unknown fields are
     *        kept as with update), false = an existing model aborts.
     * @throws DuplicateModelError if false and a model is already taken.
     */
    async createMany(batch: CustomTonie[], upsert = false): Promise<{ created: number; updated: number }> {
        return withLock(filePath(), async () => {
            const before = await readFileEntries();
            const next = [...before];
            let created = 0;
            let updated = 0;
            for (const entry of batch) {
                const index = next.findIndex((existing) => sameModel(existing, entry.model));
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
            if (batch.length > 0) await applyChange(before, next);
            return { created, updated };
        });
    },

    /**
     * Arbitrary change under the file lock - for catalog overrides that find
     * an entry not only by `model` but also by audio_id/hash. The result is
     * sent to the core as a difference (applyChange).
     *
     * @param change Receives the current content and returns the new one (or
     *        null = write nothing) together with a result.
     */
    async mutate<T>(
        change: (entries: CustomTonieEntry[]) => { next: CustomTonieEntry[] | null; result: T }
    ): Promise<T> {
        return withLock(filePath(), async () => {
            const before = await readFileEntries();
            const { next, result } = change([...before]);
            if (next !== null) await applyChange(before, next);
            return result;
        });
    },

    /** Path of the managed file - for tests and diagnostics. */
    path: filePath,
};
