import { execFile as execFileCb, execFileSync } from "node:child_process";
import { constants } from "node:fs";
import { access, mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const execFile = promisify(execFileCb);

const restrictedEntitlementKeys = new Set([
    "com.apple.application-identifier",
    "com.apple.developer.team-identifier",
    "com.apple.developer.associated-domains",
    "com.apple.developer.usernotifications.communication",
    "keychain-access-groups",
    "aps-environment",
    "beta-reports-active"
]);

const requiredMainSafeEntitlements: Record<string, boolean> = {
    "com.apple.security.device.audio-input": true,
    "com.apple.security.device.camera": true,
    "com.apple.security.network.client": true,
    "com.apple.security.cs.disable-library-validation": true,
    "com.apple.security.cs.allow-jit": true,
    "com.apple.security.cs.allow-unsigned-executable-memory": true
};

export function detectHostArchitecture(): string {
    if (process.platform !== "darwin" || process.arch !== "x64") {
        return process.arch;
    }
    try {
        const arm64 = execFileSync("/usr/sbin/sysctl", ["-in", "hw.optional.arm64"], { encoding: "utf8" }).trim();
        if (arm64 === "1") {
            return "arm64";
        }
    } catch {
        // Fall back to process.arch if sysctl is unavailable.
    }
    return process.arch;
}

export async function readInstalledMacAppVersion(appPath: string): Promise<string | undefined> {
    try {
        const { stdout } = await execFile(
            "/usr/bin/plutil",
            ["-extract", "CFBundleShortVersionString", "raw", "-o", "-", join(appPath, "Contents", "Info.plist")],
            { encoding: "utf8" }
        );
        const version = stdout.trim();
        return version || undefined;
    } catch {
        return undefined;
    }
}

export async function resolveMacApplicationsInstallPath(appName = "Discord Development.app"): Promise<string> {
    try {
        await access("/Applications", constants.W_OK);
        return join("/Applications", appName);
    } catch {
        const userApps = join(homedir(), "Applications");
        await mkdir(userApps, { recursive: true });
        return join(userApps, appName);
    }
}

export function isRestrictedMacEntitlement(key: string): boolean {
    return (
        restrictedEntitlementKeys.has(key) ||
        key.startsWith("com.apple.developer.") ||
        key.startsWith("com.apple.private.")
    );
}

export function sanitizeMacEntitlements(
    existing: Record<string, unknown>,
    ensureMainDefaults: boolean
): Record<string, unknown> {
    const sanitized: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(existing)) {
        if (!isRestrictedMacEntitlement(key)) {
            sanitized[key] = value;
        }
    }
    if (ensureMainDefaults) {
        Object.assign(sanitized, requiredMainSafeEntitlements);
    }
    return sanitized;
}

async function readMacEntitlements(targetPath: string, tempDir: string): Promise<Record<string, unknown>> {
    try {
        const { stdout } = await execFile("/usr/bin/codesign", ["-d", "--entitlements", "-", "--xml", targetPath], {
            encoding: "utf8",
            maxBuffer: 4 * 1024 * 1024
        });
        if (!stdout.trim()) {
            return {};
        }
        const xmlPath = join(tempDir, "read-entitlements.plist");
        await writeFile(xmlPath, stdout, "utf8");
        const { stdout: json } = await execFile("/usr/bin/plutil", ["-convert", "json", "-o", "-", xmlPath], {
            encoding: "utf8"
        });
        const parsed = JSON.parse(json) as unknown;
        return parsed && typeof parsed === "object" && !Array.isArray(parsed)
            ? (parsed as Record<string, unknown>)
            : {};
    } catch {
        return {};
    }
}

async function writePlist(entitlements: Record<string, unknown>, plistPath: string): Promise<void> {
    await writeFile(plistPath, JSON.stringify(entitlements), "utf8");
    await execFile("/usr/bin/plutil", ["-convert", "xml1", plistPath]);
}

async function stripQuarantine(targetPath: string): Promise<void> {
    await execFile("/usr/bin/xattr", ["-dr", "com.apple.quarantine", targetPath]).catch(() => {});
}

async function verifyCodeSignDeep(appPath: string): Promise<boolean> {
    try {
        await execFile("/usr/bin/codesign", ["--verify", "--deep", "--strict", appPath]);
        return true;
    } catch {
        return false;
    }
}

async function collectNestedSignTargets(contentsPath: string) {
    const dylibs: string[] = [];
    const frameworks: string[] = [];
    const helperApps: string[] = [];

    async function walk(directory: string) {
        const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
        for (const entry of entries) {
            const fullPath = join(directory, entry.name);
            const lower = entry.name.toLowerCase();
            if (lower.endsWith(".dylib")) {
                dylibs.push(fullPath);
            } else if (entry.isDirectory()) {
                if (lower.endsWith(".framework")) {
                    frameworks.push(fullPath);
                    await walk(fullPath);
                } else if (lower.endsWith(".app")) {
                    helperApps.push(fullPath);
                    await walk(fullPath);
                } else {
                    await walk(fullPath);
                }
            }
        }
    }

    await walk(contentsPath);
    const deepestFirst = (a: string, b: string) => b.split("/").length - a.split("/").length;
    dylibs.sort(deepestFirst);
    frameworks.sort(deepestFirst);
    helperApps.sort(deepestFirst);
    return { dylibs, frameworks, helperApps };
}

async function resignNestedComponents(appPath: string, tempDir: string): Promise<void> {
    const { dylibs, frameworks, helperApps } = await collectNestedSignTargets(join(appPath, "Contents"));
    for (const dylib of dylibs) {
        await execFile("/usr/bin/codesign", ["--force", "--sign", "-", dylib]);
    }
    for (const framework of frameworks) {
        await execFile("/usr/bin/codesign", ["--force", "--sign", "-", framework]);
    }
    for (const [index, helper] of helperApps.entries()) {
        await rm(join(helper, "Contents", "embedded.provisionprofile"), { force: true });
        const existing = await readMacEntitlements(helper, tempDir);
        const safe = sanitizeMacEntitlements(existing, false);
        if (Object.keys(safe).length > 0) {
            const plistPath = join(tempDir, `helper-${index}.plist`);
            await writePlist(safe, plistPath);
            await execFile("/usr/bin/codesign", ["--force", "--sign", "-", "--entitlements", plistPath, helper]);
        } else {
            await execFile("/usr/bin/codesign", ["--force", "--sign", "-", helper]);
        }
    }
}

export async function prepareMacAppBundle(appPath: string, onStatus?: (status: string) => void): Promise<void> {
    const tempDir = await mkdtemp(join(tmpdir(), "phoenix-sign-"));
    try {
        onStatus?.("Sanitizing macOS entitlements…");
        const original = await readMacEntitlements(appPath, tempDir);
        const sanitized = sanitizeMacEntitlements(original, true);

        await rm(join(appPath, "Contents", "embedded.provisionprofile"), { force: true });
        await rm(join(appPath, "Contents", "CodeResources"), { force: true });
        await stripQuarantine(appPath);

        const entitlementsPath = join(tempDir, "entitlements.plist");
        await writePlist(sanitized, entitlementsPath);

        onStatus?.("Ad-hoc signing Discord Development.app…");
        await execFile("/usr/bin/codesign", ["--force", "--sign", "-", "--entitlements", entitlementsPath, appPath]);

        onStatus?.("Verifying macOS code signature…");
        if (!(await verifyCodeSignDeep(appPath))) {
            onStatus?.("Re-signing nested macOS frameworks & helpers…");
            await resignNestedComponents(appPath, tempDir);
            await execFile("/usr/bin/codesign", [
                "--force",
                "--sign",
                "-",
                "--entitlements",
                entitlementsPath,
                appPath
            ]);
            if (!(await verifyCodeSignDeep(appPath))) {
                throw new Error(`Code signature verification failed for ${appPath}.`);
            }
        }

        await stripQuarantine(appPath);
    } finally {
        await rm(tempDir, { recursive: true, force: true });
    }
}

export async function launchMacApp(appPath: string): Promise<void> {
    await execFile("/usr/bin/open", [appPath]);
}
