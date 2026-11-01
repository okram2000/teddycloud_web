/**
 * Pfade in der Library (ADR 0003).
 *
 * Eine Form fuer alles, was der BFF ueber Library-Dateien speichert oder
 * vergleicht: relativ zur Library, mit fuehrendem "/", ohne doppelte und ohne
 * abschliessende Slashes. Pfad-Tricks werden abgelehnt statt "repariert" -
 * entschieden wird nur ueber Pfade, die der Core genau so bedient.
 */

const LIB_PREFIX = "lib://";

/**
 * Normalisiert einen Library-Pfad.
 *
 * @returns "/ordner/datei.taf" oder null bei leerem Pfad, "..", ".", "\\", NUL
 *   oder Steuerzeichen.
 */
export const normalizeLibraryPath = (raw: string): string | null => {
    // eslint-disable-next-line no-control-regex
    if (raw.includes("\\") || /[\u0000-\u001f]/.test(raw)) return null;
    const segments = raw.split("/").filter((segment) => segment !== "");
    if (segments.length === 0) return null;
    if (segments.some((segment) => segment === "." || segment === "..")) return null;
    return "/" + segments.join("/");
};

/** Verzeichnis eines normalisierten Pfads ("/" fuer die Wurzel). */
export const parentDir = (path: string): string => path.slice(0, path.lastIndexOf("/")) || "/";

/** Dateiname eines normalisierten Pfads. */
export const baseName = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

/**
 * Wandelt die Quelle eines Tags (source in der Sidecar-JSON) in einen
 * Library-Pfad. Das Upstream-Frontend schreibt "lib://ordner/datei.taf",
 * aeltere Staende auch mit fuehrendem Slash.
 *
 * @returns Pfad oder null, wenn die Quelle nicht in der Library liegt.
 */
export const sourceToLibraryPath = (source: unknown): string | null => {
    if (typeof source !== "string" || !source.startsWith(LIB_PREFIX)) return null;
    return normalizeLibraryPath(source.slice(LIB_PREFIX.length));
};
