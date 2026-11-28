/**
 * Song-Metadaten und Bilder als Katalog-Overrides (Roadmap #6a, PROJEKT.md 3.3).
 *
 * Ein TAF traegt keinen Titel. Was die Oberflaeche zu einem Song (TAF in der
 * Library) oder einer Figur anzeigt, kommt aus dem Katalog - und der Core sucht
 * zuerst in tonies.custom.json (src/src/toniesJson.c:469-510). Deshalb aendert
 * der BFF nie eine Audiodatei und nie den offiziellen Katalog, sondern legt
 * einen eigenen Eintrag an bzw. passt ihn an:
 *
 *   Song  : Treffer ueber audio_id + sha1-Hash  (Bibliothek, Album-Cover)
 *   Tonie : Treffer ueber tonie_model des Tags  (Figuren-Bild in der Tonie-Liste)
 *
 * Vor der ersten Aenderung wird der vorherige Eintrag in catalog_overrides
 * gesichert; "Zuruecksetzen" stellt ihn exakt wieder her.
 */

import { z } from "zod";
import { catalogRepo, type CatalogOverride } from "../db/catalog-repo.ts";
import { customToniesStore, type CustomTonieEntry } from "./custom-tonies-store.ts";
import { orderFields } from "./custom-tonies-schema.ts";
import { coreClient } from "./core-client.ts";
import { notFound } from "./http-errors.ts";

const text = (max: number) => z.string().trim().max(max);

/** Song: Interpret -> series, Album -> title, Titel -> episodes (Feldnamen des Katalogs). */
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

/** Tonie: Bild und Anzeigename der Figur. */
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
    /** sha1 der Nutzlast, 40 Hex, klein. */
    hash: string;
}

const asStrings = (value: unknown): string[] => (Array.isArray(value) ? value.map((v) => String(v)) : []);
const modelOf = (entry: CustomTonieEntry): string => String(entry["model"] ?? "");

const matchesSong = (entry: CustomTonieEntry, key: SongKey): boolean =>
    asStrings(entry["audio_id"]).includes(key.audioId) &&
    asStrings(entry["hash"]).some((hash) => hash.toLowerCase() === key.hash);

const songSubject = (key: SongKey): string => `${key.audioId}:${key.hash}`;
const songModel = (key: SongKey): string => `bff-song-${key.hash.slice(0, 16)}`;
/** Modellschluessel fuer Tags, die noch keinen haben. */
export const tagModel = (ruid: string): string => `bff-tonie-${ruid}`;

/**
 * Schreibt einen Eintrag (anlegen oder aendern) und sichert beim ersten Mal den
 * vorherigen Stand. Scheitert das Schreiben, wird eine frisch angelegte
 * Sicherung wieder entfernt - es hat sich ja nichts geaendert.
 *
 * @param find Index des betroffenen Eintrags oder -1.
 * @param base Grundlage, wenn es noch keinen Eintrag gibt.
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
            const updated = orderFields({ ...(existing ?? base()), ...fields });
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

/** Stellt den gesicherten Stand wieder her und vergisst die Sicherung. */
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
        if (row === null) throw notFound("Fuer diesen Song gibt es nichts zurueckzusetzen.");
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
     * Aendert Bild bzw. Namen einer Figur. Gilt fuer alle Tags mit demselben
     * Modell - es ist das Bild der Figur, nicht des einzelnen Exemplars.
     *
     * @param perTag true = nur dieser Tag: er bekommt einen eigenen Modellschluessel
     *   (Kopie des bisherigen Eintrags). So aendert ein Besitzer sein Exemplar,
     *   ohne die gleichen Figuren anderer Benutzer mitzuaendern.
     */
    async saveTonie(ruid: string, fields: TonieFields, userId: number | null, perTag = false): Promise<CustomTonieEntry> {
        const current = await coreClient.getTonieModel(ruid);
        let model = current;
        let originalTonieModel: string | null = null;
        if (model === "" || (perTag && model !== tagModel(ruid))) {
            model = tagModel(ruid);
            originalTonieModel = current;
        }

        // Reason: gibt es noch keinen eigenen Eintrag, wird der bisherige (eigener
        // Eintrag des alten Modells oder der offizielle) als Grundlage kopiert -
        // sonst verloere die Figur mit dem neuen Bild ihren Namen.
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
                // Nur Anzeige-Felder - audio_id/hash gehoeren zum alten Modell.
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
        if (row === null) throw notFound("Fuer diesen Tonie gibt es nichts zurueckzusetzen.");
        await restore(row, (entries) => entries.findIndex((entry) => modelOf(entry) === model));
        // Hatte der Tag vorher kein Modell, bekommt er seinen alten Stand zurueck.
        if (row.originalTonieModel !== null) await coreClient.setTonieModel(ruid, row.originalTonieModel);
    },

    list(): CatalogOverride[] {
        return catalogRepo.list();
    },
};
