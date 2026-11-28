/**
 * Zod integration for Hono. Deliberately hand-written instead of
 * @hono/zod-validator so the error shape (see http-errors.ts) stays under our control.
 */

import type { Context } from "hono";
import { z } from "zod";
import { badRequest, validationError } from "./http-errors.ts";

/**
 * Reads the JSON body and validates it against `schema`.
 *
 * @throws badRequest if the body is not JSON.
 * @throws validationError (422) if it does not match the schema.
 */
export const parseBody = async <T extends z.ZodTypeAny>(c: Context, schema: T): Promise<z.infer<T>> => {
    let raw: unknown;
    try {
        raw = await c.req.json();
    } catch {
        throw badRequest("Request body is not valid JSON.");
    }

    const result = schema.safeParse(raw);
    if (!result.success) {
        throw validationError(result.error);
    }
    return result.data;
};

/**
 * Reads a numeric path parameter.
 *
 * @throws badRequest if it is not a positive integer.
 */
export const parseIdParam = (raw: string | undefined, name = "id"): number => {
    const value = Number(raw);
    if (!Number.isInteger(value) || value <= 0) {
        throw badRequest(`'${raw}' is not a valid ${name}.`);
    }
    return value;
};
