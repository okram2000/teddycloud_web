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
        /** Login und Rechte (ADR 0002). Fehlt bei aelteren BFF-Versionen. */
        auth?: boolean;
        boxes?: boolean;
        /** Song-Metadaten und Bilder als Katalog-Overrides (nur Admin). */
        catalog?: boolean;
        tonieNames?: boolean;
        boxSettings?: boolean;
        /** Eigene Library-Uploads loeschen, Eigentuemer je Datei (ADR 0003). */
        libraryOwnership?: boolean;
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
 * Besitzer einer Figur. Seit ADR 0002 kann ein Besitzer mit einem Konto
 * verknuepft sein (userId/username), muss aber nicht ("Oma" ohne Login).
 */
export interface BffOwner {
    id: number;
    name: string;
    color: string | null;
    createdAt: string;
    /** Nur bei der Liste gefuellt. */
    tonieCount?: number;
    userId?: number | null;
    username?: string | null;
}

/** Zuordnung Figur -> Besitzer, wie sie die Uebersicht am Stueck holt. */
export interface BffOwnerAssignment {
    tonieUid: string;
    ownerId: number;
    ownerName: string;
    color: string | null;
    /** Namen der Mitbesitzer (geteilte Tonies). */
    sharedWith?: string[];
}

/** Ein Benutzerkonto. Jeder Benutzer ist zugleich ein Besitzer (ownerId). */
export interface BffUser {
    id: number;
    username: string;
    role: "admin" | "user";
    ownerId: number;
    ownerName: string;
    disabled: boolean;
    /** Darf in die Library hochladen. */
    libraryWrite: boolean;
    lockedUntil: string | null;
    lastLoginAt: string | null;
    createdAt: string;
    updatedAt: string;
}

/** Eine Box aus /api/v2/boxes - Core-Daten plus Besitz. */
export interface BffBox {
    id: string;
    name: string;
    commonName: string;
    model: string;
    owner: { id: number; name: string; color: string | null } | null;
    lastRuid: string | null;
    lastRuidTime: number | null;
}

/** Hinweis zur Besitz-Zuordnung, siehe docs/adr/0002 im Projekt-Root. */
export interface BffOwnershipEvent {
    id: number;
    kind: "auto_assigned" | "foreign_tonie" | "reassigned";
    tonieUid: string;
    boxId: string | null;
    tonieOwnerId: number | null;
    tonieOwnerName: string | null;
    /** Bei "reassigned": der vorherige Besitzer. */
    boxOwnerId: number | null;
    boxOwnerName: string | null;
    occurrences: number;
    firstAt: string;
    lastAt: string;
    acknowledgedAt: string | null;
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
    /** Modelle bzw. Sicherungen, die das Bild noch brauchen (nur in der Liste). */
    usedBy?: string[];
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

/** Ein Katalogeintrag in tonies.custom.json, so wie der BFF ihn liefert. */
export interface BffCatalogEntry {
    model: string;
    title?: string;
    series?: string;
    episodes?: string;
    tracks?: string[];
    language?: string;
    category?: string;
    pic?: string;
    [key: string]: unknown;
}

/** Sicherung vor der ersten Aenderung; vorhanden = "Zuruecksetzen" moeglich. */
export interface BffCatalogOverride {
    id: number;
    kind: "song" | "tonie";
    subject: string;
    model: string;
    originalEntry: BffCatalogEntry | null;
    originalTonieModel: string | null;
    updatedAt: string;
}

export interface BffSongFields {
    title?: string;
    series?: string;
    episodes?: string;
    tracks?: string[];
    language?: string;
    category?: string;
    pic?: string;
}

/** Frei vergebener Anzeigename einer Figur (Fallback = Modellname). */
export interface BffTonieName {
    tonieUid: string;
    name: string;
    updatedAt: string;
}

/** Einstellungen der eigenen Box, die ein Benutzer aendern darf (BFF box-settings.ts). */
export interface BffBoxSettings {
    /** 0=25 %, 1=50 %, 2=75 %, 3=100 % */
    maxVolSpeaker: number;
    maxVolHeadphone: number;
    slapEnabled: boolean;
    slapBackLeft: boolean;
    /** 0=an, 1=aus, 2=gedimmt */
    led: number;
}

/** Eigentuemer-Eintrag einer Library-Datei (nur Uploads von Benutzern, ADR 0003). */
export interface BffLibraryFile {
    path: string;
    name: string;
    ownerId: number;
    ownerName: string;
    mine: boolean;
    via: string;
    createdAt: string;
}

/** Wem gehoert eine Datei, wer spielt sie, darf ich sie loeschen? */
export interface BffLibraryUsage {
    path: string;
    owner: { id: number; name: string } | null;
    canDelete: boolean;
    reason: "not_owner" | "used_by_foreign" | null;
    /** Eigene und geteilte Tonies (Admin: alle), die die Datei spielen. */
    tonies: { ruid: string; name: string }[];
    /** Fremde Tonies, die die Datei spielen (nur Anzahl). */
    foreignCount: number;
}
