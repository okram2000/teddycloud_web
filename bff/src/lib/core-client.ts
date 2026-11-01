/**
 * Client fuer die REST-API des C-Cores.
 *
 * Der BFF delegiert alles, was er nicht selbst besitzt, an diese Endpunkte
 * (ADR 0001, Leitplanken 1, 2, 6). Die Routen stammen aus der statischen
 * Tabelle src/src/server.c:104-181.
 */

import { config } from "../config.ts";

/** Fehler beim Sprechen mit dem C-Core. Fuehrt im Handler zu HTTP 502. */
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
        throw new CoreError(`Core nicht erreichbar (${url}): ${(err as Error).message}`);
    }
    if (!response.ok) {
        throw new CoreError(`Core antwortete ${response.status} auf ${path}`, response.status);
    }
    return response;
};

/** Katalogeintrag, wie ihn /api/toniesJsonSearch zurueckgibt. */
export interface CoreTonieInfo {
    model: string;
    series: string;
    episode: string;
    picture: string;
    language: string;
    tracks: string[];
}

/** Eine Box aus /api/getBoxes (src/src/handler_api.c:346). */
export interface CoreBox {
    ID: string;
    commonName: string;
    boxName: string;
    boxModel: string;
}

/** Ein Tag-Verzeichnis aus /api/getTagIndex. */
export interface CoreTag {
    ruid: string;
    uid: string;
    type?: string;
    valid?: boolean;
    [key: string]: unknown;
}

/** Ein Eintrag aus /api/fileIndexV2. */
export interface CoreFileEntry {
    name: string;
    isDir: boolean;
    size?: number;
}

export const coreClient = {
    /**
     * Prueft, ob der Core ueberhaupt antwortet.
     *
     * @returns true, wenn /api/stats erreichbar war.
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
     * Laedt den Tag-Index (die Figuren, die der Core unter data/content sieht).
     *
     * @returns Liste der Tags; leer, wenn keine Inhalte vorhanden sind.
     */
    async getTagIndex(): Promise<CoreTag[]> {
        const response = await request("/api/getTagIndex");
        const body = (await response.json()) as { tags?: CoreTag[] };
        return body.tags ?? [];
    },

    /**
     * Liest tonies.custom.json in der Sicht des Cores (nicht von der Platte).
     *
     * Damit laesst sich nach einem Reload verifizieren, dass der Core die
     * Aenderung wirklich uebernommen hat.
     */
    async getToniesCustomJson(): Promise<unknown[]> {
        const response = await request("/api/toniesCustomJson");
        const body = (await response.json()) as unknown;
        return Array.isArray(body) ? body : [];
    },

    /**
     * Sucht im gemergten Katalog (custom zuerst, dann offiziell).
     *
     * Entspricht tonies_byModelSeriesEpisode (src/src/toniesJson.c:645).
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
     * Laesst den Core tonies*.custom.json von der Platte neu einlesen.
     *
     * ACHTUNG: nicht /api/toniesJsonUpdate - das holt den Community-Katalog aus
     * dem Internet und ueberschreibt tonies.json (PROJEKT.md 3.3).
     *
     * @throws CoreError wenn der Reload nicht bestaetigt wurde.
     */
    async reloadToniesJson(): Promise<void> {
        const response = await request("/api/toniesJsonReload");
        const text = (await response.text()).trim();
        if (text !== "OK") {
            throw new CoreError(`Reload-Trigger lieferte '${text}' statt 'OK'`);
        }
    },

    /**
     * Holt einen JSON-Endpunkt des Cores unveraendert (fuer die gefilterten
     * Durchreichungen in routes/core-gate.ts).
     */
    async getRawJson<T>(pathWithQuery: string): Promise<T> {
        const response = await request(pathWithQuery);
        return (await response.json()) as T;
    },

    /**
     * tonie_model eines Tags aus seiner Sidecar-Datei (/content/json/get/<ruid>).
     * Anders als tonieInfo.model im Tag-Index auch dann gefuellt, wenn der
     * Schluessel im Katalog nichts findet.
     */
    async getTonieModel(ruid: string): Promise<string> {
        const body = await this.getRawJson<{ tonie_model?: string }>(`/content/json/get/${encodeURIComponent(ruid)}`);
        return typeof body.tonie_model === "string" ? body.tonie_model : "";
    },

    /** Setzt tonie_model eines Tags (POST /content/json/set/<ruid>, Formular-Body wie das Frontend). */
    async setTonieModel(ruid: string, model: string): Promise<void> {
        await request(`/content/json/set/${encodeURIComponent(ruid)}`, {
            method: "POST",
            headers: { "Content-Type": "text/plain" },
            body: `tonie_model=${encodeURIComponent(model)}`,
        });
    },

    /** Box-Liste aus /api/getBoxes (Overlay-IDs und Namen). */
    async getBoxes(): Promise<CoreBox[]> {
        const body = await this.getRawJson<{ boxes?: CoreBox[] }>("/api/getBoxes");
        return body.boxes ?? [];
    },

    /**
     * Liest einen Wert aus dem Overlay einer Box.
     *
     * @param overlay Overlay-ID aus /api/getBoxes.
     */
    async getBoxSetting(key: string, overlay: string): Promise<string> {
        const response = await request(
            `/api/settings/get/${encodeURIComponent(key)}?overlay=${encodeURIComponent(overlay)}`
        );
        return (await response.text()).trim();
    },

    /**
     * Schreibt einen Wert in das Overlay einer Box und laesst den Core die
     * Konfiguration speichern (wie die Einstellungsseite des Cores).
     *
     * @param overlay Overlay-ID aus /api/getBoxes - nie leer, sonst traefe es alle Boxen.
     */
    async setBoxSetting(key: string, value: string, overlay: string): Promise<void> {
        if (overlay === "") throw new CoreError("Box-Einstellung ohne Box-ID abgelehnt.");
        await request(`/api/settings/set/${encodeURIComponent(key)}?overlay=${encodeURIComponent(overlay)}`, {
            method: "POST",
            headers: { "Content-Type": "text/plain" },
            body: value,
        });
    },

    /** Laesst den Core die Konfiguration auf die Platte schreiben. */
    async writeConfig(): Promise<void> {
        await request("/api/triggerWriteConfig");
    },

    /**
     * Tag-Index einer Box-Sicht (Overlay) inkl. `source` je Tag.
     *
     * @param overlay Overlay-ID oder "" fuer die Standardsicht.
     */
    async getTagIndexFor(overlay: string): Promise<CoreTag[]> {
        const query = overlay === "" ? "" : `?overlay=${encodeURIComponent(overlay)}`;
        const body = await this.getRawJson<{ tags?: CoreTag[] }>(`/api/getTagIndex${query}`);
        return body.tags ?? [];
    },

    /**
     * Setzt die Quelle eines Tags ("" = keine eigene Quelle, die Box spielt wieder
     * den Originalinhalt). Formular-Body wie TonieCard im Frontend.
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
     * Eintraege eines Library-Verzeichnisses.
     *
     * @returns leere Liste, wenn das Verzeichnis nicht existiert.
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
     * Loescht eine Datei der Library (POST /api/fileDelete, Pfad im Body).
     *
     * @throws CoreError, wenn der Core nicht "OK" meldet.
     */
    async deleteLibraryFile(path: string): Promise<void> {
        const response = await fetch(`${config.coreUrl}/api/fileDelete?special=library`, {
            method: "POST",
            headers: { "Content-Type": "text/plain" },
            body: path,
            signal: AbortSignal.timeout(config.coreTimeoutMs),
        }).catch((err: Error) => {
            throw new CoreError(`Core nicht erreichbar: ${err.message}`);
        });
        const text = (await response.text()).trim();
        if (!response.ok || text !== "OK") throw new CoreError(`Loeschen fehlgeschlagen: ${text}`, response.status);
    },

    /**
     * Reicht eine Anfrage unveraendert an den Core weiter (Uploads, ADR 0003).
     * Ohne das kurze Standard-Timeout - ein Upload darf dauern. Wirft nur, wenn
     * der Core nicht erreichbar ist; Fehlerstatus kommen als Response zurueck.
     */
    async forward(pathWithQuery: string, init: RequestInit): Promise<Response> {
        try {
            return await fetch(`${config.coreUrl}${pathWithQuery}`, {
                ...init,
                signal: AbortSignal.timeout(config.uploadTimeoutMs),
            });
        } catch (err) {
            throw new CoreError(`Core nicht erreichbar: ${(err as Error).message}`);
        }
    },

    /** Liest einen einzelnen Konfigurationswert (nur lesend, nie schreibend ueber die Datei). */
    async getSetting(key: string): Promise<string> {
        const response = await request(`/api/settings/get/${encodeURIComponent(key)}`);
        return (await response.text()).trim();
    },
};

export type CoreClient = typeof coreClient;
