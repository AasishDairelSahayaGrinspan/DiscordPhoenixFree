import { execFile } from "node:child_process";
import { open, readFile, realpath, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";

import { patchExperimentSettings } from "../../src/desktop/experiments/settings.ts";
import { readElf } from "../../src/native/elf.ts";

const run = promisify(execFile);
const squashfsCompressors = new Map([
    [1, "gzip"],
    [3, "lzo"],
    [4, "xz"],
    [5, "lz4"],
    [6, "zstd"]
]);
const squashfsSuperblockSize = 96;

export function isAppImage(bytes: Buffer) {
    return bytes.toString("ascii", 0, 4) === "\x7fELF" && bytes[8] === 0x41 && bytes[9] === 0x49;
}

export async function patchAppImage(bytes: Buffer<ArrayBuffer>, output: string, mode: number) {
    const elf = readElf(bytes);
    if (bytes[10] !== 2 || !elf.is64Bit || (elf.machine !== 0x3e && elf.machine !== 0xb7)) {
        throw new Error("Expected an x64 or ARM64 Linux Type 2 AppImage.");
    }

    const payload = elf.sectionTableEnd;
    if (
        payload > bytes.length - squashfsSuperblockSize ||
        bytes.toString("ascii", payload, payload + 4) !== "hsqs" ||
        bytes.readUInt16LE(payload + 28) !== 4
    ) {
        throw new Error("Could not find the AppImage's SquashFS payload.");
    }
    const compressor = squashfsCompressors.get(bytes.readUInt16LE(payload + 20));
    if (!compressor) {
        throw new Error("Unsupported AppImage SquashFS compression.");
    }

    const directory = dirname(output);
    const offset = String(payload);
    const snapshot = join(directory, "input.AppImage");
    const app = join(directory, "app");
    await writeFile(snapshot, bytes);
    await run("unsquashfs", ["-offset", offset, "-processors", "4", "-no-progress", "-d", app, snapshot]);

    const host = join(await realpath(app), "usr", "bin", "discord-phoenix");
    if ((await realpath(host)) !== host || !(await stat(host)).isFile()) {
        throw new Error("Expected a regular usr/bin/discord-phoenix inside the AppImage.");
    }
    const executable = await readFile(host);
    patchExperimentSettings(executable);
    await writeFile(host, executable);

    await run("mksquashfs", [
        app,
        output,
        "-offset",
        offset,
        "-comp",
        compressor,
        "-b",
        String(bytes.readUInt32LE(payload + 12)),
        "-noappend",
        "-all-root",
        "-processors",
        "4",
        "-no-progress"
    ]);

    // mksquashfs reserves the space before the payload. Restore the original ELF runtime there.
    const image = await open(output, "r+");
    try {
        await image.writeFile(bytes.subarray(0, payload));
        await image.chmod(mode);
    } finally {
        await image.close();
    }
}
