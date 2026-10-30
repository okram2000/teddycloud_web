/**
 * Song-Metadaten und Bilder (Katalog-Overrides, lib/catalog.ts) - nur Admins,
 * weil der Katalog fuer alle Benutzer gilt (ADR 0002, bff-policy.ts).
 *
 *   GET    /api/v2/catalog/overrides                 Was ist geaendert (mit Sicherung)
 *   GET    /api/v2/catalog/songs/:audioId/:hash      Eigener Eintrag + Sicherung
 *   PUT    /api/v2/catalog/songs/:audioId/:hash      { title?, series?, episodes?, tracks?, language?, category?, pic? }
 *   DELETE /api/v2/catalog/songs/:audioId/:hash      Zuruecksetzen auf den Stand vor der ersten Aenderung
 *   GET    /api/v2/catalog/tonies/:ruid
 *   PUT    /api/v2/catalog/tonies/:ruid              { series?, episodes?, pic? }
 *   DELETE /api/v2/catalog/tonies/:ruid
 *   POST   /api/v2/catalog/images                    multipart: file, for=<song-...|tonie-...> -> { url }
 */

import { Hono } from "hono";
import { catalog, songFieldsSchema, tonieFieldsSchema, type SongKey } from "../lib/catalog.ts";
import { imageStore } from "../lib/image-upload.ts";
import { normalizeRuid } from "../lib/tonie-uid.ts";
import { CorruptFileError } from "../lib/custom-tonies-store.ts";
import { parseBody } from "../lib/validate.ts";
import { badRequest, httpError } from "../lib/http-errors.ts";
import { currentUser, type AppEnv } from "../auth/session.ts";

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
    return c.json(await guard(() => catalog.saveTonie(ruid, fields, currentUser(c).id)));
});

catalogRoutes.delete("/catalog/tonies/:ruid", async (c) => {
    const ruid = normalizeRuid(c.req.param("ruid"));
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
    const bytes = new Uint8Array(await file.arrayBuffer());
    return c.json(await imageStore.saveUnique(target, file.name, bytes), 201);
});
