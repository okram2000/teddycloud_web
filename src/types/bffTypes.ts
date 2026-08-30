/**
 * Typen des BFF-Sidecars (API v2).
 *
 * Der Sidecar ist ein zweiter Origin neben dem C-Core, siehe
 * docs/adr/0001-bff-sidecar.md im Projekt-Root. Alles hier ist handgeschrieben
 * und liegt bewusst NICHT unter src/api/ - das Verzeichnis wird vom
 * openapi-generator erzeugt und bei jeder Regenerierung ueberschrieben.
 */

/** Antwort von GET /api/info - Feature-Discovery. */
export interface BffInfo {
    name: string;
    version: string;
    apiVersion: string;
    basePath: string;
    features: {
        notes: boolean;
        categories: boolean;
        owners: boolean;
        customTonies: boolean;
        customImages: boolean;
    };
    ownership: string[];
}

export interface BffNote {
    id: number;
    tonieUid: string;
    body: string;
    createdAt: string;
    updatedAt: string;
}

export interface BffCategory {
    id: number;
    name: string;
    color: string | null;
    createdAt: string;
    /** Nur bei der Liste gefuellt. */
    tonieCount?: number;
}

/**
 * Besitzer einer Figur - "Multi-User light": mehrere Leute teilen dieselbe
 * Cloud und wollen sehen, wem welche Figur gehoert. Kein Login, kein Konto.
 */
export interface BffOwner {
    id: number;
    name: string;
    color: string | null;
    createdAt: string;
    /** Nur bei der Liste gefuellt. */
    tonieCount?: number;
}

/** Zuordnung Figur -> Besitzer, wie sie die Uebersicht am Stueck holt. */
export interface BffOwnerAssignment {
    tonieUid: string;
    ownerId: number;
    ownerName: string;
    color: string | null;
}

/** Ein Eintrag aus tonies.custom.json im Format des offiziellen Katalogs. */
export interface BffCustomTonie {
    no: string;
    model: string;
    audio_id: string[];
    hash: string[];
    title: string;
    series: string;
    episodes: string;
    tracks: string[];
    release: string;
    language: string;
    /** Das Bildfeld heisst `pic`, nicht `image`. */
    pic: string;
    [key: string]: unknown;
}

export interface BffImage {
    name: string;
    /** Pfad, unter dem der C-Core das Bild ausliefert. Direkt als `pic` verwendbar. */
    url: string;
    size: number;
}

/** Fehlerform des BFF - `error` ist ein stabiler Slug, `message` fuer Menschen. */
export interface BffError {
    error: string;
    message: string;
    details?: { path: string; message: string }[];
}
