/**
 * Bild-Upload fuer eigene Modelle: /api/v2/custom-images
 *
 * Der zurueckgegebene `url`-Wert (/custom_img/<datei>) laesst sich direkt als
 * `pic` in einem Custom-Tonie eintragen.
 */

import { Hono } from "hono";
import { imageStore } from "../lib/image-upload.ts";
import { customToniesStore } from "../lib/custom-tonies-store.ts";
import { catalogRepo } from "../db/catalog-repo.ts";
import { badRequest, conflict, notFound } from "../lib/http-errors.ts";

export const customImagesRoutes = new Hono();

/**
 * Wer ein Bild noch braucht: Modelle, deren `pic` darauf zeigt, und Sicherungen
 * fuer "Zuruecksetzen" (catalog_overrides) - ohne Bild liefe ein Reset ins Leere.
 */
const usage = async (): Promise<Map<string, string[]>> => {
    const used = new Map<string, string[]>();
    const add = (pic: unknown, by: string) => {
        if (typeof pic !== "string" || !pic.startsWith("/custom_img/")) return;
        const name = pic.slice("/custom_img/".length);
        used.set(name, [...(used.get(name) ?? []), by]);
    };
    for (const entry of await customToniesStore.list()) add(entry["pic"], String(entry["model"] ?? ""));
    for (const row of catalogRepo.list()) add(row.originalEntry?.["pic"], `Sicherung ${row.model}`);
    return used;
};

customImagesRoutes.get("/custom-images", async (c) => {
    const used = await usage();
    const images = (await imageStore.list()).map((image) => ({ ...image, usedBy: used.get(image.name) ?? [] }));
    return c.json({ images });
});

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
    const users = (await usage()).get(c.req.param("name") ?? "") ?? [];
    if (users.length > 0) throw conflict(`Bild wird noch verwendet: ${users.join(", ")}.`);
    const removed = await imageStore.remove(c.req.param("name") ?? "");
    if (!removed) throw notFound(`Kein Bild '${c.req.param("name")}'.`);
    return c.body(null, 204);
});
