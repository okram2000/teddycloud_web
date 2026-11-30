/**
 * Schema for entries in tonies.custom.json.
 *
 * The authority is NOT any documentation but the C core's parser in
 * src/src/toniesJson.c:317-390. It implies these hard rules:
 *
 * - Field names: no, model, audio_id, hash, title, series, episodes, tracks,
 *   release, language, category, pic  (the image field is `pic`, not `image`)
 * - `no` and `release` are **strings** that the core reads with atoi()
 * - `audio_id` is an array of strings (also atoi)
 * - `hash` is an array of **exactly 40** hex characters. If an entry is
 *   shorter, the core aborts the hash loop (toniesJson.c:340) and the rest of
 *   that entry's hashes is lost - hence the strict validation here.
 * - The core counts audio_id and hash in a uint8_t: at most 255 entries.
 *
 * Since the core became the single writer (toniesCustomJsonUpsert, core
 * develop abc91d5), its write validation (validateToniesCustomJson in
 * src/handler_api.c) adds these rules, which this schema mirrors so the
 * client gets a field-level 422 instead of a core message:
 *
 * - `series` is required and must not be empty
 * - `audio_id` and `hash` must have the same length (they are pairs)
 * - model keys are unique case-insensitively, audio_id+hash pairs file-wide
 *   (both checked by the core against the whole file; see the store)
 */

import { z } from "zod";

const numericString = z
    .string()
    .regex(/^\d+$/, "must be a number as a string")
    .max(20);

const sha1Hex = z.string().regex(/^[0-9a-fA-F]{40}$/, "must be a SHA1 with exactly 40 hex characters");

/** Model key - also the identity of a BFF-managed entry. */
export const modelSchema = z
    .string()
    .trim()
    .min(1, "model must not be empty")
    .max(64)
    .regex(/^[A-Za-z0-9._-]+$/, "model may only contain letters, digits, dot, hyphen and underscore");

const customTonieObject = z.object({
    model: modelSchema,
    no: numericString.default("0"),
    audio_id: z.array(numericString).max(255).default([]),
    hash: z.array(sha1Hex).max(255).default([]),
    title: z.string().max(512).default(""),
    // Reason: the core refuses to write an entry without series (validateToniesCustomJson).
    series: z.string().trim().min(1, "series is required (the core refuses entries without it)").max(256),
    episodes: z.string().max(256).default(""),
    tracks: z.array(z.string().max(256)).max(255).default([]),
    release: numericString.default("0"),
    language: z.string().max(16).default(""),
    category: z.string().max(64).default(""),
    /** Absolute URL or path under /custom_img/. */
    pic: z.string().max(1024).default(""),
});

/** audio_id[i] and hash[i] belong together; the core rejects different lengths. */
export const samePairCount = (entry: { audio_id?: unknown[]; hash?: unknown[] }): boolean =>
    (entry.audio_id?.length ?? 0) === (entry.hash?.length ?? 0);

export const customTonieSchema = customTonieObject.refine(samePairCount, {
    message: "audio_id and hash must have the same number of entries",
    path: ["hash"],
});

export type CustomTonie = z.infer<typeof customTonieSchema>;

/**
 * When updating, all fields except the model key are optional. The pair rule
 * is checked on the merged entry in the store, because a patch may change
 * only one of the two arrays.
 */
export const customToniePatchSchema = customTonieObject.partial().omit({ model: true });

export type CustomToniePatch = z.infer<typeof customToniePatchSchema>;

/**
 * Validates a complete file as it is stored on disk.
 *
 * Deliberately tolerant: foreign entries (maintained by hand, created before
 * the BFF) may have fields we do not know - we read them without losing them.
 * Only the basic structure has to be right.
 */
export const customToniesFileSchema = z.array(z.record(z.string(), z.unknown()));

/** Field order as in tonies.json, so diffs stay readable. */
export const FIELD_ORDER = [
    "no",
    "model",
    "audio_id",
    "hash",
    "title",
    "series",
    "episodes",
    "tracks",
    "release",
    "language",
    "category",
    "pic",
] as const;

/**
 * Puts an entry into the field order of the official catalog.
 *
 * @param entry Any object from the file or from the client.
 * @returns New object; unknown fields are appended at the end.
 */
export const orderFields = (entry: Record<string, unknown>): Record<string, unknown> => {
    const ordered: Record<string, unknown> = {};
    for (const key of FIELD_ORDER) {
        if (key in entry) ordered[key] = entry[key];
    }
    for (const [key, value] of Object.entries(entry)) {
        if (!(key in ordered)) ordered[key] = value;
    }
    return ordered;
};
