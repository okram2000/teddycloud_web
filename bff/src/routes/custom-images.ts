/**
 * Bild-Upload fuer eigene Modelle: /api/v2/custom-images
 *
 * Der zurueckgegebene `url`-Wert (/custom_img/<datei>) laesst sich direkt als
 * `pic` in einem Custom-Tonie eintragen.
 */

import { Hono } from "hono";
import { imageStore } from "../lib/image-upload.ts";
import { badRequest, notFound } from "../lib/http-errors.ts";

export const customImagesRoutes = new Hono();

customImagesRoutes.get("/custom-images", async (c) => c.json({ images: await imageStore.list() }));

customImagesRoutes.post("/custom-images", async (c) => {
    let form: FormData;
    try {
        form = await c.req.formData();
    } catch {
        throw badRequest("Erwartet wird multipart/form-data mit dem Feld 'file'.");
    }

    const file = form.get("file");
    if (!(file instanceof File)) {
        throw badRequest("Feld 'file' fehlt oder ist keine Datei.");
    }

    // Reason: der Client darf einen Wunschnamen mitgeben (z. B. den Modellschluessel),
    // sonst nehmen wir den Namen der hochgeladenen Datei.
    const wanted = form.get("name");
    const name = typeof wanted === "string" && wanted.trim() !== "" ? wanted : file.name;

    const bytes = new Uint8Array(await file.arrayBuffer());
    return c.json(await imageStore.save(name, bytes), 201);
});

customImagesRoutes.delete("/custom-images/:name", async (c) => {
    const removed = await imageStore.remove(c.req.param("name") ?? "");
    if (!removed) throw notFound(`Kein Bild '${c.req.param("name")}'.`);
    return c.body(null, 204);
});
