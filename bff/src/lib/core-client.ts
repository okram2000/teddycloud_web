/**
 * Client for the C core's REST API.
 *
 * The BFF delegates everything it does not own itself to these endpoints
 * (ADR 0001, guardrails 1, 2, 6) - since core develop abc91d5 this includes
 * all writes to tonies.custom.json and www/custom_img (the core is their
 * single writer). The routes come from the static table in src/server.c.
 */

import { config } from "../config.ts";

/** Error while talking to the C core. Results in HTTP 502 in the handler. */
export class CoreError extends Error {
    readonly status: number | null;

    constructor(message: string, status: number | null = null) {
        super(message);
        this.name = "CoreError";
        this.status = status;
    }
}

const request = async (path: string, init?: RequestInit): Promise<Response> => {
    const url = `${config.coreUrl}${path}`;
    let response: Response;
    try {
        response = await fetch(url, {
            ...init,
            signal: AbortSignal.timeout(config.coreTimeoutMs),
        });
    } catch (err) {
        throw new CoreError(`Core not reachable (${url}): ${(err as Error).message}`);
    }
    if (!response.ok) {
        throw new CoreError(`Core responded ${response.status} to ${path}`, response.status);
    }
    return response;
};

/** Catalog entry as returned by /api/toniesJsonSearch. */
export interface CoreTonieInfo {
    model: string;
    series: string;
    episode: string;
    picture: string;
    language: string;
    tracks: string[];
}

/** A box from /api/getBoxes (src/src/handler_api.c:346). */
export interface CoreBox {
    ID: string;
    commonName: string;
    boxName: string;
    boxModel: string;
}

/** A tag directory from /api/getTagIndex. */
export interface CoreTag {
    ruid: string;
    uid: string;
    type?: string;
    valid?: boolean;
    [key: string]: unknown;
}

/** An entry from /api/fileIndexV2. */
export interface CoreFileEntry {
    name: string;
    isDir: boolean;
    size?: number;
}

/**
 * The core refused a write because of its content (HTTP 400 with a message,
 * e.g. "Invalid entry at index 3: 'series' is required"). Results in 422,
 * not 502: the core works, the data is the problem.
 */
export class CoreRejectedError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "CoreRejectedError";
    }
}

/**
 * Largest JSON body the core accepts for toniesCustomJson* (parseJsonRequestBody
 * in handler_api.c: 1 MiB). Checked before sending so a big batch fails clearly.
 */
export const CORE_JSON_BODY_MAX = 1024 * 1024;

const writeCustomJson = async (path: string, body: string): Promise<void> => {
    if (Buffer.byteLength(body, "utf8") > CORE_JSON_BODY_MAX) {
        throw new CoreRejectedError(`The change is larger than the core accepts (${CORE_JSON_BODY_MAX} bytes) - send fewer entries per batch.`);
    }
    let response: Response;
    try {
        response = await fetch(`${config.coreUrl}${path}`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body,
            signal: AbortSignal.timeout(config.coreTimeoutMs),
        });
    } catch (err) {
        throw new CoreError(`Core not reachable (${path}): ${(err as Error).message}`);
    }
    const text = (await response.text()).trim();
    if (response.status === 400) throw new CoreRejectedError(`The core refused the change: ${text}`);
    if (!response.ok || text !== "OK") {
        throw new CoreError(`Core responded ${response.status} to ${path}: ${text}`, response.status);
    }
};

/** POST /api/fileDelete?special=<root>, path in the body; the core answers "OK". */
const deleteFile = async (special: "library" | "custom_img", path: string): Promise<void> => {
    const response = await fetch(`${config.coreUrl}/api/fileDelete?special=${special}`, {
        method: "POST",
        headers: { "Content-Type": "text/plain" },
        body: path,
        signal: AbortSignal.timeout(config.coreTimeoutMs),
    }).catch((err: Error) => {
        throw new CoreError(`Core not reachable: ${err.message}`);
    });
    const text = (await response.text()).trim();
    if (!response.ok || text !== "OK") throw new CoreError(`Delete failed: ${text}`, response.status);
};

export const coreClient = {
    /**
     * Checks whether the core responds at all.
     *
     * @returns true if /api/stats was reachable.
     */
    async ping(): Promise<boolean> {
        try {
            await request("/api/stats");
            return true;
        } catch {
            return false;
        }
    },

    /**
     * Loads the tag index (the figures the core sees under data/content).
     *
     * @returns List of tags; empty if there is no content.
     */
    async getTagIndex(): Promise<CoreTag[]> {
        const response = await request("/api/getTagIndex");
        const body = (await response.json()) as { tags?: CoreTag[] };
        return body.tags ?? [];
    },

    /**
     * Reads tonies.custom.json through the core (GET /api/toniesCustomJson).
     *
     * Deliberately NOT what the store reads: the core answers `[]` for a
     * missing *and* for a broken file, and an empty list would switch off the
     * "image still in use" guard. The store reads the (read-only mounted) file
     * and reports a broken one instead.
     */
    async getToniesCustomJson(): Promise<unknown[]> {
        const response = await request("/api/toniesCustomJson");
        const body = (await response.json()) as unknown;
        return Array.isArray(body) ? body : [];
    },

    /**
     * Searches the merged catalog (custom first, then official).
     *
     * Equivalent to tonies_byModelSeriesEpisode (src/src/toniesJson.c:645).
     */
    async searchTonies(params: { model?: string; series?: string; episode?: string }): Promise<CoreTonieInfo[]> {
        const query = new URLSearchParams();
        if (params.model) query.set("searchModel", params.model);
        if (params.series) query.set("searchSeries", params.series);
        if (params.episode) query.set("searchEpisode", params.episode);
        const response = await request(`/api/toniesJsonSearch?${query.toString()}`);
        return (await response.json()) as CoreTonieInfo[];
    },

    /**
     * Creates or replaces entries in tonies.custom.json (POST
     * /api/toniesCustomJsonUpsert, core develop abc91d5). Matched by `model`,
     * case-insensitively; an entry is replaced as a whole, so the caller sends
     * the complete merged entry (including unknown fields it wants to keep).
     *
     * The core validates the whole resulting file, writes it atomically with a
     * timestamped backup and reloads its catalog itself - no
     * /api/toniesJsonReload needed afterwards.
     *
     * @throws CoreRejectedError if the core refuses the content (HTTP 400).
     * @throws CoreError if the core is unreachable or fails otherwise.
     */
    async upsertCustomTonies(entries: Record<string, unknown>[]): Promise<void> {
        await writeCustomJson("/api/toniesCustomJsonUpsert", JSON.stringify(entries));
    },

    /**
     * Removes entries from tonies.custom.json by model key (POST
     * /api/toniesCustomJsonDelete, body { models: [...] }, case-insensitive).
     * Unknown keys are ignored by the core; the caller checks existence.
     */
    async deleteCustomTonies(models: string[]): Promise<void> {
        await writeCustomJson("/api/toniesCustomJsonDelete", JSON.stringify({ models }));
    },

    /**
     * Images in www/custom_img as the core sees them
     * (GET /api/fileIndexV2?special=custom_img, fast path without TAF parsing).
     */
    async listCustomImages(): Promise<CoreFileEntry[]> {
        const body = await this.getRawJson<{ files?: CoreFileEntry[] }>("/api/fileIndexV2?special=custom_img&path=/");
        return (body.files ?? []).filter((entry) => !entry.isDir && entry.name !== "." && entry.name !== "..");
    },

    /**
     * Stores an image in www/custom_img through the core's file API
     * (POST /api/fileUpload?special=custom_img, multipart; the core takes the
     * target name from the part's filename and overwrites an existing file).
     * The caller has already checked name, type, size and dimensions - the
     * core checks none of that.
     */
    async uploadCustomImage(name: string, bytes: Uint8Array): Promise<void> {
        const form = new FormData();
        form.set("file", new File([bytes], name));
        const response = await this.forward("/api/fileUpload?special=custom_img&path=/", { method: "POST", body: form });
        const text = (await response.text()).trim();
        if (!response.ok || text !== "OK") throw new CoreError(`Image upload failed: ${text}`, response.status);
    },

    /** Deletes an image from www/custom_img (POST /api/fileDelete?special=custom_img, name in the body). */
    async deleteCustomImage(name: string): Promise<void> {
        await deleteFile("custom_img", name);
    },

    /**
     * Fetches a core JSON endpoint unchanged (for the filtered pass-throughs
     * in routes/core-gate.ts).
     */
    async getRawJson<T>(pathWithQuery: string): Promise<T> {
        const response = await request(pathWithQuery);
        return (await response.json()) as T;
    },

    /**
     * A tag's tonie_model from its sidecar file (/content/json/get/<ruid>).
     * Unlike tonieInfo.model in the tag index, it is filled even when the key
     * matches nothing in the catalog.
     */
    async getTonieModel(ruid: string): Promise<string> {
        const body = await this.getRawJson<{ tonie_model?: string }>(`/content/json/get/${encodeURIComponent(ruid)}`);
        return typeof body.tonie_model === "string" ? body.tonie_model : "";
    },

    /** Sets a tag's tonie_model (POST /content/json/set/<ruid>, form body like the frontend). */
    async setTonieModel(ruid: string, model: string): Promise<void> {
        await request(`/content/json/set/${encodeURIComponent(ruid)}`, {
            method: "POST",
            headers: { "Content-Type": "text/plain" },
            body: `tonie_model=${encodeURIComponent(model)}`,
        });
    },

    /** Box list from /api/getBoxes (overlay IDs and names). */
    async getBoxes(): Promise<CoreBox[]> {
        const body = await this.getRawJson<{ boxes?: CoreBox[] }>("/api/getBoxes");
        return body.boxes ?? [];
    },

    /**
     * Reads a value from a box's overlay.
     *
     * @param overlay Overlay ID from /api/getBoxes.
     */
    async getBoxSetting(key: string, overlay: string): Promise<string> {
        const response = await request(
            `/api/settings/get/${encodeURIComponent(key)}?overlay=${encodeURIComponent(overlay)}`
        );
        return (await response.text()).trim();
    },

    /**
     * Writes a value into a box's overlay and makes the core save the
     * configuration (like the core's settings page).
     *
     * @param overlay Overlay ID from /api/getBoxes - never empty, otherwise it would hit all boxes.
     */
    async setBoxSetting(key: string, value: string, overlay: string): Promise<void> {
        if (overlay === "") throw new CoreError("Box setting without box ID rejected.");
        await request(`/api/settings/set/${encodeURIComponent(key)}?overlay=${encodeURIComponent(overlay)}`, {
            method: "POST",
            headers: { "Content-Type": "text/plain" },
            body: value,
        });
    },

    /** Writes a global core setting (no overlay) and makes the core save the configuration. */
    async setGlobalSetting(key: string, value: string): Promise<void> {
        await request(`/api/settings/set/${encodeURIComponent(key)}`, {
            method: "POST",
            headers: { "Content-Type": "text/plain" },
            body: value,
        });
        await request("/api/triggerWriteConfig");
    },

    /** Makes the core write its configuration to disk. */
    async writeConfig(): Promise<void> {
        await request("/api/triggerWriteConfig");
    },

    /**
     * Tag index of a box view (overlay), including `source` per tag.
     *
     * @param overlay Overlay ID, or "" for the default view.
     */
    async getTagIndexFor(overlay: string): Promise<CoreTag[]> {
        const query = overlay === "" ? "" : `?overlay=${encodeURIComponent(overlay)}`;
        const body = await this.getRawJson<{ tags?: CoreTag[] }>(`/api/getTagIndex${query}`);
        return body.tags ?? [];
    },

    /**
     * Sets a tag's source ("" = no custom source, the box plays the original
     * content again). Form body like TonieCard in the frontend.
     */
    async setTonieSource(ruid: string, source: string, overlay: string): Promise<void> {
        const query = overlay === "" ? "" : `?overlay=${encodeURIComponent(overlay)}`;
        await request(`/content/json/set/${encodeURIComponent(ruid)}${query}`, {
            method: "POST",
            headers: { "Content-Type": "text/plain" },
            body: `source=${encodeURIComponent(source)}`,
        });
    },

    /**
     * Entries of a library directory.
     *
     * @returns Empty list if the directory does not exist.
     */
    async listLibraryDir(dir: string): Promise<CoreFileEntry[]> {
        try {
            const body = await this.getRawJson<{ files?: CoreFileEntry[] }>(
                `/api/fileIndexV2?path=${encodeURIComponent(dir)}&special=library`
            );
            return (body.files ?? []).filter((entry) => entry.name !== "..");
        } catch (err) {
            if (err instanceof CoreError && err.status !== null) return [];
            throw err;
        }
    },

    /**
     * Deletes a library file (POST /api/fileDelete, path in the body).
     *
     * @throws CoreError if the core does not report "OK".
     */
    async deleteLibraryFile(path: string): Promise<void> {
        await deleteFile("library", path);
    },

    /**
     * Forwards a request unchanged to the core (uploads, ADR 0003).
     * Without the short default timeout - an upload may take a while. Only
     * throws if the core is not reachable; error statuses come back as a Response.
     */
    async forward(pathWithQuery: string, init: RequestInit): Promise<Response> {
        try {
            return await fetch(`${config.coreUrl}${pathWithQuery}`, {
                ...init,
                signal: AbortSignal.timeout(config.uploadTimeoutMs),
            });
        } catch (err) {
            throw new CoreError(`Core not reachable: ${(err as Error).message}`);
        }
    },

    /** Reads a single configuration value (read-only, never writes via the file). */
    async getSetting(key: string): Promise<string> {
        const response = await request(`/api/settings/get/${encodeURIComponent(key)}`);
        return (await response.text()).trim();
    },
};

export type CoreClient = typeof coreClient;
