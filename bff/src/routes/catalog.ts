/**
 * Song-Metadaten und Bilder (Katalog-Overrides, lib/catalog.ts) - nur Admins,
 * weil der Katalog fuer alle Benutzer gilt (ADR 0002, bff-policy.ts).
 * Ausnahme: der Besitzer aendert das Bild seiner eigenen Figur - dann nur fuer
 * diesen Tag (eigener Modellschluessel), nie fuer alle Figuren des Modells.
 *
 *   GET    /api/v2/catalog/overrides                 Was ist geaendert (mit Sicherung)
 *   GET    /api/v2/catalog/songs/:audioId/:hash      Eigener Eintrag + Sicherung
 *   PUT    /api/v2/catalog/songs/:audioId/:hash      { title?, series?, episodes?, tracks?, language?, category?, pic? }
 *   DELETE /api/v2/catalog/songs/:audioId/:hash      Zuruecksetzen auf den Stand vor der ersten Aenderung
 *   GET    /api/v2/catalog/tonies/:ruid
 *   PUT    /api/v2/catalog/tonies/:ruid              { series?, episodes?, pic? }
 *   DELETE /api/v2/catalog/tonies/:ruid
 *   POST   /api/v2/catalog/images                    multipart: file, for=<song-...|tonie-...> -> { url }
 *   POST   /api/v2/catalog/contrib-yaml              { article, audioId, hash, size, tracks } -> { fileName, yaml }
 */

import { Hono } from "hono";
import { z } from "zod";
import { buildContribYaml } from "../lib/contrib-yaml.ts";
import { customToniesStore } from "../lib/custom-tonies-store.ts";
import { coreClient } from "../lib/core-client.ts";
import { catalog, songFieldsSchema, tagModel, tonieFieldsSchema, type SongKey } from "../lib/catalog.ts";
import { imageStore } from "../lib/image-upload.ts";
import { normalizeRuid } from "../lib/tonie-uid.ts";
import { CorruptFileError } from "../lib/custom-tonies-store.ts";
import { parseBody } from "../lib/validate.ts";
import { badRequest, httpError } from "../lib/http-errors.ts";
import { currentUser, forbidden, isAdmin, type AppEnv } from "../auth/session.ts";
import { ownersRepo } from "../db/owners-repo.ts";

export const catalogRoutes = new Hono<AppEnv>();

const songKey = (audioId: string | undefined, hash: string | undefined): SongKey => {
    if (!/^\d{1,10}$/.test(audioId ?? "")) throw badRequest(`'${audioId}' ist keine audio_id.`);
    if (!/^[0-9a-fA-F]{40}$/.test(hash ?? "")) throw badRequest("hash muss ein SHA1 mit 40 Hex-Zeichen sein.");
    return { audioId: String(Number(audioId)), hash: (hash as string).toLowerCase() };
};

/** Eine kaputte tonies.custom.json wird nicht ueberschrieben (wie in custom-tonies.ts). */
const guard = async <T>(work: () => Promise<T>): Promise<T> => {
    try {
        return await work();
    } catch (err) {
        if (err instanceof CorruptFileError) throw httpError(500, "corrupt_state", err.message);
        throw err;
    }
};

catalogRoutes.get("/catalog/overrides", (c) => c.json({ overrides: catalog.list() }));

catalogRoutes.get("/catalog/songs/:audioId/:hash", async (c) => {
    const key = songKey(c.req.param("audioId"), c.req.param("hash"));
    return c.json(await guard(() => catalog.getSong(key)));
});

catalogRoutes.put("/catalog/songs/:audioId/:hash", async (c) => {
    const key = songKey(c.req.param("audioId"), c.req.param("hash"));
    const fields = await parseBody(c, songFieldsSchema);
    return c.json(await guard(() => catalog.saveSong(key, fields, currentUser(c).id)));
});

catalogRoutes.delete("/catalog/songs/:audioId/:hash", async (c) => {
    const key = songKey(c.req.param("audioId"), c.req.param("hash"));
    await guard(() => catalog.resetSong(key));
    return c.body(null, 204);
});

catalogRoutes.get("/catalog/tonies/:ruid", async (c) => {
    const ruid = normalizeRuid(c.req.param("ruid"));
    return c.json(await guard(() => catalog.getTonie(ruid)));
});

catalogRoutes.put("/catalog/tonies/:ruid", async (c) => {
    const ruid = normalizeRuid(c.req.param("ruid"));
    const fields = await parseBody(c, tonieFieldsSchema);
    const user = currentUser(c);
    // Besitz hat bff-policy.ts schon geprueft; Benutzer aendern nur ihr Exemplar.
    return c.json(await guard(() => catalog.saveTonie(ruid, fields, user.id, !isAdmin(user))));
});

catalogRoutes.delete("/catalog/tonies/:ruid", async (c) => {
    const ruid = normalizeRuid(c.req.param("ruid"));
    // Reason: ein Benutzer setzt nur zurueck, was er selbst fuer diesen Tag
    // angelegt hat - nicht eine modellweite Aenderung des Admins.
    if (!isAdmin(currentUser(c)) && (await catalog.getTonie(ruid)).model !== tagModel(ruid)) {
        throw forbidden("Nur das eigene Bild dieser Figur laesst sich zuruecksetzen.");
    }
    await guard(() => catalog.resetTonie(ruid));
    return c.body(null, 204);
});

catalogRoutes.post("/catalog/images", async (c) => {
    let form: FormData;
    try {
        form = await c.req.formData();
    } catch {
        throw badRequest("Erwartet wird multipart/form-data mit dem Feld 'file'.");
    }
    const file = form.get("file");
    if (!(file instanceof File)) throw badRequest("Feld 'file' fehlt oder ist keine Datei.");
    const target = String(form.get("for") ?? "").toLowerCase();
    if (!/^(song|tonie)-[a-z0-9]{1,40}$/.test(target)) {
        throw badRequest("Feld 'for' muss 'song-<hash>' oder 'tonie-<ruid>' sein.");
    }
    const user = currentUser(c);
    if (!isAdmin(user)) {
        // Benutzer laden nur Bilder fuer eigene Figuren hoch (Ziel tonie-<ruid>).
        const ruid = /^tonie-([0-9a-f]{16})$/.exec(target)?.[1];
        if (ruid === undefined || !ownersRepo.ownerIdsForTonie(ruid).includes(user.ownerId)) {
            throw forbidden("Bilder nur fuer eigene Figuren.");
        }
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    return c.json(await imageStore.saveUnique(target, file.name, bytes), 201);
});

const contribSchema = z.object({
    // Artikelnummer wie in tonies-json (z. B. 10000123 oder 01-0001).
    article: z.string().trim().regex(/^[A-Za-z0-9._-]{1,64}$/, "Artikelnummer: Buchstaben, Ziffern, . _ -"),
    audioId: z.string().regex(/^\d{1,10}$/, "audioId ist eine Zahl."),
    hash: z.string().regex(/^[0-9a-fA-F]{40}$/, "hash muss ein SHA1 mit 40 Hex-Zeichen sein."),
    size: z.number().int().positive(),
    tracks: z.number().int().min(1).max(99),
});

/**
 * YAML fuer einen Beitrag an tonies-json (Roadmap #7). Vorbelegung: offizieller
 * Artikel, sonst eigener Eintrag gleichen Modells, sonst leer.
 */
catalogRoutes.post("/catalog/contrib-yaml", async (c) => {
    const input = await parseBody(c, contribSchema);
    const official = (await coreClient.searchTonies({ model: input.article })).find(
        (item) => item.model.toLowerCase() === input.article.toLowerCase() && (item.series || item.episode)
    );
    const own = official === undefined ? await guard(() => customToniesStore.get(input.article)) : null;
    const text = (value: unknown): string => (typeof value === "string" ? value : "");
    const info = official
        ? {
              official: true,
              series: official.series,
              episode: official.episode,
              language: official.language,
              image: official.picture,
              trackDesc: official.tracks ?? [],
          }
        : {
              official: false,
              series: text(own?.["series"]),
              episode: text(own?.["episodes"]),
              language: text(own?.["language"]),
              category: text(own?.["category"]),
              image: text(own?.["pic"]).startsWith("http") ? text(own?.["pic"]) : "",
              trackDesc: Array.isArray(own?.["tracks"]) ? (own?.["tracks"] as unknown[]).map(String) : [],
              release: Number(own?.["release"]) > 0 ? Number(own?.["release"]) : null,
          };
    return c.json(buildContribYaml(input, info));
});
