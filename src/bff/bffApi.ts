/**
 * Client fuer den BFF-Sidecar (API v2).
 *
 * Zweiter Origin neben dem C-Core: die Base-URL kommt aus
 * VITE_APP_TEDDYCLOUD_BFF_URL, so wie die Core-URL aus
 * VITE_APP_TEDDYCLOUD_API_URL kommt (src/config/defaultApiConfig.ts).
 *
 * Bewusst schlank und ohne Generator: der BFF ist unser eigener Dienst, sein
 * Vertrag steht in docs/adr/0001-bff-sidecar.md.
 */

import type {
    BffCategory,
    BffTonieName,
    BffBoxSettings,
    BffLibraryFile,
    BffLibraryUsage,
    BffCustomTonie,
    BffError,
    BffImage,
    BffInfo,
    BffNote,
    BffOwner,
    BffOwnerAssignment,
    BffUser,
    BffBox,
    BffOwnershipEvent,
    BffCatalogEntry,
    BffCatalogOverride,
    BffSongFields,
} from "../types/bffTypes";

/**
 * Wird gefeuert, wenn der BFF 401 meldet (Session abgelaufen, abgemeldet).
 * AuthContext hoert darauf und zeigt wieder die Login-Seite.
 */
export const BFF_UNAUTHORIZED_EVENT = "bff-unauthorized";

export const bffBaseUrl = (): string =>
    (import.meta.env.VITE_APP_TEDDYCLOUD_BFF_URL || "").replace(/\/+$/, "");

/** Fehler einer BFF-Anfrage, mit dem Slug aus der Antwort. */
export class BffRequestError extends Error {
    readonly status: number;
    readonly slug: string;
    readonly details?: { path: string; message: string }[];

    constructor(status: number, body: BffError) {
        super(body.message || `BFF antwortete ${status}`);
        this.name = "BffRequestError";
        this.status = status;
        this.slug = body.error || "unknown";
        this.details = body.details;
    }
}

const request = async <T>(path: string, init?: RequestInit): Promise<T> => {
    const base = bffBaseUrl();
    if (base === "") {
        throw new BffRequestError(0, {
            error: "not_configured",
            message: "VITE_APP_TEDDYCLOUD_BFF_URL ist nicht gesetzt.",
        });
    }

    let response: Response;
    try {
        // Reason: das Session-Cookie (ADR 0002) muss auch im Dev-Stack mit, wo
        // der BFF ein anderer Origin (Port) ist als die Oberflaeche.
        response = await fetch(`${base}${path}`, { credentials: "include", ...init });
    } catch (err) {
        // Reason: ein nicht laufender Sidecar darf die Oberflaeche nicht
        // haerter treffen als noetig - er ist optional.
        throw new BffRequestError(0, { error: "unreachable", message: (err as Error).message });
    }

    if (!response.ok) {
        const body = (await response.json().catch(() => ({
            error: "unknown",
            message: response.statusText,
        }))) as BffError;
        if (response.status === 401 && !path.startsWith("/api/v2/auth/")) {
            window.dispatchEvent(new Event(BFF_UNAUTHORIZED_EVENT));
        }
        throw new BffRequestError(response.status, body);
    }

    if (response.status === 204) return undefined as T;
    return (await response.json()) as T;
};

const jsonInit = (method: string, body: unknown): RequestInit => ({
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
});

export const bffApi = {
    /** Feature-Discovery. Wirft, wenn der Sidecar nicht laeuft. */
    info: (): Promise<BffInfo> => request<BffInfo>("/api/info"),

    /* ---- Anmeldung und Konten (ADR 0002) ---- */

    login: (username: string, password: string): Promise<{ user: BffUser }> =>
        request("/api/v2/auth/login", jsonInit("POST", { username, password })),

    logout: (): Promise<void> => request("/api/v2/auth/logout", { method: "POST" }),

    me: (): Promise<{ user: BffUser }> => request("/api/v2/auth/me"),

    changePassword: (currentPassword: string, newPassword: string): Promise<void> =>
        request("/api/v2/auth/password", jsonInit("POST", { currentPassword, newPassword })),

    listUsers: (): Promise<{ users: BffUser[] }> => request("/api/v2/users"),

    createUser: (input: {
        username: string;
        password: string;
        role: "admin" | "user";
        ownerId?: number;
        libraryWrite?: boolean;
    }): Promise<BffUser> => request("/api/v2/users", jsonInit("POST", input)),

    updateUser: (
        id: number,
        patch: {
            username?: string;
            role?: "admin" | "user";
            disabled?: boolean;
            libraryWrite?: boolean;
            password?: string;
            unlock?: boolean;
        }
    ): Promise<BffUser> => request(`/api/v2/users/${id}`, jsonInit("PATCH", patch)),

    deleteUser: (id: number): Promise<void> => request(`/api/v2/users/${id}`, { method: "DELETE" }),

    /* ---- Boxen und Besitz-Hinweise ---- */

    listBoxes: (): Promise<{ boxes: BffBox[] }> => request("/api/v2/boxes"),

    setBoxOwner: (boxId: string, ownerId: number | null): Promise<{ boxId: string; owner: BffBox["owner"] }> =>
        request(`/api/v2/boxes/${encodeURIComponent(boxId)}/owner`, jsonInit("PUT", { ownerId })),

    pollBoxes: (): Promise<{ results: unknown[] }> => request("/api/v2/boxes/poll", { method: "POST" }),

    listOwnershipEvents: (openOnly = true): Promise<{ events: BffOwnershipEvent[] }> =>
        request(`/api/v2/ownership-events${openOnly ? "?open=1" : ""}`),

    acknowledgeOwnershipEvent: (id: number): Promise<BffOwnershipEvent> =>
        request(`/api/v2/ownership-events/${id}/ack`, { method: "POST" }),

    /** Fremder Tonie: an den Box-Besitzer abgeben (Admin oder bisheriger Besitzer). */
    transferOwnershipEvent: (id: number): Promise<{ tonieUid: string; owner: BffOwner | null }> =>
        request(`/api/v2/ownership-events/${id}/transfer`, { method: "POST" }),

    /* ---- Einstellungen der eigenen Box ---- */

    getBoxSettings: (boxId: string): Promise<{ boxId: string; settings: BffBoxSettings }> =>
        request(`/api/v2/boxes/${encodeURIComponent(boxId)}/settings`),

    saveBoxSettings: (boxId: string, settings: Partial<BffBoxSettings>): Promise<{ boxId: string; settings: BffBoxSettings }> =>
        request(`/api/v2/boxes/${encodeURIComponent(boxId)}/settings`, {
            method: "PUT",
            body: JSON.stringify(settings),
        }),

    /* ---- Anzeigenamen ---- */

    listTonieNames: (): Promise<{ names: BffTonieName[] }> => request("/api/v2/tonie-names"),

    /** Leerer Name entfernt ihn - dann gilt wieder der Modellname. */
    setTonieName: (tonieUid: string, name: string): Promise<{ tonieUid: string; name: string | null }> =>
        request(`/api/v2/tonies/${encodeURIComponent(tonieUid)}/name`, {
            method: "PUT",
            body: JSON.stringify({ name }),
        }),

    /* ---- Notizen ---- */

    listNotes: (tonieUid: string): Promise<{ tonieUid: string; notes: BffNote[] }> =>
        request(`/api/v2/tonies/${encodeURIComponent(tonieUid)}/notes`),

    createNote: (tonieUid: string, body: string): Promise<BffNote> =>
        request(`/api/v2/tonies/${encodeURIComponent(tonieUid)}/notes`, jsonInit("POST", { body })),

    updateNote: (tonieUid: string, noteId: number, body: string): Promise<BffNote> =>
        request(`/api/v2/tonies/${encodeURIComponent(tonieUid)}/notes/${noteId}`, jsonInit("PATCH", { body })),

    deleteNote: (tonieUid: string, noteId: number): Promise<void> =>
        request(`/api/v2/tonies/${encodeURIComponent(tonieUid)}/notes/${noteId}`, { method: "DELETE" }),

    /* ---- Kategorien ---- */

    listCategories: (): Promise<{ categories: BffCategory[] }> => request("/api/v2/categories"),

    createCategory: (name: string, color?: string | null): Promise<BffCategory> =>
        request("/api/v2/categories", jsonInit("POST", { name, color: color ?? null })),

    updateCategory: (id: number, patch: { name?: string; color?: string | null }): Promise<BffCategory> =>
        request(`/api/v2/categories/${id}`, jsonInit("PATCH", patch)),

    deleteCategory: (id: number): Promise<void> => request(`/api/v2/categories/${id}`, { method: "DELETE" }),

    listToniesInCategory: (id: number): Promise<{ categoryId: number; tonieUids: string[] }> =>
        request(`/api/v2/categories/${id}/tonies`),

    listCategoriesOfTonie: (tonieUid: string): Promise<{ tonieUid: string; categories: BffCategory[] }> =>
        request(`/api/v2/tonies/${encodeURIComponent(tonieUid)}/categories`),

    setCategoriesOfTonie: (
        tonieUid: string,
        categoryIds: number[]
    ): Promise<{ tonieUid: string; categories: BffCategory[] }> =>
        request(`/api/v2/tonies/${encodeURIComponent(tonieUid)}/categories`, jsonInit("PUT", { categoryIds })),

    /* ---- Besitzer ---- */

    listOwners: (): Promise<{ owners: BffOwner[] }> => request("/api/v2/owners"),

    createOwner: (name: string, color?: string | null): Promise<BffOwner> =>
        request("/api/v2/owners", jsonInit("POST", { name, color: color ?? null })),

    updateOwner: (id: number, patch: { name?: string; color?: string | null }): Promise<BffOwner> =>
        request(`/api/v2/owners/${id}`, jsonInit("PATCH", patch)),

    deleteOwner: (id: number): Promise<void> => request(`/api/v2/owners/${id}`, { method: "DELETE" }),

    listToniesOfOwner: (id: number): Promise<{ ownerId: number; tonieUids: string[] }> =>
        request(`/api/v2/owners/${id}/tonies`),

    /** Alle Zuordnungen am Stueck - die Uebersicht zeigt sie an jeder Karte. */
    listOwnerAssignments: (): Promise<{ assignments: BffOwnerAssignment[] }> =>
        request("/api/v2/owners/assignments"),

    /** Mitbesitzer (geteilte Tonies). */
    getTonieShares: (tonieUid: string): Promise<{ tonieUid: string; owner: BffOwner | null; shares: BffOwner[] }> =>
        request(`/api/v2/tonies/${encodeURIComponent(tonieUid)}/shares`),

    /** Ersetzt die Mitbesitzer - nur Admin. */
    setTonieShares: (tonieUid: string, ownerIds: number[]): Promise<{ tonieUid: string; owner: BffOwner | null; shares: BffOwner[] }> =>
        request(`/api/v2/tonies/${encodeURIComponent(tonieUid)}/shares`, { method: "PUT", body: JSON.stringify({ ownerIds }) }),

    getOwnerOfTonie: (tonieUid: string): Promise<{ tonieUid: string; owner: BffOwner | null }> =>
        request(`/api/v2/tonies/${encodeURIComponent(tonieUid)}/owner`),

    /** `null` loest die Zuordnung - "gehoert niemandem" ist ein gueltiger Zustand. */
    setOwnerOfTonie: (tonieUid: string, ownerId: number | null): Promise<{ tonieUid: string; owner: BffOwner | null }> =>
        request(`/api/v2/tonies/${encodeURIComponent(tonieUid)}/owner`, jsonInit("PUT", { ownerId })),

    /* ---- Eigene Tonies ---- */

    listCustomTonies: (): Promise<{ entries: BffCustomTonie[] }> => request("/api/v2/custom-tonies"),

    getCustomTonie: (model: string): Promise<BffCustomTonie> =>
        request(`/api/v2/custom-tonies/${encodeURIComponent(model)}`),

    createCustomTonie: (entry: Partial<BffCustomTonie> & { model: string }): Promise<BffCustomTonie> =>
        request("/api/v2/custom-tonies", jsonInit("POST", entry)),

    updateCustomTonie: (model: string, patch: Partial<BffCustomTonie>): Promise<BffCustomTonie> =>
        request(`/api/v2/custom-tonies/${encodeURIComponent(model)}`, jsonInit("PATCH", patch)),

    deleteCustomTonie: (model: string): Promise<void> =>
        request(`/api/v2/custom-tonies/${encodeURIComponent(model)}`, { method: "DELETE" }),

    /** Gegenprobe: sieht der C-Core den Eintrag nach dem Reload? */
    customTonieCoreView: (model: string): Promise<{ model: string; visibleInCore: boolean; matches: unknown[] }> =>
        request(`/api/v2/custom-tonies/${encodeURIComponent(model)}/core-view`),

    /* ---- Bilder ---- */

    listImages: (): Promise<{ images: BffImage[] }> => request("/api/v2/custom-images"),

    uploadImage: (file: File, name?: string): Promise<BffImage> => {
        const form = new FormData();
        form.append("file", file);
        if (name) form.append("name", name);
        return request("/api/v2/custom-images", { method: "POST", body: form });
    },

    /* ---- Katalog: Song-Metadaten und Bilder (nur Admin) ---- */

    getSongCatalog: (audioId: number | string, hash: string): Promise<{ entry: BffCatalogEntry | null; override: BffCatalogOverride | null }> =>
        request(`/api/v2/catalog/songs/${audioId}/${hash}`),

    saveSongCatalog: (audioId: number | string, hash: string, fields: BffSongFields): Promise<BffCatalogEntry> =>
        request(`/api/v2/catalog/songs/${audioId}/${hash}`, jsonInit("PUT", fields)),

    resetSongCatalog: (audioId: number | string, hash: string): Promise<void> =>
        request(`/api/v2/catalog/songs/${audioId}/${hash}`, { method: "DELETE" }),

    getTonieCatalog: (ruid: string): Promise<{ model: string; entry: BffCatalogEntry | null; override: BffCatalogOverride | null }> =>
        request(`/api/v2/catalog/tonies/${encodeURIComponent(ruid)}`),

    saveTonieCatalog: (ruid: string, fields: { series?: string; episodes?: string; pic?: string }): Promise<BffCatalogEntry> =>
        request(`/api/v2/catalog/tonies/${encodeURIComponent(ruid)}`, jsonInit("PUT", fields)),

    resetTonieCatalog: (ruid: string): Promise<void> =>
        request(`/api/v2/catalog/tonies/${encodeURIComponent(ruid)}`, { method: "DELETE" }),

    /** YAML fuer einen Beitrag an tonies-json (Roadmap #7). */
    contribYaml: (input: { article: string; audioId: string; hash: string; size: number; tracks: number }): Promise<{ fileName: string; yaml: string }> =>
        request("/api/v2/catalog/contrib-yaml", { method: "POST", body: JSON.stringify(input) }),

    /** Legt ein Bild unter eindeutigem Namen ab; `target` = "song-<hash>" | "tonie-<ruid>". */
    uploadCatalogImage: (file: File, target: string): Promise<BffImage> => {
        const form = new FormData();
        form.append("file", file);
        form.append("for", target);
        return request("/api/v2/catalog/images", { method: "POST", body: form });
    },

    deleteImage: (name: string): Promise<void> =>
        request(`/api/v2/custom-images/${encodeURIComponent(name)}`, { method: "DELETE" }),

    /* ---- Eigene Library-Dateien (ADR 0003) ---- */

    listLibraryFiles: (dir: string): Promise<{ dir: string; files: BffLibraryFile[] }> =>
        request(`/api/v2/library/files?dir=${encodeURIComponent(dir || "/")}`),

    getLibraryUsage: (path: string): Promise<BffLibraryUsage> =>
        request(`/api/v2/library/file/usage?path=${encodeURIComponent(path)}`),

    /** Loescht eine Datei; unassign entkoppelt vorher die Tonies, die sie spielen. */
    deleteLibraryFile: (path: string, unassign: boolean): Promise<{ path: string; unassigned: string[] }> =>
        request(`/api/v2/library/file?path=${encodeURIComponent(path)}${unassign ? "&unassign=1" : ""}`, {
            method: "DELETE",
        }),
};
