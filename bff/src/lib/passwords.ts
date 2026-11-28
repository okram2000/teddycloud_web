/**
 * Password hashing with argon2id (Bun.password, no third-party dependency).
 *
 * See ADR 0002, decision 1.
 */

export const MIN_PASSWORD_LENGTH = 10;
export const MAX_PASSWORD_LENGTH = 256;

/**
 * Hashes a password with argon2id.
 *
 * @param password Plain text.
 * @returns PHC string (`$argon2id$...`).
 */
export const hashPassword = (password: string): Promise<string> =>
    Bun.password.hash(password, { algorithm: "argon2id", memoryCost: 19_456, timeCost: 2 });

/**
 * Verifies a password against a stored hash.
 *
 * @returns false also for a broken hash - a login must not crash on it.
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
 * Verifies against a throwaway hash.
 *
 * Reason: with an unknown username the login should take as long as with a
 * wrong password - otherwise the response time reveals which names exist.
 */
export const burnPasswordCheck = async (password: string): Promise<void> => {
    dummyHash ??= hashPassword("timing-equalizer-without-meaning");
    await verifyPassword(password, await dummyHash);
};

/**
 * Checks the password policy.
 *
 * @returns Error message, or null if the password is acceptable.
 */
export const passwordPolicyError = (password: string): string | null => {
    if (password.length < MIN_PASSWORD_LENGTH) {
        return `The password must be at least ${MIN_PASSWORD_LENGTH} characters long.`;
    }
    if (password.length > MAX_PASSWORD_LENGTH) {
        return `The password must be at most ${MAX_PASSWORD_LENGTH} characters long.`;
    }
    return null;
};
