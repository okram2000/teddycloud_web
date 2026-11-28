/**
 * Handling of tonie identifiers.
 *
 * The core identifies a figure by its **RUID**: 16 hex characters, lowercase
 * (src/src/handler_api.c:2872). It is made up of the directory name (first 8
 * characters) and the file name (last 8) under data/content/default/.
 * The core also provides a human-readable `uid` in colon notation - that is
 * for display only, never a key.
 *
 * The BFF stores only the RUID.
 */

import { z } from "zod";
import { coreClient } from "./core-client.ts";
import { badRequest, notFound } from "./http-errors.ts";

const RUID_PATTERN = /^[0-9a-f]{16}$/;

/**
 * Brings an identifier into canonical form.
 *
 * Does not accept the `E0:04:03:50:...` notation - it cannot be mapped back
 * unambiguously without replicating the core's byte reversal. Whoever has the
 * display form should take the `ruid` from the same record.
 *
 * @param raw Input from path or body.
 * @returns Lowercase RUID.
 * @throws badRequest on an invalid format.
 */
export const normalizeRuid = (raw: string): string => {
    const candidate = raw.trim().toLowerCase();
    if (!RUID_PATTERN.test(candidate)) {
        throw badRequest(`'${raw}' is not a valid tonie RUID (16 hex characters expected).`);
    }
    return candidate;
};

export const ruidSchema = z
    .string()
    .transform((value) => value.trim().toLowerCase())
    .refine((value) => RUID_PATTERN.test(value), { message: "RUID must consist of 16 hex characters" });

/**
 * Checks against the core whether the figure really exists.
 *
 * Deliberately *not* cached: the tag index changes as soon as a figure is
 * placed on the box, and a false positive would be worse than an additional
 * HTTP call.
 *
 * @param ruid Canonical RUID.
 * @throws notFound if the core does not know the figure.
 * @throws CoreError if the core is not reachable (=> 502).
 */
export const assertTonieExists = async (ruid: string): Promise<void> => {
    const tags = await coreClient.getTagIndex();
    const known = tags.some((tag) => (tag.ruid ?? "").toLowerCase() === ruid);
    if (!known) {
        throw notFound(`The core knows no figure with RUID '${ruid}'.`);
    }
};
