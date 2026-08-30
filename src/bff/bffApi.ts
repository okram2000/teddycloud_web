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
    BffCustomTonie,
    BffError,
    BffImage,
    BffInfo,
    BffNote,
    BffOwner,
    BffOwnerAssignment,
} from "../types/bffTypes";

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
        response = await fetch(`${base}${path}`, init);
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

    deleteImage: (name: string): Promise<void> =>
        request(`/api/v2/custom-images/${encodeURIComponent(name)}`, { method: "DELETE" }),
};
