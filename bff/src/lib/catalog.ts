/**
 * Song metadata and images as catalog overrides.
 *
 * A TAF carries no title. What the UI shows for a song (TAF in the library)
 * or a figure comes from the catalog - and the core looks in
 * tonies.custom.json first (src/src/toniesJson.c:469-510). That is why the
 * BFF never modifies an audio file or the official catalog, but creates or
 * updates its own entry instead:
 *
 *   Song  : matched by audio_id + sha1 hash    (library, album cover)
 *   Tonie : matched by the tag's tonie_model   (figure image in the tonie list)
 *
 * Before the first change, the previous entry is saved in catalog_overrides;
 * "reset" restores it exactly.
 */

import { z } from "zod";
import { catalogRepo, type CatalogOverride } from "../db/catalog-repo.ts";
import { customToniesStore, type CustomTonieEntry } from "./custom-tonies-store.ts";
import { orderFields } from "./custom-tonies-schema.ts";
import { coreClient } from "./core-client.ts";
import { notFound } from "./http-errors.ts";

const text = (max: number) => z.string().trim().max(max);

/** Song: artist -> series, album -> title, track title -> episodes (catalog field names). */
export const songFieldsSchema = z
    .object({
        title: text(512),
        series: text(256),
        episodes: text(256),
        tracks: z.array(text(256)).max(255),
        language: text(16),
        category: text(64),
        pic: text(1024),
    })
    .partial();

/** Tonie: image and display name of the figure. */
export const tonieFieldsSchema = z
    .object({
        series: text(256),
        episodes: text(256),
        pic: text(1024),
    })
    .partial();

export type SongFields = z.infer<typeof songFieldsSchema>;
export type TonieFields = z.infer<typeof tonieFieldsSchema>;

export interface SongKey {
    audioId: string;
    /** sha1 of the payload, 40 hex chars, lowercase. */
    hash: string;
}

const asStrings = (value: unknown): string[] => (Array.isArray(value) ? value.map((v) => String(v)) : []);
const modelOf = (entry: CustomTonieEntry): string => String(entry["model"] ?? "");

const matchesSong = (entry: CustomTonieEntry, key: SongKey): boolean =>
    asStrings(entry["audio_id"]).includes(key.audioId) &&
    asStrings(entry["hash"]).some((hash) => hash.toLowerCase() === key.hash);

const songSubject = (key: SongKey): string => `${key.audioId}:${key.hash}`;
const songModel = (key: SongKey): string => `bff-song-${key.hash.slice(0, 16)}`;
/**
 * The core refuses entries without `series` (validateToniesCustomJson). A
 * song edited only by title, or a figure without an official match, gets the
 * first non-empty of title, episodes, model instead of an empty series.
 */
const withSeries = (entry: CustomTonieEntry): CustomTonieEntry => {
    const series = entry["series"];
    if (typeof series === "string" && series.trim() !== "") return entry;
    const fallback = [entry["title"], entry["episodes"], entry["model"]].find(
        (value): value is string => typeof value === "string" && value.trim() !== ""
    );
    return { ...entry, series: fallback ?? "-" };
};

/** Model key for tags that do not have one yet. */
export const tagModel = (ruid: string): string => `bff-tonie-${ruid}`;

/**
 * Writes an entry (create or update) and saves the previous state the first
 * time. If the write fails, a freshly created backup is removed again -
 * nothing has changed after all.
 *
 * @param find Index of the affected entry, or -1.
 * @param base Starting point if there is no entry yet.
 */
const upsert = async (
    kind: "song" | "tonie",
    subject: string,
    find: (entries: CustomTonieEntry[]) => number,
    base: () => CustomTonieEntry,
    fields: Record<string, unknown>,
    userId: number | null,
    originalTonieModel: string | null = null
): Promise<CustomTonieEntry> => {
    const fresh = catalogRepo.get(kind, subject) === null;
    try {
        return await customToniesStore.mutate((entries) => {
            const index = find(entries);
            const existing = index >= 0 ? (entries[index] as CustomTonieEntry) : null;
            const updated = orderFields(withSeries({ ...(existing ?? base()), ...fields }));
            catalogRepo.record({
                kind,
                subject,
                model: modelOf(updated),
                originalEntry: existing,
                originalTonieModel,
                userId,
            });
            const next = [...entries];
            if (index >= 0) next[index] = updated;
            else next.push(updated);
            return { next, result: updated };
        });
    } catch (err) {
        if (fresh) catalogRepo.remove(kind, subject);
        throw err;
    }
};

/** Restores the saved state and forgets the backup. */
const restore = async (row: CatalogOverride, find: (entries: CustomTonieEntry[]) => number): Promise<void> => {
    await customToniesStore.mutate((entries) => {
        const index = find(entries);
        const next = [...entries];
        if (row.originalEntry === null) {
            if (index >= 0) next.splice(index, 1);
        } else if (index >= 0) {
            next[index] = row.originalEntry;
        } else {
            next.push(row.originalEntry);
        }
        return { next, result: undefined };
    });
    catalogRepo.remove(row.kind, row.subject);
};

export const catalog = {
    async getSong(key: SongKey): Promise<{ entry: CustomTonieEntry | null; override: CatalogOverride | null }> {
        const entries = await customToniesStore.list();
        return {
            entry: entries.find((entry) => matchesSong(entry, key)) ?? null,
            override: catalogRepo.get("song", songSubject(key)),
        };
    },

    async saveSong(key: SongKey, fields: SongFields, userId: number | null): Promise<CustomTonieEntry> {
        return upsert(
            "song",
            songSubject(key),
            (entries) => entries.findIndex((entry) => matchesSong(entry, key)),
            () => ({ no: "0", model: songModel(key), audio_id: [key.audioId], hash: [key.hash] }),
            fields,
            userId
        );
    },

    async resetSong(key: SongKey): Promise<void> {
        const row = catalogRepo.get("song", songSubject(key));
        if (row === null) throw notFound("There is nothing to reset for this song.");
        await restore(row, (entries) => entries.findIndex((entry) => matchesSong(entry, key)));
    },

    async getTonie(ruid: string): Promise<{ model: string; entry: CustomTonieEntry | null; override: CatalogOverride | null }> {
        const model = await coreClient.getTonieModel(ruid);
        if (model === "") return { model, entry: null, override: null };
        return {
            model,
            entry: await customToniesStore.get(model),
            override: catalogRepo.get("tonie", model),
        };
    },

    /**
     * Changes the image or name of a figure. Applies to all tags with the same
     * model - it is the figure's image, not that of a single copy.
     *
     * @param perTag true = only this tag: it gets its own model key (a copy of
     *   the previous entry). This way an owner changes their copy without also
     *   changing the same figures of other users.
     */
    async saveTonie(ruid: string, fields: TonieFields, userId: number | null, perTag = false): Promise<CustomTonieEntry> {
        const current = await coreClient.getTonieModel(ruid);
        let model = current;
        let originalTonieModel: string | null = null;
        if (model === "" || (perTag && model !== tagModel(ruid))) {
            model = tagModel(ruid);
            originalTonieModel = current;
        }

        // Reason: if there is no own entry yet, the previous one (own entry of
        // the old model, or the official one) is copied as a starting point -
        // otherwise the figure would lose its name along with the new image.
        let official: CustomTonieEntry = { model };
        if ((await customToniesStore.get(model)) === null && current !== "") {
            const own = await customToniesStore.get(current);
            const match =
                own === null
                    ? (await coreClient.searchTonies({ model: current })).find(
                          (item) => item.model.toLowerCase() === current.toLowerCase()
                      )
                    : undefined;
            if (own !== null) {
                // Display fields only - audio_id/hash belong to the old model.
                const { audio_id: _a, hash: _h, ...rest } = own;
                official = { ...rest, no: "0", model };
            } else if (match !== undefined) {
                official = {
                    no: "0",
                    model,
                    title: [match.series, match.episode].filter(Boolean).join(" - "),
                    series: match.series ?? "",
                    episodes: match.episode ?? "",
                    tracks: match.tracks ?? [],
                    language: match.language ?? "",
                    pic: match.picture ?? "",
                };
            }
        }

        const saved = await upsert(
            "tonie",
            model,
            (entries) => entries.findIndex((entry) => modelOf(entry) === model),
            () => official,
            fields,
            userId,
            originalTonieModel
        );
        if (originalTonieModel !== null) await coreClient.setTonieModel(ruid, model);
        return saved;
    },

    async resetTonie(ruid: string): Promise<void> {
        const model = await coreClient.getTonieModel(ruid);
        const row = model === "" ? null : catalogRepo.get("tonie", model);
        if (row === null) throw notFound("There is nothing to reset for this tonie.");
        await restore(row, (entries) => entries.findIndex((entry) => modelOf(entry) === model));
        // If the tag had no model before, it gets its old state back.
        if (row.originalTonieModel !== null) await coreClient.setTonieModel(ruid, row.originalTonieModel);
    },

    list(): CatalogOverride[] {
        return catalogRepo.list();
    },
};
