/**
 * Einheitliche Fehlerantworten des BFF.
 *
 * Format bewusst schlicht: { error: <slug>, message: <text>, details?: <any> }.
 * Das Frontend wertet `error` aus, `message` ist fuer Menschen.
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

/** Wandelt einen Zod-Fehler in eine 422-Antwort mit Feldpfaden. */
export const validationError = (err: ZodError): HTTPException =>
    httpError(
        422,
        "validation_failed",
        "Die Eingabe ist ungueltig.",
        err.issues.map((issue) => ({ path: issue.path.join("."), message: issue.message }))
    );

/** Fallback-Handler fuer alles, was nicht schon eine HTTPException ist. */
export const onError = (err: Error, c: Context): Response => {
    if (err instanceof HTTPException) {
        return err.getResponse();
    }
    // Reason: ein nicht erreichbarer oder meckernder Core ist kein Fehler des
    // BFF. Zentral gemappt, damit jede Route dieselbe Antwort gibt - auch die,
    // die den Core nur beilaeufig zur Validierung fragen.
    if (err.name === "CoreError") {
        return badGateway(err.message).getResponse();
    }
    console.error("[bff] unbehandelter Fehler:", err);
    return c.json({ error: "internal_error", message: "Unerwarteter Fehler im BFF." }, 500);
};
