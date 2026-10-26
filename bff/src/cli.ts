/**
 * Verwaltungs-CLI fuer den BFF (laeuft im BFF-Container, gleiche Umgebung).
 *
 *   bun src/cli.ts create-admin <name>     Admin anlegen
 *   bun src/cli.ts reset-password <name>   Passwort setzen, Sperre aufheben, Sessions beenden
 *   bun src/cli.ts list-users
 *
 * Das Passwort kommt aus BFF_ADMIN_PASSWORD oder wird von stdin gelesen
 * (erste Zeile) - nie als Argument, damit es nicht in der Shell-History landet.
 */

import { initDb, closeDb } from "./db/database.ts";
import { usersRepo } from "./db/users-repo.ts";
import { sessionsRepo } from "./db/sessions-repo.ts";
import { hashPassword, passwordPolicyError } from "./lib/passwords.ts";
import { createAdmin } from "./auth/bootstrap.ts";

const readPassword = async (): Promise<string> => {
    const fromEnv = Bun.env.BFF_ADMIN_PASSWORD;
    if (fromEnv !== undefined && fromEnv !== "") return fromEnv;
    process.stderr.write("Passwort (eine Zeile von stdin): ");
    for await (const line of console) {
        return line.replace(/\r$/, "");
    }
    throw new Error("Kein Passwort auf stdin.");
};

const fail = (message: string): never => {
    console.error(`Fehler: ${message}`);
    process.exit(1);
};

const main = async (): Promise<void> => {
    const [command, name] = process.argv.slice(2);
    initDb();

    switch (command) {
        case "create-admin": {
            if (!name) fail("Name fehlt: create-admin <name>");
            const user = await createAdmin(name as string, await readPassword()).catch((err: Error) =>
                fail(err.message)
            );
            console.log(`Admin '${user.username}' (id ${user.id}) angelegt.`);
            break;
        }
        case "reset-password": {
            if (!name) fail("Name fehlt: reset-password <name>");
            const user = usersRepo.findByUsername(name as string) ?? fail(`Keinen Benutzer '${name}'.`);
            const password = await readPassword();
            const policy = passwordPolicyError(password);
            if (policy !== null) fail(policy);
            usersRepo.update(user.id, { passwordHash: await hashPassword(password), unlock: true, disabled: false });
            sessionsRepo.removeForUser(user.id);
            console.log(`Passwort fuer '${user.username}' gesetzt, Sperre aufgehoben, Sitzungen beendet.`);
            break;
        }
        case "list-users":
            for (const user of usersRepo.list()) {
                console.log(`${user.id}\t${user.username}\t${user.role}${user.disabled ? "\t(deaktiviert)" : ""}`);
            }
            break;
        default:
            fail("Befehle: create-admin <name> | reset-password <name> | list-users");
    }
    closeDb();
};

await main();
