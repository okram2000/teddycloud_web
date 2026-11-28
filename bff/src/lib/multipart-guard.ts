/**
 * Reads the file name from a multipart upload before the core sees it
 * (ADR 0003, /api/fileUpload).
 *
 * The core takes the file name from the part's Content-Disposition header and
 * overwrites an existing file without asking. So that a user cannot replace
 * someone else's file, the BFF has to know the name before it forwards even a
 * single byte. It therefore reads only up to the end of the first part header;
 * the rest streams through unbuffered. A second part aborts the stream - the
 * frontend sends a separate request per file.
 */

export class MultipartError extends Error {
    constructor(message: string) {
        super(message);
        this.name = "MultipartError";
    }
}

const encoder = new TextEncoder();

/** Boundary from the Content-Type, or null. */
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
    /** File name from the first part header, unchanged. */
    filename: string;
    /** The complete body (header included) for forwarding to the core. */
    stream: ReadableStream<Uint8Array>;
    /** Reason if the stream was aborted (e.g. a second part), otherwise null. */
    readonly violation: string | null;
}

/**
 * Opens an upload containing exactly one file.
 *
 * @param maxHeaderBytes Upper limit for the first part header.
 * @throws MultipartError on a missing header, a missing file name or a header that is too large.
 *   A second part later causes an error in the returned stream.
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
        if (buffer.length > maxHeaderBytes) throw new MultipartError("Upload header is too large.");
        const { done, value } = await reader.read();
        if (done) throw new MultipartError("Upload without a complete header.");
        buffer = concat(buffer, value);
        end = indexOf(buffer, headerEnd);
    }

    const head = new TextDecoder().decode(buffer.subarray(0, end));
    if (!head.startsWith(`--${boundary}\r\n`)) throw new MultipartError("Upload does not start with the boundary.");
    // Reason: exactly like the core (multipart_get_field, server_helpers.c:304): first
    // occurrence of filename=" up to the next quote. The core truncates to 255
    // bytes - long names are rejected so that both see the same name.
    const start = head.indexOf('filename="');
    const stop = start < 0 ? -1 : head.indexOf('"', start + 10);
    const filename = stop < 0 ? "" : head.slice(start + 10, stop);
    if (filename === "") throw new MultipartError("Upload without a file name.");
    if (encoder.encode(filename).length > 200) throw new MultipartError("File name is too long.");

    // Start of another part; the end of the body is "\r\n--boundary--".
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
                violation = "Only one file per upload.";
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
                violation = "Only one file per upload.";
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
