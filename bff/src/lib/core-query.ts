/**
 * Query-Parameter so lesen, wie der Core sie liest (ADR 0003).
 *
 * Der Core sucht einen Schluessel per strstr (src/src/server_helpers.c:106):
 * das erste Vorkommen des Schluessels *irgendwo* im Query-String, auf das ein
 * "=" folgt - also findet "special" auch "xspecial=...". URLSearchParams sieht
 * dort einen anderen Parameter. Entscheidet der BFF mit URLSearchParams, der
 * Core aber mit strstr, laesst sich die Pruefung mit "?xspecial=content&special=library"
 * umgehen. Deshalb hier dieselbe Suche, dieselbe Dekodierung (urldecode, "+" ist
 * Leerzeichen) und dieselben Puffergrenzen.
 */

const encoder = new TextEncoder();
const strictUtf8 = new TextDecoder("utf-8", { fatal: true });

/** Groesse des Zwischenpuffers in queryGetMulti (Rohwert vor dem Dekodieren). */
const RAW_BUFFER = 1024;

export interface CoreQueryValue {
    /** Wert, wie ihn der Core sieht (bei truncated: gekuerzt wie im Core). */
    value: string;
    /** true, wenn der Core den Wert abgeschnitten hat oder er kein gueltiges UTF-8 ist. */
    truncated: boolean;
}

const isHex = (byte: number | undefined): boolean =>
    byte !== undefined && ((byte >= 0x30 && byte <= 0x39) || (byte >= 0x41 && byte <= 0x46) || (byte >= 0x61 && byte <= 0x66));

const hexValue = (byte: number): number => (byte <= 0x39 ? byte - 0x30 : (byte | 0x20) - 0x61 + 10);

const indexOfBytes = (haystack: Uint8Array, needle: Uint8Array, from: number): number =>
    Buffer.from(haystack.buffer, haystack.byteOffset, haystack.byteLength).indexOf(Buffer.from(needle), from);

/**
 * Liest einen Parameter wie queryGet des Cores.
 *
 * @param query Query-String ohne "?" (bzw. ein Formular-Body).
 * @param key Schluessel.
 * @param destMax Groesse des Zielpuffers im Core (inkl. NUL), z. B. 16 fuer overlay.
 * @returns null, wenn der Core den Schluessel nicht findet.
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
        // Reason: der Core kopiert bis zum ersten NUL - ein %00 kuerzt den Wert.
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

/** Wert oder "" (nicht gesetzt); fuer Schalter wie special/overlay. */
export const coreQueryString = (query: string, key: string, destMax: number): string =>
    coreQueryGet(query, key, destMax)?.value ?? "";
