/**
 * Zod-Anbindung an Hono. Bewusst per Hand statt @hono/zod-validator, damit die
 * Fehlerform (siehe http-errors.ts) unter unserer Kontrolle bleibt.
 */

import type { Context } from "hono";
import { z } from "zod";
import { badRequest, validationError } from "./http-errors.ts";

/**
 * Liest den JSON-Body und validiert ihn gegen `schema`.
 *
 * @throws badRequest wenn der Body kein JSON ist.
 * @throws validationError (422) wenn er nicht zum Schema passt.
 */
export const parseBody = async <T extends z.ZodTypeAny>(c: Context, schema: T): Promise<z.infer<T>> => {
    let raw: unknown;
    try {
        raw = await c.req.json();
    } catch {
        throw badRequest("Request-Body ist kein gueltiges JSON.");
    }

    const result = schema.safeParse(raw);
    if (!result.success) {
        throw validationError(result.error);
    }
    return result.data;
};

/**
 * Liest einen numerischen Pfadparameter.
 *
 * @throws badRequest wenn er keine positive Ganzzahl ist.
 */
export const parseIdParam = (raw: string | undefined, name = "id"): number => {
    const value = Number(raw);
    if (!Number.isInteger(value) || value <= 0) {
        throw badRequest(`'${raw}' ist keine gueltige ${name}.`);
    }
    return value;
};
