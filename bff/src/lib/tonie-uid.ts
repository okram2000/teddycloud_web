/**
 * Umgang mit Tonie-Kennungen.
 *
 * Der Core identifiziert eine Figur ueber die **RUID**: 16 Hex-Zeichen, klein
 * geschrieben (src/src/handler_api.c:2872). Sie ergibt sich aus Verzeichnisname
 * (erste 8 Zeichen) und Dateiname (letzte 8) unter data/content/default/.
 * Daneben liefert der Core eine menschenlesbare `uid` in Doppelpunkt-Notation -
 * die ist nur Anzeige, nie Schluessel.
 *
 * Der BFF speichert ausschliesslich die RUID.
 */

import { z } from "zod";
import { coreClient } from "./core-client.ts";
import { badRequest, notFound } from "./http-errors.ts";

const RUID_PATTERN = /^[0-9a-f]{16}$/;

/**
 * Bringt eine Kennung auf die kanonische Form.
 *
 * Akzeptiert `E0:04:03:50:...`-Schreibweise nicht - die ist nicht eindeutig
 * rueckwaerts abbildbar, ohne die Byte-Umkehr des Cores nachzubauen. Wer die
 * Anzeigeform hat, nimmt die `ruid` aus demselben Datensatz.
 *
 * @param raw Eingabe aus Pfad oder Body.
 * @returns Kleingeschriebene RUID.
 * @throws badRequest bei ungueltigem Format.
 */
export const normalizeRuid = (raw: string): string => {
    const candidate = raw.trim().toLowerCase();
    if (!RUID_PATTERN.test(candidate)) {
        throw badRequest(`'${raw}' ist keine gueltige Tonie-RUID (16 Hex-Zeichen erwartet).`);
    }
    return candidate;
};

export const ruidSchema = z
    .string()
    .transform((value) => value.trim().toLowerCase())
    .refine((value) => RUID_PATTERN.test(value), { message: "RUID muss aus 16 Hex-Zeichen bestehen" });

/**
 * Prueft gegen den Core, ob es die Figur wirklich gibt.
 *
 * Bewusst *nicht* gecacht: der Tag-Index aendert sich, sobald eine Figur auf die
 * Box gelegt wird, und ein falsch positiver Treffer waere schlimmer als ein
 * zusaetzlicher HTTP-Call.
 *
 * @param ruid Kanonische RUID.
 * @throws notFound wenn der Core die Figur nicht kennt.
 * @throws CoreError wenn der Core nicht erreichbar ist (=> 502).
 */
export const assertTonieExists = async (ruid: string): Promise<void> => {
    const tags = await coreClient.getTagIndex();
    const known = tags.some((tag) => (tag.ruid ?? "").toLowerCase() === ruid);
    if (!known) {
        throw notFound(`Der Core kennt keine Figur mit der RUID '${ruid}'.`);
    }
};
