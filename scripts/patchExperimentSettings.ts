import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";

import { patchExperimentSettings } from "../src/desktop/experiments/settings.ts";
import { isAppImage, patchAppImage } from "./lib/appImage.ts";
import { checkOutput, publishFile } from "./lib/output.ts";

async function main() {
    const { values, positionals } = parseArgs({
        allowPositionals: true,
        options: {
            force: { type: "boolean", short: "f", default: false },
            help: { type: "boolean", short: "h" }
        }
    });
    const [input, output] = positionals;
    if (values.help) {
        console.log("Usage: node scripts/patchExperimentSettings.ts [--force|-f] INPUT OUTPUT");
        console.log("--force, -f  Overwrite an existing output file");
        console.log(
            "Accepts x64 and ARM64 Phoenix executables for Linux, Windows, and macOS, or a Linux AppImage. AppImages require squashfs-tools."
        );
        return;
    }
    if (!input || !output || positionals.length !== 2) {
        throw new Error("Specify an input and an output path. Use --help for details.");
    }

    const destination = resolve(output);
    checkOutput(destination, values.force);
    const mode = (await stat(input)).mode & 0o777;
    const bytes = await readFile(input);
    const stagingDirectory = await mkdtemp(join(dirname(destination), ".phoenix-experiments-"));
    try {
        const staging = join(stagingDirectory, "discord-phoenix");
        if (isAppImage(bytes)) {
            await patchAppImage(bytes, staging, mode);
        } else {
            patchExperimentSettings(bytes);
            await writeFile(staging, bytes, { mode });
        }
        await publishFile(staging, destination, values.force);
    } finally {
        await rm(stagingDirectory, { recursive: true, force: true });
    }
    console.log(destination);
}

main().catch(error => {
    if (error.code === "ENOENT" && (error.path === "unsquashfs" || error.path === "mksquashfs")) {
        console.error("Patching an AppImage requires unsquashfs and mksquashfs from squashfs-tools.");
    } else {
        console.error(error.message);
    }
    process.exitCode = 1;
});
