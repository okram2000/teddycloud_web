/**
 * Client for the C core's REST API.
 *
 * The BFF delegates everything it does not own itself to these endpoints
 * (ADR 0001, guardrails 1, 2, 6). The routes come from the static table in
 * src/src/server.c:104-181.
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
     * Reads tonies.custom.json as the core sees it (not from disk).
     *
     * Used after a reload to verify that the core really picked up the
     * change.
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
     * Makes the core re-read tonies*.custom.json from disk.
     *
     * CAUTION: not /api/toniesJsonUpdate - that fetches the community catalog
     * from the internet and overwrites tonies.json.
     *
     * @throws CoreError if the reload was not confirmed.
     */
    async reloadToniesJson(): Promise<void> {
        const response = await request("/api/toniesJsonReload");
        const text = (await response.text()).trim();
        if (text !== "OK") {
            throw new CoreError(`Reload trigger returned '${text}' instead of 'OK'`);
        }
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
        const response = await fetch(`${config.coreUrl}/api/fileDelete?special=library`, {
            method: "POST",
            headers: { "Content-Type": "text/plain" },
            body: path,
            signal: AbortSignal.timeout(config.coreTimeoutMs),
        }).catch((err: Error) => {
            throw new CoreError(`Core not reachable: ${err.message}`);
        });
        const text = (await response.text()).trim();
        if (!response.ok || text !== "OK") throw new CoreError(`Delete failed: ${text}`, response.status);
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
