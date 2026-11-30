/**
 * Uniform error responses of the BFF.
 *
 * Deliberately simple format: { error: <slug>, message: <text>, details?: <any> }.
 * The frontend evaluates `error`; `message` is for humans.
 */

import type { Context } from "hono";
import { HTTPException } from "hono/http-exception";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { ZodError } from "zod";

export const httpError = (
    status: ContentfulStatusCode,
    slug: string,
    message: string,
    details?: unknown
): HTTPException =>
    new HTTPException(status, {
        res: Response.json({ error: slug, message, ...(details === undefined ? {} : { details }) }, { status }),
    });

export const notFound = (message: string): HTTPException => httpError(404, "not_found", message);

export const badRequest = (message: string, details?: unknown): HTTPException =>
    httpError(400, "bad_request", message, details);

export const conflict = (message: string): HTTPException => httpError(409, "conflict", message);

export const badGateway = (message: string): HTTPException => httpError(502, "core_unavailable", message);

/** Converts a Zod error into a 422 response with field paths. */
export const validationError = (err: ZodError): HTTPException =>
    httpError(
        422,
        "validation_failed",
        "The input is invalid.",
        err.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message }))
    );

/** Fallback handler for everything that is not already an HTTPException. */
export const onError = (err: Error, c: Context): Response => {
    if (err instanceof HTTPException) {
        return err.getResponse();
    }
    // Reason: an unreachable or complaining core is not a BFF error. Mapped
    // centrally so every route gives the same response - including those that
    // only query the core incidentally for validation.
    if (err.name === "CoreError") {
        return badGateway(err.message).getResponse();
    }
    // Reason: the core (single writer of tonies.custom.json) refused the
    // content - the core works, the data is the problem. Not a 502.
    if (err.name === "CoreRejectedError") {
        return httpError(422, "rejected_by_core", err.message).getResponse();
    }
    console.error("[bff] unhandled error:", err);
    return c.json({ error: "internal_error", message: "Unexpected error in the BFF." }, 500);
};
