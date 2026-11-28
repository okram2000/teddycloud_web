/**
 * CRUD for custom Tonie models: /api/v2/custom-tonies
 *
 *   POST /api/v2/custom-tonies:batch  { entries: [...], upsert? } - n entries, one reload (#9)
 *
 * Replaces the copy-paste workflow in the previous frontend
 * (teddycloud_web/src/components/tonies/ToniesCustomJsonEditor.tsx:197).
 */

import { Hono } from "hono";
import { z } from "zod";
import {
    customToniesStore,
    DuplicateModelError,
    UnknownModelError,
    CorruptFileError,
} from "../lib/custom-tonies-store.ts";
import { customTonieSchema, customToniePatchSchema, modelSchema } from "../lib/custom-tonies-schema.ts";
import { coreClient } from "../lib/core-client.ts";
import { parseBody } from "../lib/validate.ts";
import { badRequest, conflict, notFound, httpError } from "../lib/http-errors.ts";

export const customToniesRoutes = new Hono();

const requireModelParam = (raw: string | undefined): string => {
    const result = modelSchema.safeParse(raw ?? "");
    if (!result.success) throw badRequest(`'${raw}' is not a valid model key.`);
    return result.data;
};

/**
 * Translates store errors into HTTP.
 *
 * CoreError is caught centrally by onError (lib/http-errors.ts) - here only what
 * could not be mapped without knowledge of the store.
 */
const rethrow = (err: unknown): never => {
    if (err instanceof DuplicateModelError) throw conflict(err.message);
    if (err instanceof UnknownModelError) throw notFound(err.message);
    if (err instanceof CorruptFileError) throw httpError(500, "corrupt_state", err.message);
    throw err;
};

customToniesRoutes.get("/custom-tonies", async (c) => {
    try {
        return c.json({ entries: await customToniesStore.list() });
    } catch (err) {
        return rethrow(err);
    }
});

customToniesRoutes.get("/custom-tonies/:model", async (c) => {
    const model = requireModelParam(c.req.param("model"));
    try {
        const entry = await customToniesStore.get(model);
        if (entry === null) throw notFound(`No custom Tonie with model '${model}'.`);
        return c.json(entry);
    } catch (err) {
        return rethrow(err);
    }
});

customToniesRoutes.post("/custom-tonies", async (c) => {
    const input = await parseBody(c, customTonieSchema);
    try {
        return c.json(await customToniesStore.create(input), 201);
    } catch (err) {
        return rethrow(err);
    }
});

/** Upper limit per call - a bulk import arrives in batches. */
const BATCH_MAX = 500;

const batchSchema = z
    .object({
        entries: z.array(customTonieSchema).min(1).max(BATCH_MAX),
        upsert: z.boolean().default(false),
    })
    .superRefine((input, ctx) => {
        const seen = new Set<string>();
        input.entries.forEach((entry, index) => {
            if (seen.has(entry.model)) {
                ctx.addIssue({ code: "custom", path: ["entries", index, "model"], message: `model '${entry.model}' duplicated in batch` });
            }
            seen.add(entry.model);
        });
    });

/**
 * Batch endpoint: a reload costs ~0.19 s because the core re-parses
 * the entire official catalog - n single POSTs would be n reloads.
 * Literal path with ":" (not a parameter), permissions see bff-policy.ts.
 */
customToniesRoutes.post("/custom-tonies:batch", async (c) => {
    const input = await parseBody(c, batchSchema);
    try {
        return c.json(await customToniesStore.createMany(input.entries, input.upsert), 201);
    } catch (err) {
        return rethrow(err);
    }
});

customToniesRoutes.patch("/custom-tonies/:model", async (c) => {
    const model = requireModelParam(c.req.param("model"));
    const patch = await parseBody(c, customToniePatchSchema);
    try {
        return c.json(await customToniesStore.update(model, patch));
    } catch (err) {
        return rethrow(err);
    }
});

customToniesRoutes.delete("/custom-tonies/:model", async (c) => {
    const model = requireModelParam(c.req.param("model"));
    try {
        await customToniesStore.remove(model);
        return c.body(null, 204);
    } catch (err) {
        return rethrow(err);
    }
});

/**
 * Cross-check: does the core really see the entry after the reload?
 *
 * Queries /api/toniesJsonSearch, i.e. the core's merged RAM cache - not the
 * file. This proves from the outside that the ownership chain
 * (write -> reload -> visible) is closed.
 */
customToniesRoutes.get("/custom-tonies/:model/core-view", async (c) => {
    const model = requireModelParam(c.req.param("model"));
    try {
        const matches = await coreClient.searchTonies({ model });
        return c.json({ model, visibleInCore: matches.length > 0, matches });
    } catch (err) {
        return rethrow(err);
    }
});
