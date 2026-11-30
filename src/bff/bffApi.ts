/**
 * Client for the BFF sidecar (API v2).
 *
 * A second origin next to the C core: the base URL comes from
 * VITE_APP_TEDDYCLOUD_BFF_URL, just like the core URL comes from
 * VITE_APP_TEDDYCLOUD_API_URL (src/config/defaultApiConfig.ts).
 *
 * Deliberately lean and without a generator: the BFF is our own service, its
 * contract is defined in bff/docs/adr/0001-bff-sidecar.md.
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
import { t } from "i18next";

/**
 * Fired when the BFF responds with 401 (session expired, logged out).
 * BffAuthContext listens for it and shows the login page again.
 */
export const BFF_UNAUTHORIZED_EVENT = "bff-unauthorized";

export const bffBaseUrl = (): string =>
    (import.meta.env.VITE_APP_TEDDYCLOUD_BFF_URL || "").replace(/\/+$/, "");

/** Error of a BFF request, carrying the slug from the response. */
export class BffRequestError extends Error {
    readonly status: number;
    readonly slug: string;
    readonly details?: { path: string; message: string }[];

    constructor(status: number, body: BffError) {
        super(body.message || t("bff.errors.httpStatus", { status }));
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
            message: t("bff.errors.notConfigured"),
        });
    }

    let response: Response;
    try {
        // Reason: the session cookie (ADR 0002) must be sent in the dev stack too,
        // where the BFF is a different origin (port) than the UI.
        response = await fetch(`${base}${path}`, { credentials: "include", ...init });
    } catch {
        // Reason: a sidecar that is not running must not hit the UI harder
        // than necessary - it is optional.
        throw new BffRequestError(0, {
            error: "unreachable",
            message: t("bff.errors.unreachable"),
        });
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
    /** Feature discovery. Throws if the sidecar is not running. */
    info: (): Promise<BffInfo> => request<BffInfo>("/api/info"),

    /* ---- Login and accounts (ADR 0002) ---- */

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
        },
    ): Promise<BffUser> => request(`/api/v2/users/${id}`, jsonInit("PATCH", patch)),

    deleteUser: (id: number): Promise<void> => request(`/api/v2/users/${id}`, { method: "DELETE" }),

    /* ---- Boxes and ownership hints ---- */

    listBoxes: (): Promise<{ boxes: BffBox[] }> => request("/api/v2/boxes"),

    setBoxOwner: (
        boxId: string,
        ownerId: number | null,
    ): Promise<{ boxId: string; owner: BffBox["owner"] }> =>
        request(`/api/v2/boxes/${encodeURIComponent(boxId)}/owner`, jsonInit("PUT", { ownerId })),

    pollBoxes: (): Promise<{ results: unknown[] }> =>
        request("/api/v2/boxes/poll", { method: "POST" }),

    listOwnershipEvents: (openOnly = true): Promise<{ events: BffOwnershipEvent[] }> =>
        request(`/api/v2/ownership-events${openOnly ? "?open=1" : ""}`),

    acknowledgeOwnershipEvent: (id: number): Promise<BffOwnershipEvent> =>
        request(`/api/v2/ownership-events/${id}/ack`, { method: "POST" }),

    /** Foreign tonie: hand over to the box owner (admin or previous owner). */
    transferOwnershipEvent: (id: number): Promise<{ tonieUid: string; owner: BffOwner | null }> =>
        request(`/api/v2/ownership-events/${id}/transfer`, { method: "POST" }),

    /* ---- Settings of the own box ---- */

    getBoxSettings: (boxId: string): Promise<{ boxId: string; settings: BffBoxSettings }> =>
        request(`/api/v2/boxes/${encodeURIComponent(boxId)}/settings`),

    saveBoxSettings: (
        boxId: string,
        settings: Partial<BffBoxSettings>,
    ): Promise<{ boxId: string; settings: BffBoxSettings }> =>
        request(`/api/v2/boxes/${encodeURIComponent(boxId)}/settings`, {
            method: "PUT",
            body: JSON.stringify(settings),
        }),

    /* ---- Display names ---- */

    listTonieNames: (): Promise<{ names: BffTonieName[] }> => request("/api/v2/tonie-names"),

    /** An empty name removes it - the model name applies again. */
    setTonieName: (
        tonieUid: string,
        name: string,
    ): Promise<{ tonieUid: string; name: string | null }> =>
        request(`/api/v2/tonies/${encodeURIComponent(tonieUid)}/name`, {
            method: "PUT",
            body: JSON.stringify({ name }),
        }),

    /* ---- Notes ---- */

    listNotes: (tonieUid: string): Promise<{ tonieUid: string; notes: BffNote[] }> =>
        request(`/api/v2/tonies/${encodeURIComponent(tonieUid)}/notes`),

    createNote: (tonieUid: string, body: string): Promise<BffNote> =>
        request(`/api/v2/tonies/${encodeURIComponent(tonieUid)}/notes`, jsonInit("POST", { body })),

    updateNote: (tonieUid: string, noteId: number, body: string): Promise<BffNote> =>
        request(
            `/api/v2/tonies/${encodeURIComponent(tonieUid)}/notes/${noteId}`,
            jsonInit("PATCH", { body }),
        ),

    deleteNote: (tonieUid: string, noteId: number): Promise<void> =>
        request(`/api/v2/tonies/${encodeURIComponent(tonieUid)}/notes/${noteId}`, {
            method: "DELETE",
        }),

    /* ---- Categories ---- */

    listCategories: (): Promise<{ categories: BffCategory[] }> => request("/api/v2/categories"),

    createCategory: (name: string, color?: string | null): Promise<BffCategory> =>
        request("/api/v2/categories", jsonInit("POST", { name, color: color ?? null })),

    updateCategory: (
        id: number,
        patch: { name?: string; color?: string | null },
    ): Promise<BffCategory> => request(`/api/v2/categories/${id}`, jsonInit("PATCH", patch)),

    deleteCategory: (id: number): Promise<void> =>
        request(`/api/v2/categories/${id}`, { method: "DELETE" }),

    listToniesInCategory: (id: number): Promise<{ categoryId: number; tonieUids: string[] }> =>
        request(`/api/v2/categories/${id}/tonies`),

    listCategoriesOfTonie: (
        tonieUid: string,
    ): Promise<{ tonieUid: string; categories: BffCategory[] }> =>
        request(`/api/v2/tonies/${encodeURIComponent(tonieUid)}/categories`),

    setCategoriesOfTonie: (
        tonieUid: string,
        categoryIds: number[],
    ): Promise<{ tonieUid: string; categories: BffCategory[] }> =>
        request(
            `/api/v2/tonies/${encodeURIComponent(tonieUid)}/categories`,
            jsonInit("PUT", { categoryIds }),
        ),

    /* ---- Owners ---- */

    listOwners: (): Promise<{ owners: BffOwner[] }> => request("/api/v2/owners"),

    createOwner: (name: string, color?: string | null): Promise<BffOwner> =>
        request("/api/v2/owners", jsonInit("POST", { name, color: color ?? null })),

    updateOwner: (id: number, patch: { name?: string; color?: string | null }): Promise<BffOwner> =>
        request(`/api/v2/owners/${id}`, jsonInit("PATCH", patch)),

    deleteOwner: (id: number): Promise<void> =>
        request(`/api/v2/owners/${id}`, { method: "DELETE" }),

    listToniesOfOwner: (id: number): Promise<{ ownerId: number; tonieUids: string[] }> =>
        request(`/api/v2/owners/${id}/tonies`),

    /** All assignments in one go - the overview shows them on every card. */
    listOwnerAssignments: (): Promise<{ assignments: BffOwnerAssignment[] }> =>
        request("/api/v2/owners/assignments"),

    /** Co-owners (shared tonies). */
    getTonieShares: (
        tonieUid: string,
    ): Promise<{ tonieUid: string; owner: BffOwner | null; shares: BffOwner[] }> =>
        request(`/api/v2/tonies/${encodeURIComponent(tonieUid)}/shares`),

    /** Replaces the co-owners - admin only. */
    setTonieShares: (
        tonieUid: string,
        ownerIds: number[],
    ): Promise<{ tonieUid: string; owner: BffOwner | null; shares: BffOwner[] }> =>
        request(`/api/v2/tonies/${encodeURIComponent(tonieUid)}/shares`, {
            method: "PUT",
            body: JSON.stringify({ ownerIds }),
        }),

    getOwnerOfTonie: (tonieUid: string): Promise<{ tonieUid: string; owner: BffOwner | null }> =>
        request(`/api/v2/tonies/${encodeURIComponent(tonieUid)}/owner`),

    /** `null` removes the assignment - "belongs to nobody" is a valid state. */
    setOwnerOfTonie: (
        tonieUid: string,
        ownerId: number | null,
    ): Promise<{ tonieUid: string; owner: BffOwner | null }> =>
        request(
            `/api/v2/tonies/${encodeURIComponent(tonieUid)}/owner`,
            jsonInit("PUT", { ownerId }),
        ),

    /* ---- Custom tonies ---- */

    listCustomTonies: (): Promise<{ entries: BffCustomTonie[] }> =>
        request("/api/v2/custom-tonies"),

    getCustomTonie: (model: string): Promise<BffCustomTonie> =>
        request(`/api/v2/custom-tonies/${encodeURIComponent(model)}`),

    createCustomTonie: (
        entry: Partial<BffCustomTonie> & { model: string },
    ): Promise<BffCustomTonie> => request("/api/v2/custom-tonies", jsonInit("POST", entry)),

    updateCustomTonie: (model: string, patch: Partial<BffCustomTonie>): Promise<BffCustomTonie> =>
        request(`/api/v2/custom-tonies/${encodeURIComponent(model)}`, jsonInit("PATCH", patch)),

    deleteCustomTonie: (model: string): Promise<void> =>
        request(`/api/v2/custom-tonies/${encodeURIComponent(model)}`, { method: "DELETE" }),

    /** Cross-check: does the C core see the entry after the reload? */
    customTonieCoreView: (
        model: string,
    ): Promise<{ model: string; visibleInCore: boolean; matches: unknown[] }> =>
        request(`/api/v2/custom-tonies/${encodeURIComponent(model)}/core-view`),

    /* ---- Images ---- */

    listImages: (): Promise<{ images: BffImage[] }> => request("/api/v2/custom-images"),

    uploadImage: (file: File, name?: string): Promise<BffImage> => {
        const form = new FormData();
        form.append("file", file);
        if (name) form.append("name", name);
        return request("/api/v2/custom-images", { method: "POST", body: form });
    },

    /* ---- Catalog: song metadata and images (admin only) ---- */

    getSongCatalog: (
        audioId: number | string,
        hash: string,
    ): Promise<{ entry: BffCatalogEntry | null; override: BffCatalogOverride | null }> =>
        request(`/api/v2/catalog/songs/${audioId}/${hash}`),

    saveSongCatalog: (
        audioId: number | string,
        hash: string,
        fields: BffSongFields,
    ): Promise<BffCatalogEntry> =>
        request(`/api/v2/catalog/songs/${audioId}/${hash}`, jsonInit("PUT", fields)),

    resetSongCatalog: (audioId: number | string, hash: string): Promise<void> =>
        request(`/api/v2/catalog/songs/${audioId}/${hash}`, { method: "DELETE" }),

    getTonieCatalog: (
        ruid: string,
    ): Promise<{
        model: string;
        entry: BffCatalogEntry | null;
        override: BffCatalogOverride | null;
    }> => request(`/api/v2/catalog/tonies/${encodeURIComponent(ruid)}`),

    saveTonieCatalog: (
        ruid: string,
        fields: { series?: string; episodes?: string; pic?: string },
    ): Promise<BffCatalogEntry> =>
        request(`/api/v2/catalog/tonies/${encodeURIComponent(ruid)}`, jsonInit("PUT", fields)),

    resetTonieCatalog: (ruid: string): Promise<void> =>
        request(`/api/v2/catalog/tonies/${encodeURIComponent(ruid)}`, { method: "DELETE" }),

    /** YAML for a contribution to tonies-json. */
    contribYaml: (input: {
        article: string;
        audioId: string;
        hash: string;
        size: number;
        tracks: number;
    }): Promise<{ fileName: string; yaml: string }> =>
        request("/api/v2/catalog/contrib-yaml", { method: "POST", body: JSON.stringify(input) }),

    /** Stores an image under a unique name; `target` = "song-<hash>" | "tonie-<ruid>". */
    uploadCatalogImage: (file: File, target: string): Promise<BffImage> => {
        const form = new FormData();
        form.append("file", file);
        form.append("for", target);
        return request("/api/v2/catalog/images", { method: "POST", body: form });
    },

    deleteImage: (name: string): Promise<void> =>
        request(`/api/v2/custom-images/${encodeURIComponent(name)}`, { method: "DELETE" }),

    /* ---- Own library files (ADR 0003) ---- */

    listLibraryFiles: (dir: string): Promise<{ dir: string; files: BffLibraryFile[] }> =>
        request(`/api/v2/library/files?dir=${encodeURIComponent(dir || "/")}`),

    getLibraryUsage: (path: string): Promise<BffLibraryUsage> =>
        request(`/api/v2/library/file/usage?path=${encodeURIComponent(path)}`),

    /** Deletes a file; unassign first detaches the tonies that play it. */
    deleteLibraryFile: (
        path: string,
        unassign: boolean,
    ): Promise<{ path: string; unassigned: string[] }> =>
        request(
            `/api/v2/library/file?path=${encodeURIComponent(path)}${unassign ? "&unassign=1" : ""}`,
            {
                method: "DELETE",
            },
        ),
};
