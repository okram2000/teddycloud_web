/**
 * Paths in the library (ADR 0003).
 *
 * One form for everything the BFF stores or compares about library files:
 * relative to the library, with a leading "/", without duplicate or trailing
 * slashes. Path tricks are rejected rather than "repaired" - decisions are
 * only made on paths that the core serves exactly that way.
 */

const LIB_PREFIX = "lib://";

/**
 * Normalizes a library path.
 *
 * @returns "/folder/file.taf", or null for an empty path, "..", ".", "\\", NUL
 *   or control characters.
 */
export const normalizeLibraryPath = (raw: string): string | null => {
    // eslint-disable-next-line no-control-regex
    if (raw.includes("\\") || /[\u0000-\u001f]/.test(raw)) return null;
    const segments = raw.split("/").filter((segment) => segment !== "");
    if (segments.length === 0) return null;
    if (segments.some((segment) => segment === "." || segment === "..")) return null;
    return "/" + segments.join("/");
};

/** Directory of a normalized path ("/" for the root). */
export const parentDir = (path: string): string => path.slice(0, path.lastIndexOf("/")) || "/";

/** File name of a normalized path. */
export const baseName = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

/**
 * Converts a tag's source (source in the sidecar JSON) into a library path.
 * The upstream frontend writes "lib://folder/file.taf", older versions also
 * with a leading slash.
 *
 * @returns Path, or null if the source is not in the library.
 */
export const sourceToLibraryPath = (source: unknown): string | null => {
    if (typeof source !== "string" || !source.startsWith(LIB_PREFIX)) return null;
    return normalizeLibraryPath(source.slice(LIB_PREFIX.length));
};
