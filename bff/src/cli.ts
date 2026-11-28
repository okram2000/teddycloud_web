/**
 * Admin CLI for the BFF (runs inside the BFF container, same environment).
 *
 *   bun src/cli.ts create-admin <name>     Create an admin
 *   bun src/cli.ts reset-password <name>   Set password, clear lockout, end sessions
 *   bun src/cli.ts list-users
 *
 * The password comes from BFF_ADMIN_PASSWORD or is read from stdin
 * (first line) - never as an argument, so it doesn't end up in shell history.
 */

import { initDb, closeDb } from "./db/database.ts";
import { usersRepo } from "./db/users-repo.ts";
import { sessionsRepo } from "./db/sessions-repo.ts";
import { hashPassword, passwordPolicyError } from "./lib/passwords.ts";
import { createAdmin } from "./auth/bootstrap.ts";

const readPassword = async (): Promise<string> => {
    const fromEnv = Bun.env.BFF_ADMIN_PASSWORD;
    if (fromEnv !== undefined && fromEnv !== "") return fromEnv;
    process.stderr.write("Password (one line from stdin): ");
    for await (const line of console) {
        return line.replace(/\r$/, "");
    }
    throw new Error("No password on stdin.");
};

const fail = (message: string): never => {
    console.error(`Error: ${message}`);
    process.exit(1);
};

const main = async (): Promise<void> => {
    const [command, name] = process.argv.slice(2);
    initDb();

    switch (command) {
        case "create-admin": {
            if (!name) fail("Missing name: create-admin <name>");
            const user = await createAdmin(name as string, await readPassword()).catch((err: Error) =>
                fail(err.message)
            );
            console.log(`Admin '${user.username}' (id ${user.id}) created.`);
            break;
        }
        case "reset-password": {
            if (!name) fail("Missing name: reset-password <name>");
            const user = usersRepo.findByUsername(name as string) ?? fail(`No user '${name}'.`);
            const password = await readPassword();
            const policy = passwordPolicyError(password);
            if (policy !== null) fail(policy);
            usersRepo.update(user.id, { passwordHash: await hashPassword(password), unlock: true, disabled: false });
            sessionsRepo.removeForUser(user.id);
            console.log(`Password for '${user.username}' set, lockout cleared, sessions ended.`);
            break;
        }
        case "list-users":
            for (const user of usersRepo.list()) {
                console.log(`${user.id}\t${user.username}\t${user.role}${user.disabled ? "\t(disabled)" : ""}`);
            }
            break;
        default:
            fail("Commands: create-admin <name> | reset-password <name> | list-users");
    }
    closeDb();
};

await main();
