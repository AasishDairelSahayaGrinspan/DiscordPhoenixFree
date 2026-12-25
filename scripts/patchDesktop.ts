import { createHash } from "node:crypto";
import { createWriteStream, openAsBlob } from "node:fs";
import { chmod, mkdir, mkdtemp, rename, rm, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { parseArgs } from "node:util";

import { desktopFiles, type DesktopPatchOptions, desktopZip } from "../src/desktop/archive.ts";
import {
    type architectures,
    downloadDesktopPackage,
    getDesktopPackage,
    isArchitecture,
    isPlatform,
    type platforms
} from "../src/desktop/download.ts";
import type { Bytes } from "../src/shared/binary.ts";
import { writeArchive } from "./lib/archiveOutput.ts";
import {
    detectHostArchitecture,
    launchMacApp,
    prepareMacAppBundle,
    readInstalledMacAppVersion,
    resolveMacApplicationsInstallPath
} from "./lib/macos.ts";
import { checkOutput } from "./lib/output.ts";
import { createProgressDisplay, trackBytes } from "./lib/progress.ts";

const progress = createProgressDisplay();
const macAppPrefix = "Discord Development.app/";

async function extractDesktop(
    tar: ReadableStream<Bytes>,
    platform: keyof typeof platforms,
    arch: keyof typeof architectures,
    directory: string,
    directAppBundle: boolean,
    options: DesktopPatchOptions
) {
    let extractedApp = false;
    for await (const { name, file, bytes, permissions } of desktopFiles(tar, platform, arch, options)) {
        let relativeName = name;
        if (directAppBundle) {
            if (name === "discord-packaging.json") {
                await file.cancel().catch(() => {});
                continue;
            }
            if (!name.startsWith(macAppPrefix)) {
                await file.cancel().catch(() => {});
                continue;
            }
            relativeName = name.slice(macAppPrefix.length);
            extractedApp = true;
        }
        const parts = relativeName.split("/");
        if (process.platform === "win32" && parts.some(part => /[ .]$/.test(part))) {
            throw new Error(`Invalid Windows file path: ${relativeName}`);
        }
        const destination = join(directory, ...parts);
        await mkdir(dirname(destination), { recursive: true });
        if (bytes) {
            await writeFile(destination, bytes);
        } else {
            await pipeline(file, createWriteStream(destination));
        }
        await chmod(destination, permissions).catch(() => {});
    }
    if (directAppBundle && !extractedApp) {
        throw new Error("The archive did not contain Discord Development.app.");
    }
}

async function writeDesktopDirectory(
    tar: ReadableStream<Bytes>,
    platform: keyof typeof platforms,
    arch: keyof typeof architectures,
    destination: string,
    force: boolean,
    directAppBundle: boolean,
    signMacApp: boolean,
    verifyDigest: () => void,
    options: DesktopPatchOptions
) {
    const parent = dirname(destination);
    await mkdir(parent, { recursive: true });
    const stagingDirectory = await mkdtemp(join(parent, ".discord-phoenix-"));
    const staging = join(stagingDirectory, directAppBundle ? "Discord Development.app" : "app");
    const backup = join(stagingDirectory, "previous");
    let keepBackup = false;
    try {
        await extractDesktop(tar, platform, arch, staging, directAppBundle, options);
        verifyDigest();
        if (signMacApp) {
            const appBundle = directAppBundle ? staging : join(staging, "Discord Development.app");
            await prepareMacAppBundle(appBundle, status => progress.message(status));
        }
        const replacing = checkOutput(destination, force, "directory");
        if (replacing) {
            await rename(destination, backup);
        }
        try {
            await rename(staging, destination);
        } catch (error) {
            if (replacing) {
                try {
                    await rename(backup, destination);
                } catch (restoreError) {
                    keepBackup = true;
                    throw new Error(`Could not replace or restore ${destination}. Previous output is at ${backup}.`, {
                        cause: new AggregateError([error, restoreError])
                    });
                }
            }
            throw error;
        }
    } finally {
        if (!keepBackup) {
            await rm(stagingDirectory, { recursive: true, force: true });
        }
    }
}

function parseSha256(value: string) {
    if (/^[a-f0-9]{64}$/i.test(value)) {
        return value.toLowerCase();
    }
    const sri = /^sha256-([A-Za-z0-9+/]+={0,2})$/.exec(value);
    if (sri) {
        const digest = Buffer.from(sri[1], "base64");
        if (digest.length === 32) {
            return digest.toString("hex");
        }
    }
    throw new Error("--sha256 must be a 64-character hex digest or a sha256-<base64> SRI hash.");
}

async function openLocalArchive(input: string, sha256?: string) {
    const path = resolve(input);
    const info = await stat(path).catch(() => undefined);
    if (!info?.isFile()) {
        throw new Error(`Input archive not found: ${input}`);
    }
    const archive = await openAsBlob(path);
    return {
        body: archive.stream() as ReadableStream<Bytes>,
        sha256,
        size: archive.size
    };
}

async function main() {
    const { values } = parseArgs({
        options: {
            platform: { type: "string" },
            architecture: { type: "string", default: detectHostArchitecture() },
            input: { type: "string" },
            sha256: { type: "string" },
            output: { type: "string" },
            force: { type: "boolean", short: "f", default: false },
            open: { type: "boolean", short: "o", default: false },
            check: { type: "boolean", default: false },
            compress: { type: "boolean", default: false },
            "no-experiments": { type: "boolean" },
            "no-install": { type: "boolean", default: false },
            "no-sign": { type: "boolean", default: false },
            help: { type: "boolean", short: "h" }
        }
    });
    if (values.help) {
        console.log(
            `
Usage: node scripts/patchDesktop.ts [options]

Options:
  --input FILE.distro          Patch a local full.distro archive offline
  --sha256 HASH                Verify --input with a hex digest or sha256-<base64> SRI hash
  --platform linux|osx|win     Target platform (defaults to host OS)
  --architecture x64|arm64     Target architecture (Rosetta-aware on macOS)
  --output PATH                Output directory, .app bundle, or FILE.zip
  --force, -f                  Overwrite an existing output file, app bundle, or directory
  --open, -o                   Launch Discord Development.app after installing (macOS)
  --check                      Check whether the latest Phoenix build is already installed (macOS)
  --compress                   Deflate-compress entries when writing a .zip (slower)
  --no-experiments             Skip enabling Experiments in Settings
  --no-install                 On macOS, extract to a local folder instead of /Applications
  --no-sign                    On macOS, skip automatic entitlement sanitization and ad-hoc signing`.trim()
        );
        return;
    }

    const hostPlatforms: Record<string, string> = { darwin: "osx", win32: "win", linux: "linux" };
    const platform = values.platform ?? hostPlatforms[process.platform];
    const arch = values.architecture;
    if (!isPlatform(platform) || !isArchitecture(arch)) {
        throw new Error("Choose --platform linux|osx|win and --architecture x64|arm64.");
    }

    if (values.input === "") {
        throw new Error("--input cannot be empty");
    }
    if (values.output === "") {
        throw new Error("--output cannot be empty");
    }
    if (values.sha256 === "") {
        throw new Error("--sha256 cannot be empty");
    }
    if (values.sha256 && !values.input) {
        throw new Error("--sha256 cannot be used without --input");
    }

    const expectedSha256 = values.sha256 ? parseSha256(values.sha256) : undefined;
    const input = values.input;
    const isMacHostTarget = process.platform === "darwin" && platform === "osx";
    let output = values.output;
    let desktopPackage;

    if (output === undefined) {
        if (isMacHostTarget && !values["no-install"]) {
            output = await resolveMacApplicationsInstallPath("Discord Development.app");
        } else if (input) {
            output = `discord-phoenix-${platform}-${arch}`;
        } else {
            progress.message(`Looking up the latest Phoenix desktop build for ${platform} ${arch}…`);
            desktopPackage = await getDesktopPackage(platform, arch);
            output = basename(desktopPackage.filename, ".zip");
        }
    }

    const destination = resolve(output);
    const zip = output.toLowerCase().endsWith(".zip");
    const directAppBundle = platform === "osx" && !zip && destination.endsWith(".app");
    const signMacApp = isMacHostTarget && !zip && !values["no-sign"];

    if (isMacHostTarget && directAppBundle && !input) {
        desktopPackage = await getDesktopPackage(platform, arch);
        const installed = await readInstalledMacAppVersion(destination);
        if (values.check) {
            if (installed === desktopPackage.version) {
                console.log(`Discord Development ${desktopPackage.version} is up to date at ${destination}.`);
            } else if (installed) {
                console.log(
                    `Update available at ${destination}: installed ${installed}, latest ${desktopPackage.version}.`
                );
            } else {
                console.log(
                    `Discord Development is not installed at ${destination}. Latest version: ${desktopPackage.version}.`
                );
            }
            return;
        }
        if (installed === desktopPackage.version && !values.force) {
            console.log(
                `Discord Development ${desktopPackage.version} is already up to date at ${destination} (use --force to reinstall).`
            );
            if (values.open) {
                await launchMacApp(destination);
            }
            return;
        }
    }

    checkOutput(destination, values.force, zip ? "file" : "directory");

    const startedAt = performance.now();
    progress.message(
        input
            ? `Patching the existing build for ${platform} ${arch}…`
            : `Downloading and streaming Phoenix for ${platform} ${arch}…`
    );
    const { body, sha256, size } = input
        ? await openLocalArchive(input, expectedSha256)
        : await downloadDesktopPackage(desktopPackage ?? (await getDesktopPackage(platform, arch)));

    const hash = createHash("sha256");
    let compressedCompleted = 0;
    let activeStatus = input ? "Reading and patching the build…" : "Downloading and patching the build…";

    const checked = (body as ReadableStream<Bytes>).pipeThrough(
        trackBytes(
            completed => {
                compressedCompleted = completed;
                progress.update({ status: activeStatus, completed, total: size });
            },
            chunk => hash.update(chunk)
        )
    );
    const tarStream = checked.pipeThrough(
        new DecompressionStream("brotli" as CompressionFormat)
    ) as ReadableStream<Bytes>;

    const verifyDigest = () => {
        if (!sha256) {
            return;
        }
        progress.message("Verifying SHA-256…");
        if (hash.digest("hex") !== sha256) {
            throw new Error(
                input
                    ? "The input archive does not match the expected SHA-256 digest."
                    : "The downloaded package does not match Discord's SHA-256 digest."
            );
        }
    };

    const options: DesktopPatchOptions = {
        experiments: !values["no-experiments"],
        onProgress({ status }) {
            activeStatus = status;
            progress.update({ status, completed: compressedCompleted, total: size });
        },
        onWarning(message) {
            progress.clear();
            console.warn(message);
        }
    };

    if (zip) {
        const archive = await desktopZip(tarStream, platform, arch, { ...options, compress: values.compress });
        verifyDigest();
        const writeStatus = "Writing the ZIP";
        progress.message(writeStatus);
        await writeArchive(archive, destination, values.force, writeStatus, progress.update);
    } else {
        await writeDesktopDirectory(
            tarStream,
            platform,
            arch,
            destination,
            values.force,
            directAppBundle,
            signMacApp,
            verifyDigest,
            options
        );
    }

    const elapsed = ((performance.now() - startedAt) / 1000).toFixed(1);
    progress.update({ status: `Desktop patch complete (${elapsed}s)`, completed: 1, total: 1 });
    progress.finish();

    if (platform === "osx" && !signMacApp) {
        console.warn("Patching invalidates Discord's code signature. Re-sign and clear quarantine on macOS:");
        console.warn(
            `  codesign --force --deep --sign - "${directAppBundle ? destination : join(destination, "Discord Development.app")}"`
        );
        console.warn(
            `  xattr -dr com.apple.quarantine "${directAppBundle ? destination : join(destination, "Discord Development.app")}"`
        );
    }

    console.log(destination);

    if (values.open && isMacHostTarget && !zip) {
        const appToOpen = directAppBundle ? destination : join(destination, "Discord Development.app");
        await launchMacApp(appToOpen);
    }
}

main().catch(error => {
    progress.clear();
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
});
