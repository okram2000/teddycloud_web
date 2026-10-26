/**
 * Passwort-Hashing mit argon2id (Bun.password, keine Fremdabhaengigkeit).
 *
 * Siehe ADR 0002, Entscheidung 1.
 */

export const MIN_PASSWORD_LENGTH = 10;
export const MAX_PASSWORD_LENGTH = 256;

/**
 * Hasht ein Passwort mit argon2id.
 *
 * @param password Klartext.
 * @returns PHC-String (`$argon2id$...`).
 */
export const hashPassword = (password: string): Promise<string> =>
    Bun.password.hash(password, { algorithm: "argon2id", memoryCost: 19_456, timeCost: 2 });

/**
 * Prueft ein Passwort gegen einen gespeicherten Hash.
 *
 * @returns false auch bei kaputtem Hash - ein Login darf daran nicht crashen.
 */
export const verifyPassword = async (password: string, hash: string): Promise<boolean> => {
    try {
        return await Bun.password.verify(password, hash);
    } catch {
        return false;
    }
};

let dummyHash: Promise<string> | null = null;

/**
 * Prueft gegen einen Wegwerf-Hash.
 *
 * Reason: bei unbekanntem Benutzernamen soll der Login genauso lange dauern wie
 * bei falschem Passwort - sonst verraet die Antwortzeit, welche Namen existieren.
 */
export const burnPasswordCheck = async (password: string): Promise<void> => {
    dummyHash ??= hashPassword("timing-ausgleich-ohne-bedeutung");
    await verifyPassword(password, await dummyHash);
};

/**
 * Prueft die Passwort-Richtlinie.
 *
 * @returns Fehlermeldung oder null, wenn das Passwort reicht.
 */
export const passwordPolicyError = (password: string): string | null => {
    if (password.length < MIN_PASSWORD_LENGTH) {
        return `Das Passwort muss mindestens ${MIN_PASSWORD_LENGTH} Zeichen haben.`;
    }
    if (password.length > MAX_PASSWORD_LENGTH) {
        return `Das Passwort darf hoechstens ${MAX_PASSWORD_LENGTH} Zeichen haben.`;
    }
    return null;
};
