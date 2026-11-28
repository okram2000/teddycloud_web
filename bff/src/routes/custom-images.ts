/**
 * Image upload for custom models: /api/v2/custom-images
 *
 * The returned `url` value (/custom_img/<file>) can be used directly as
 * `pic` in a custom Tonie.
 */

import { Hono } from "hono";
import { imageStore } from "../lib/image-upload.ts";
import { customToniesStore } from "../lib/custom-tonies-store.ts";
import { catalogRepo } from "../db/catalog-repo.ts";
import { badRequest, conflict, notFound } from "../lib/http-errors.ts";

export const customImagesRoutes = new Hono();

/**
 * Who still needs an image: models whose `pic` points to it, and backups
 * for "reset" (catalog_overrides) - without the image a reset would lead nowhere.
 */
const usage = async (): Promise<Map<string, string[]>> => {
    const used = new Map<string, string[]>();
    const add = (pic: unknown, by: string) => {
        if (typeof pic !== "string" || !pic.startsWith("/custom_img/")) return;
        const name = pic.slice("/custom_img/".length);
        used.set(name, [...(used.get(name) ?? []), by]);
    };
    for (const entry of await customToniesStore.list()) add(entry["pic"], String(entry["model"] ?? ""));
    for (const row of catalogRepo.list()) add(row.originalEntry?.["pic"], `backup ${row.model}`);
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
        throw badRequest("Expected multipart/form-data with the field 'file'.");
    }

    const file = form.get("file");
    if (!(file instanceof File)) {
        throw badRequest("Field 'file' is missing or is not a file.");
    }

    // Reason: the client may pass a preferred name (e.g. the model key),
    // otherwise we use the name of the uploaded file.
    const wanted = form.get("name");
    const name = typeof wanted === "string" && wanted.trim() !== "" ? wanted : file.name;

    const bytes = new Uint8Array(await file.arrayBuffer());
    return c.json(await imageStore.save(name, bytes), 201);
});

customImagesRoutes.delete("/custom-images/:name", async (c) => {
    const users = (await usage()).get(c.req.param("name") ?? "") ?? [];
    if (users.length > 0) throw conflict(`Image is still in use: ${users.join(", ")}.`);
    const removed = await imageStore.remove(c.req.param("name") ?? "");
    if (!removed) throw notFound(`No image '${c.req.param("name")}'.`);
    return c.body(null, 204);
});
