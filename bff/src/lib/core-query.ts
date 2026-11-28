/**
 * Reads query parameters the same way the core reads them (ADR 0003).
 *
 * The core looks up a key via strstr (src/src/server_helpers.c:106): the first
 * occurrence of the key *anywhere* in the query string that is followed by
 * "=" - so "special" also matches "xspecial=...". URLSearchParams sees a
 * different parameter there. If the BFF decided with URLSearchParams but the
 * core with strstr, the check could be bypassed with "?xspecial=content&special=library".
 * Hence the same search, the same decoding (urldecode, "+" is a space) and
 * the same buffer limits here.
 */

const encoder = new TextEncoder();
const strictUtf8 = new TextDecoder("utf-8", { fatal: true });

/** Size of the intermediate buffer in queryGetMulti (raw value before decoding). */
const RAW_BUFFER = 1024;

export interface CoreQueryValue {
    /** Value as the core sees it (if truncated: shortened as in the core). */
    value: string;
    /** true if the core truncated the value or it is not valid UTF-8. */
    truncated: boolean;
}

const isHex = (byte: number | undefined): boolean =>
    byte !== undefined && ((byte >= 0x30 && byte <= 0x39) || (byte >= 0x41 && byte <= 0x46) || (byte >= 0x61 && byte <= 0x66));

const hexValue = (byte: number): number => (byte <= 0x39 ? byte - 0x30 : (byte | 0x20) - 0x61 + 10);

const indexOfBytes = (haystack: Uint8Array, needle: Uint8Array, from: number): number =>
    Buffer.from(haystack.buffer, haystack.byteOffset, haystack.byteLength).indexOf(Buffer.from(needle), from);

/**
 * Reads a parameter like the core's queryGet.
 *
 * @param query Query string without "?" (or a form body).
 * @param key Key.
 * @param destMax Size of the target buffer in the core (including NUL), e.g. 16 for overlay.
 * @returns null if the core does not find the key.
 */
export const coreQueryGet = (query: string, key: string, destMax: number): CoreQueryValue | null => {
    const bytes = encoder.encode(query);
    const keyBytes = encoder.encode(key);
    let at = 0;
    for (;;) {
        const hit = indexOfBytes(bytes, keyBytes, at);
        if (hit < 0) return null;
        const valueStart = hit + keyBytes.length;
        if (bytes[valueStart] !== 0x3d /* = */) {
            at = valueStart;
            continue;
        }
        let rawEnd = valueStart + 1;
        while (rawEnd < bytes.length && bytes[rawEnd] !== 0x26 /* & */) rawEnd++;
        let truncated = rawEnd - (valueStart + 1) > RAW_BUFFER - 1;
        const raw = bytes.subarray(valueStart + 1, Math.min(rawEnd, valueStart + 1 + RAW_BUFFER - 1));

        const out: number[] = [];
        let i = 0;
        while (i < raw.length && out.length < destMax - 1) {
            const byte = raw[i] as number;
            if (byte === 0x25 /* % */ && isHex(raw[i + 1]) && isHex(raw[i + 2])) {
                out.push(hexValue(raw[i + 1] as number) * 16 + hexValue(raw[i + 2] as number));
                i += 3;
            } else {
                out.push(byte === 0x2b /* + */ ? 0x20 : byte);
                i += 1;
            }
        }
        if (i < raw.length) truncated = true;
        // Reason: the core copies up to the first NUL - a %00 truncates the value.
        const nul = out.indexOf(0);
        const decoded = Uint8Array.from(nul < 0 ? out : out.slice(0, nul));
        if (nul >= 0) truncated = true;
        try {
            return { value: strictUtf8.decode(decoded), truncated };
        } catch {
            return { value: new TextDecoder().decode(decoded), truncated: true };
        }
    }
};

/** Value or "" (not set); for switches like special/overlay. */
export const coreQueryString = (query: string, key: string, destMax: number): string =>
    coreQueryGet(query, key, destMax)?.value ?? "";
