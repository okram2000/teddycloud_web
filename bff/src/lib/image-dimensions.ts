/**
 * Reads pixel dimensions from the file header - without an image library.
 *
 * Sufficient for the upload check: a 30000x30000 PNG is only a few KB in size
 * but would bring the browser to its knees when displayed.
 */

export interface Dimensions {
    width: number;
    height: number;
}

const u16be = (b: Uint8Array, i: number): number => ((b[i] ?? 0) << 8) | (b[i + 1] ?? 0);
const u16le = (b: Uint8Array, i: number): number => (b[i] ?? 0) | ((b[i + 1] ?? 0) << 8);
const u24le = (b: Uint8Array, i: number): number => u16le(b, i) | ((b[i + 2] ?? 0) << 16);
const u32be = (b: Uint8Array, i: number): number => u16be(b, i) * 65536 + u16be(b, i + 2);
const ascii = (b: Uint8Array, i: number, n: number): string => String.fromCharCode(...b.subarray(i, i + n));

const png = (b: Uint8Array): Dimensions | null =>
    b.length >= 24 && ascii(b, 12, 4) === "IHDR" ? { width: u32be(b, 16), height: u32be(b, 20) } : null;

const gif = (b: Uint8Array): Dimensions | null =>
    b.length >= 10 ? { width: u16le(b, 6), height: u16le(b, 8) } : null;

/** Finds the first SOF marker (baseline, progressive, ...) and reads height/width there. */
const jpeg = (b: Uint8Array): Dimensions | null => {
    let i = 2;
    while (i + 9 < b.length) {
        if (b[i] !== 0xff) return null;
        const marker = b[i + 1] ?? 0;
        // Skip fill bytes and markers without a length.
        if (marker === 0xff) {
            i += 1;
            continue;
        }
        if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
            i += 2;
            continue;
        }
        const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
        if (isSof) return { height: u16be(b, i + 5), width: u16be(b, i + 7) };
        i += 2 + u16be(b, i + 2);
    }
    return null;
};

const webp = (b: Uint8Array): Dimensions | null => {
    if (b.length < 30 || ascii(b, 8, 4) !== "WEBP") return null;
    const chunk = ascii(b, 12, 4);
    if (chunk === "VP8 ") return { width: u16le(b, 26) & 0x3fff, height: u16le(b, 28) & 0x3fff };
    if (chunk === "VP8L") {
        const bits = (b[21] ?? 0) | ((b[22] ?? 0) << 8) | ((b[23] ?? 0) << 16) | ((b[24] ?? 0) << 24);
        return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
    }
    if (chunk === "VP8X") return { width: u24le(b, 24) + 1, height: u24le(b, 27) + 1 };
    return null;
};

/**
 * @param bytes Image content.
 * @param ext Extension including the dot, lowercase (".png", ".jpg", ...).
 * @returns Dimensions, or null if the header is not readable.
 */
export const imageDimensions = (bytes: Uint8Array, ext: string): Dimensions | null => {
    switch (ext) {
        case ".png":
            return png(bytes);
        case ".gif":
            return gif(bytes);
        case ".jpg":
        case ".jpeg":
            return jpeg(bytes);
        case ".webp":
            return webp(bytes);
        default:
            return null;
    }
};
