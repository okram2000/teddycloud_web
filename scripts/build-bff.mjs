// Build for deployments that serve the bundle separately from the TeddyCloud core
// (e.g. the Caddy setup in bff/examples/): runs the regular `npm run build` and then
// writes dist/web_version.json the way the core's `make web` target does.
//
// Background: `npm run build` only copies the stub public/web_version.json (empty
// web_gitSha). The core Makefile overwrites it with the git data of the web checkout,
// and the GUI's version check (src/hooks/useWebVersionMismatchCheck.tsx) compares that
// web_gitSha with the core's compiled-in `internal.version_web.git_sha`. A bundle
// built from this fork never has the SHA the core was compiled with, so the check
// itself has to be switched off in the core with the setting
// `frontend.ignore_web_version_mismatch=true` (see bff/README.md). The file written
// here still matters: index.html uses web_gitSha to reload the page after an update.
//
// Usage: node scripts/build-bff.mjs [--skip-build]
//   --skip-build  only (re)write dist/web_version.json for an existing dist/
// Like the Makefile, the WEB_GIT_* environment variables are used when git is not
// available (e.g. a build from a source archive).

import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const rootDir = process.cwd();
const distDir = path.join(rootDir, "dist");
const skipBuild = process.argv.includes("--skip-build");

/** Runs git in the repo root; returns the trimmed output or null on failure. */
const git = (...args) => {
    try {
        return execFileSync("git", args, {
            cwd: rootDir,
            encoding: "utf8",
            stdio: ["ignore", "pipe", "ignore"],
        }).trim();
    } catch {
        return null;
    }
};

/** Collects the same web_* fields as the core Makefile (`web_gitSha` etc.). */
const collectWebVersion = () => {
    const env = process.env;
    // Reason: mirrors `git diff --quiet && echo 0 || echo $(WEB_GIT_DIRTY)` in the Makefile.
    const clean = spawnSync("git", ["diff", "--quiet"], { cwd: rootDir }).status === 0;
    const web_gitDirty = clean ? "0" : (env.WEB_GIT_DIRTY ?? "1");
    const web_gitDateTime = git("log", "-1", "--format=%ai") ?? env.WEB_GIT_BUILD_TIME ?? "unknown";
    const web_gitShortSha =
        git("rev-parse", "--short", "HEAD") ?? env.WEB_GIT_SHORT_SHA ?? "unknown";
    const web_gitSha = git("rev-parse", "HEAD") ?? env.WEB_GIT_SHA ?? "unknown";
    const web_gitTag =
        git("describe", "--tags", "--exact-match", web_gitSha) ?? env.WEB_GIT_TAG ?? "unknown";
    const web_gitTagPrefix = web_gitTag.split("_")[0];
    const web_version =
        web_gitTagPrefix === "tcw" ? web_gitTag.split(`${web_gitTagPrefix}_`).join("") : "vX.X.X";

    return {
        web_gitDirty,
        web_gitDateTime,
        web_gitShortSha,
        web_gitSha,
        web_gitTag,
        web_gitTagPrefix,
        web_version,
        _eof: "",
    };
};

if (!skipBuild) {
    const npm = process.platform === "win32" ? "npm.cmd" : "npm";
    const result = spawnSync(npm, ["run", "build"], { cwd: rootDir, stdio: "inherit" });
    if (result.status !== 0) {
        process.exit(result.status ?? 1);
    }
}

if (!fs.existsSync(path.join(distDir, "index.html"))) {
    console.error("dist/index.html not found - run the build first.");
    process.exit(1);
}

const webVersion = collectWebVersion();
const target = path.join(distDir, "web_version.json");
fs.writeFileSync(target, JSON.stringify(webVersion, null, 2) + "\n");
console.log(`Wrote ${path.relative(rootDir, target)}:`);
console.log(JSON.stringify(webVersion, null, 2));
