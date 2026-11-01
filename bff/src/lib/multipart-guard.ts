/**
 * Liest aus einem multipart-Upload den Dateinamen, bevor der Core ihn sieht
 * (ADR 0003, /api/fileUpload).
 *
 * Der Core nimmt den Dateinamen aus dem Content-Disposition-Kopf des Teils und
 * ueberschreibt eine vorhandene Datei ohne Rueckfrage. Damit ein Benutzer keine
 * fremde Datei ersetzen kann, muss der BFF den Namen kennen, bevor er auch nur
 * ein Byte weiterreicht. Gelesen wird deshalb nur bis zum Ende des ersten
 * Teilkopfs; der Rest fliesst ungepuffert durch. Ein zweiter Teil bricht den
 * Strom ab - das Frontend schickt je Datei eine eigene Anfrage.
 */

export class MultipartError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "MultipartError";
    }
}

const encoder = new TextEncoder();

/** Boundary aus dem Content-Type oder null. */
export const boundaryOf = (contentType: string | undefined): string | null => {
    const match = /^multipart\/form-data;.*\bboundary=(?:"([^"]+)"|([^;\s]+))/i.exec(contentType ?? "");
    return match?.[1] ?? match?.[2] ?? null;
};

const concat = (a: Uint8Array, b: Uint8Array): Uint8Array => {
    const out = new Uint8Array(a.length + b.length);
    out.set(a);
    out.set(b, a.length);
    return out;
};

const indexOf = (haystack: Uint8Array, needle: Uint8Array): number => Buffer.from(haystack).indexOf(Buffer.from(needle));

export interface SingleFilePart {
    /** Dateiname aus dem ersten Teilkopf, unveraendert. */
    filename: string;
    /** Der komplette Body (Kopf eingeschlossen) zum Weiterreichen an den Core. */
    stream: ReadableStream<Uint8Array>;
    /** Grund, falls der Strom abgebrochen wurde (z. B. zweiter Teil), sonst null. */
    readonly violation: string | null;
}

/**
 * Oeffnet einen Upload mit genau einer Datei.
 *
 * @param maxHeaderBytes Obergrenze fuer den ersten Teilkopf.
 * @throws MultipartError bei fehlendem Kopf, fehlendem Dateinamen oder Kopf zu gross.
 *   Ein zweiter Teil fuehrt spaeter zu einem Fehler im zurueckgegebenen Strom.
 */
export const openSingleFilePart = async (
    body: ReadableStream<Uint8Array>,
    boundary: string,
    maxHeaderBytes = 16 * 1024
): Promise<SingleFilePart> => {
    const reader = body.getReader();
    const headerEnd = encoder.encode("\r\n\r\n");
    let buffer: Uint8Array = new Uint8Array(0);
    let end = -1;
    while (end < 0) {
        if (buffer.length > maxHeaderBytes) throw new MultipartError("Kopf des Uploads ist zu gross.");
        const { done, value } = await reader.read();
        if (done) throw new MultipartError("Upload ohne vollstaendigen Kopf.");
        buffer = concat(buffer, value);
        end = indexOf(buffer, headerEnd);
    }

    const head = new TextDecoder().decode(buffer.subarray(0, end));
    if (!head.startsWith(`--${boundary}\r\n`)) throw new MultipartError("Upload beginnt nicht mit der Boundary.");
    // Reason: genau wie der Core (multipart_get_field, server_helpers.c:304): erstes
    // Vorkommen von filename=" bis zum naechsten Anfuehrungszeichen. Der Core kuerzt
    // auf 255 Bytes - lange Namen werden abgelehnt, damit beide denselben Namen sehen.
    const start = head.indexOf('filename="');
    const stop = start < 0 ? -1 : head.indexOf('"', start + 10);
    const filename = stop < 0 ? "" : head.slice(start + 10, stop);
    if (filename === "") throw new MultipartError("Upload ohne Dateinamen.");
    if (encoder.encode(filename).length > 200) throw new MultipartError("Dateiname ist zu lang.");

    // Beginn eines weiteren Teils; das Ende des Bodys ist "\r\n--boundary--".
    const nextPart = encoder.encode(`\r\n--${boundary}\r\n`);
    let carry: Uint8Array = new Uint8Array(0);
    let violation: string | null = null;
    const secondPart = (chunk: Uint8Array): boolean => {
        const window = concat(carry, chunk);
        carry = window.subarray(Math.max(0, window.length - (nextPart.length - 1)));
        return indexOf(window, nextPart) >= 0;
    };

    const first = buffer;
    const stream = new ReadableStream<Uint8Array>({
        start(controller) {
            if (secondPart(first.subarray(end + headerEnd.length))) {
                violation = "Nur eine Datei je Upload.";
                controller.error(new MultipartError(violation));
                void reader.cancel();
                return;
            }
            controller.enqueue(first);
        },
        async pull(controller) {
            const { done, value } = await reader.read();
            if (done) {
                controller.close();
                return;
            }
            if (secondPart(value)) {
                violation = "Nur eine Datei je Upload.";
                controller.error(new MultipartError(violation));
                await reader.cancel();
                return;
            }
            controller.enqueue(value);
        },
        cancel(reason) {
            return reader.cancel(reason);
        },
    });
    return {
        filename,
        stream,
        get violation() {
            return violation;
        },
    };
};
