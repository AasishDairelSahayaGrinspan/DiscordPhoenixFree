import { type Bytes, view } from "../shared/binary.ts";
import { readElf, unwindFunctionLookup } from "./elf.ts";
import { readMachO } from "./macho.ts";
import { readPe } from "./pe.ts";

export type MappedSection = { address: number; bytes: Bytes };
export type CodeRange = { start: number; end: number };
export type Reference = { start: number; end: number; target: number };
export type FunctionRangeLookup = (reference: CodeRange, patchSize?: number) => CodeRange;

export function readNativeImage(bytes: Bytes) {
    if (bytes[0] === 0x4d && bytes[1] === 0x5a) {
        return { format: "PE" as const, image: readPe(bytes), text: ".text", constants: ".rdata" };
    }
    if (bytes.length >= 4 && view(bytes).getUint32(0, true) === 0xfeedfacf) {
        return {
            format: "Mach-O" as const,
            image: readMachO(bytes),
            text: "__TEXT,__text",
            constants: "__TEXT,__const"
        };
    }
    return { format: "ELF" as const, image: readElf(bytes), text: ".text", constants: ".rodata" };
}

export type OpenedNativeImage = ReturnType<typeof openNativeImage>;

export function openNativeImage(bytes: Bytes) {
    const parsed = readNativeImage(bytes);
    const code = parsed.image.section(parsed.text, true);
    const rodata = parsed.image.section(parsed.constants);
    let cachedFindRange: FunctionRangeLookup | undefined;

    function getFindRange(): FunctionRangeLookup {
        if (!cachedFindRange) {
            cachedFindRange =
                parsed.format === "ELF" ? unwindFunctionLookup(parsed.image, code) : parsed.image.functionLookup(code);
        }
        return cachedFindRange;
    }

    return {
        ...parsed,
        code,
        rodata,
        byteLength: bytes.byteLength,
        byteOffset: bytes.byteOffset,
        getFindRange
    };
}
