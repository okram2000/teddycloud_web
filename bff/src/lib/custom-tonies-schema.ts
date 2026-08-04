/**
 * Schema fuer Eintraege in tonies.custom.json.
 *
 * Massgeblich ist NICHT irgendeine Doku, sondern der Parser des C-Cores in
 * src/src/toniesJson.c:317-390. Daraus ergeben sich die harten Regeln:
 *
 * - Feldnamen: no, model, audio_id, hash, title, series, episodes, tracks,
 *   release, language, category, pic  (das Bildfeld heisst `pic`, nicht `image`)
 * - `no` und `release` sind **Strings**, die der Core mit atoi() liest
 * - `audio_id` ist ein Array von Strings (ebenfalls atoi)
 * - `hash` ist ein Array von **exakt 40** Hex-Zeichen. Ist ein Eintrag kuerzer,
 *   bricht der Core die Hash-Schleife ab (toniesJson.c:340) und der Rest der
 *   Hashes dieses Eintrags geht verloren - deshalb hier hart validiert.
 * - audio_id und hash zaehlt der Core in uint8_t: maximal 255 Eintraege.
 */

import { z } from "zod";

const numericString = z
    .string()
    .regex(/^\d+$/, "muss eine Zahl als String sein")
    .max(20);

const sha1Hex = z.string().regex(/^[0-9a-fA-F]{40}$/, "muss ein SHA1 mit exakt 40 Hex-Zeichen sein");

/** Modellschluessel - zugleich die Identitaet eines BFF-verwalteten Eintrags. */
export const modelSchema = z
    .string()
    .trim()
    .min(1, "model darf nicht leer sein")
    .max(64)
    .regex(/^[A-Za-z0-9._-]+$/, "model darf nur Buchstaben, Ziffern, Punkt, Bindestrich und Unterstrich enthalten");

export const customTonieSchema = z.object({
    model: modelSchema,
    no: numericString.default("0"),
    audio_id: z.array(numericString).max(255).default([]),
    hash: z.array(sha1Hex).max(255).default([]),
    title: z.string().max(512).default(""),
    series: z.string().max(256).default(""),
    episodes: z.string().max(256).default(""),
    tracks: z.array(z.string().max(256)).max(255).default([]),
    release: numericString.default("0"),
    language: z.string().max(16).default(""),
    category: z.string().max(64).default(""),
    /** Absolute URL oder Pfad unter /custom_img/. */
    pic: z.string().max(1024).default(""),
});

export type CustomTonie = z.infer<typeof customTonieSchema>;

/** Beim Aendern sind alle Felder ausser dem Modellschluessel optional. */
export const customToniePatchSchema = customTonieSchema.partial().omit({ model: true });

export type CustomToniePatch = z.infer<typeof customToniePatchSchema>;

/**
 * Prueft eine komplette Datei, so wie sie auf der Platte liegt.
 *
 * Bewusst tolerant: fremde Eintraege (von Hand gepflegt, vor dem BFF entstanden)
 * duerfen Felder haben, die wir nicht kennen - wir lesen sie, ohne sie zu
 * verlieren. Nur die Grundstruktur muss stimmen.
 */
export const customToniesFileSchema = z.array(z.record(z.string(), z.unknown()));

/** Reihenfolge der Felder wie in tonies.json, damit Diffs lesbar bleiben. */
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
 * Bringt einen Eintrag in die Feldreihenfolge des offiziellen Katalogs.
 *
 * @param entry Beliebiges Objekt aus der Datei oder vom Client.
 * @returns Neues Objekt; unbekannte Felder haengen hinten dran.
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
