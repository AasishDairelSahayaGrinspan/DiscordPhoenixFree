import { type Bytes, byteSequenceOffsets, text, utf8, view } from "../shared/binary.ts";
import { relativeRelocations } from "./elf-relocations.ts";
import type { readElf } from "./elf.ts";
import {
    type CodeRange,
    type MappedSection,
    type OpenedNativeImage,
    openNativeImage,
    type Reference
} from "./image.ts";
import { arm64References, x64References } from "./references.ts";
import { thumbFunctionLookup, thumbReferences } from "./thumb.ts";

type Elf = Pick<ReturnType<typeof readElf>, "is64Bit" | "dataSegments" | "relocations"> & {
    decodePointer?: (value: bigint) => number;
};

type ExperimentGroup = {
    name: string;
    length: number;
    addresses: Set<number>;
    slots: Set<number>;
};

const experimentSuffix = utf8.encode("-phoenix-app-access");
const desktopSuffix = utf8.encode("-desktop");

export class MissingPhoenixHostExperimentError extends Error {
    constructor(message = "Missing Phoenix host experiment (*-phoenix-app-access).") {
        super(message);
    }
}

export class MissingPhoenixHostTableError extends MissingPhoenixHostExperimentError {
    constructor(experiment: string) {
        super(`Missing Phoenix host table for experiment ${experiment}.`);
    }
}

function isYearMonthPrefix(bytes: Bytes, start: number) {
    // Match ASCII "20\d\d-(0[1-9]|1[0-2])"
    if (
        bytes[start] !== 0x32 ||
        bytes[start + 1] !== 0x30 ||
        bytes[start + 2] < 0x30 ||
        bytes[start + 2] > 0x39 ||
        bytes[start + 3] < 0x30 ||
        bytes[start + 3] > 0x39 ||
        bytes[start + 4] !== 0x2d
    ) {
        return false;
    }
    const tens = bytes[start + 5];
    const ones = bytes[start + 6];
    return (tens === 0x30 && ones >= 0x31 && ones <= 0x39) || (tens === 0x31 && ones >= 0x30 && ones <= 0x32);
}

function hasDesktopSuffix(bytes: Bytes, start: number) {
    if (start + desktopSuffix.length > bytes.length) {
        return false;
    }
    for (let i = 0; i < desktopSuffix.length; i++) {
        if (bytes[start + i] !== desktopSuffix[i]) {
            return false;
        }
    }
    return true;
}

function discoverExperimentGroups(rodata: MappedSection) {
    const groups = new Map<string, ExperimentGroup>();
    const addressToGroup = new Map<number, ExperimentGroup>();
    const bytes = rodata.bytes;

    for (const offset of byteSequenceOffsets(bytes, experimentSuffix)) {
        if (offset < 7 || !isYearMonthPrefix(bytes, offset - 7)) {
            continue;
        }
        const start = offset - 7;
        const length =
            7 + experimentSuffix.length + (hasDesktopSuffix(bytes, offset + experimentSuffix.length) ? 8 : 0);
        const name = text.decode(bytes.subarray(start, start + length));
        let group = groups.get(name);
        if (!group) {
            group = { name, length, addresses: new Set(), slots: new Set() };
            groups.set(name, group);
        }
        const address = rodata.address + start;
        group.addresses.add(address);
        addressToGroup.set(address, group);
    }

    if (!groups.size) {
        throw new MissingPhoenixHostExperimentError();
    }
    return { groups, addressToGroup };
}

function collectExperimentSlots(
    elf: Elf,
    rodata: MappedSection,
    relativeType: number | undefined,
    relocationLimit: number
) {
    const { groups, addressToGroup } = discoverExperimentGroups(rodata);
    const wantedLengths = new Set<number>();
    for (const group of groups.values()) {
        wantedLengths.add(group.length);
    }

    const width = elf.is64Bit ? 8 : 4;
    const segments = elf.dataSegments.map(segment => ({ address: segment.address, data: view(segment.bytes) }));

    function hasLength(data: DataView, offset: number, length: number) {
        return (
            data.getUint32(offset + width, true) === length &&
            (!elf.is64Bit || data.getUint32(offset + width + 4, true) === 0)
        );
    }

    function hasSmallLength(data: DataView, offset: number) {
        const length = data.getUint32(offset + width, true);
        return length > 0 && length <= 256 && (!elf.is64Bit || data.getUint32(offset + width + 4, true) === 0);
    }

    function readPointer(data: DataView, offset: number) {
        const value = elf.is64Bit ? data.getBigUint64(offset, true) : BigInt(data.getUint32(offset, true));
        return elf.decodePointer ? elf.decodePointer(value) : Number(value);
    }

    for (const { address, data } of segments) {
        const alignment = (width - (address % width)) % width;
        for (let offset = alignment; offset <= data.byteLength - 2 * width; offset += width) {
            const length = data.getUint32(offset + width, true);
            if (!wantedLengths.has(length) || (elf.is64Bit && data.getUint32(offset + width + 4, true) !== 0)) {
                continue;
            }
            const group = addressToGroup.get(readPointer(data, offset));
            if (group && group.length === length) {
                group.slots.add(address + offset);
            }
        }
    }

    // Materialize ELF64 relative relocations once instead of re-decoding APS2 per experiment.
    const relocs =
        relativeType !== undefined
            ? [...relativeRelocations(elf.relocations, relativeType, relocationLimit)]
            : undefined;
    if (relocs) {
        for (const { address, addend } of relocs) {
            const group = addressToGroup.get(addend);
            if (!group || address % width !== 0) {
                continue;
            }
            const mapped = segments.some(segment => {
                const offset = address - segment.address;
                return (
                    offset >= 0 &&
                    offset <= segment.data.byteLength - 2 * width &&
                    hasLength(segment.data, offset, group.length)
                );
            });
            if (mapped) {
                group.slots.add(address);
            }
        }
    }

    const slots = new Set<number>();
    const names: string[] = [];
    for (const group of groups.values()) {
        if (!group.slots.size) {
            throw new MissingPhoenixHostTableError(group.name);
        }
        names.push(group.name);
        for (const slot of group.slots) {
            slots.add(slot);
        }
    }

    // Experiment definitions may place slice fields (such as treatment values) before the name slice.
    const imageEnd = Math.max(
        rodata.address + rodata.bytes.length,
        ...segments.map(segment => segment.address + segment.data.byteLength)
    );
    const isDataPointer = (pointer: number) => pointer >= rodata.address && pointer < imageEnd;
    const precedingCandidates = new Set<number>();
    const precedingChains: { address: number; inline: boolean }[][] = [];
    for (const slot of slots) {
        const segment = segments.find(
            segment => slot >= segment.address && slot < segment.address + segment.data.byteLength
        );
        if (!segment) {
            continue;
        }
        const offset = slot - segment.address;
        const chain: { address: number; inline: boolean }[] = [];
        for (let step = 1; step <= 2; step++) {
            const prev = offset - step * 2 * width;
            if (prev < 0 || !hasSmallLength(segment.data, prev)) {
                break;
            }
            const address = segment.address + prev;
            const inline = isDataPointer(readPointer(segment.data, prev));
            if (!inline && !relocs) {
                break;
            }
            chain.push({ address, inline });
            if (!inline) {
                precedingCandidates.add(address);
            }
        }
        if (chain.length) {
            precedingChains.push(chain);
        }
    }
    const relocatedPreceding = new Set<number>();
    if (relocs && precedingCandidates.size) {
        for (const { address, addend } of relocs) {
            if (precedingCandidates.has(address) && isDataPointer(addend)) {
                relocatedPreceding.add(address);
            }
        }
    }
    for (const chain of precedingChains) {
        for (const { address, inline } of chain) {
            if (!inline && !relocatedPreceding.has(address)) {
                break;
            }
            slots.add(address);
        }
    }

    // Some builds reach the experiment definition through a pointer table such as the GOT,
    // so follow one level of indirection and let the reference scan see those loads too.
    const definitions = new Set(slots);
    if (!relocs || !elf.is64Bit) {
        for (const { address, data } of segments) {
            const alignment = (width - (address % width)) % width;
            for (let offset = alignment; offset <= data.byteLength - width; offset += width) {
                if (definitions.has(readPointer(data, offset))) {
                    slots.add(address + offset);
                }
            }
        }
    } else {
        for (const { address, addend } of relocs) {
            if (definitions.has(addend) && address % width === 0) {
                slots.add(address);
            }
        }
    }

    return { slots, names };
}

const patches = new Map([
    [
        "arm64-v8a",
        {
            machine: 0xb7,
            peMachine: 0xaa64,
            machOMachine: 0x0100000c,
            is64Bit: true,
            relativeType: 1027,
            references: arm64References,
            returnTrue: [0x20, 0x00, 0x80, 0x52, 0xc0, 0x03, 0x5f, 0xd6]
        }
    ],
    [
        "armeabi-v7a",
        {
            machine: 0x28,
            peMachine: undefined,
            machOMachine: undefined,
            is64Bit: false,
            relativeType: undefined,
            references: thumbReferences,
            returnTrue: [0x01, 0x20, 0x70, 0x47]
        }
    ],
    [
        "x86_64",
        {
            machine: 0x3e,
            peMachine: 0x8664,
            machOMachine: 0x01000007,
            is64Bit: true,
            relativeType: 8,
            references: x64References,
            returnTrue: [0xb0, 0x01, 0xc3]
        }
    ]
]);

export function preparePhoenixHostPatch(opened: OpenedNativeImage, abi: string) {
    const patch = patches.get(abi);
    if (!patch) {
        throw new Error("Unsupported Phoenix host architecture: " + abi);
    }

    const { format, image, code, rodata, byteLength, byteOffset, getFindRange } = opened;
    const machine = format === "PE" ? patch.peMachine : format === "Mach-O" ? patch.machOMachine : patch.machine;
    if (image.machine !== machine || image.is64Bit !== patch.is64Bit) {
        throw new Error(`Phoenix host ${format} architecture does not match ${abi}.`);
    }

    let slots: Set<number>;
    let names: string[];
    let findFunction: (reference: CodeRange, patchSize: number) => number;
    if (format !== "ELF") {
        const host = { ...image, relocations: [] };
        ({ slots, names } = collectExperimentSlots(host, rodata, undefined, 0));
        const findRange = getFindRange();
        findFunction = (reference, patchSize) => {
            try {
                return findRange(reference, patchSize).start - code.address;
            } catch (error) {
                if (format !== "PE" || !(error instanceof Error) || !error.message.includes("no function boundary")) {
                    throw error;
                }
                // Tiny PE leaf stubs (lea + jmp) have no unwind record. Bound them by int3 padding.
                const bytes = code.bytes;
                const ref = reference.start - code.address;
                const refEnd = reference.end - code.address;
                let begin = ref;
                while (begin > 0 && ref - begin < 64 && bytes[begin - 1] !== 0xcc) {
                    begin--;
                }
                let end = refEnd;
                while (end < bytes.length && end - refEnd < 64 && bytes[end] !== 0xcc) {
                    end++;
                }
                if ((begin > 0 && bytes[begin - 1] !== 0xcc) || bytes[end] !== 0xcc || end - begin < patchSize) {
                    throw error;
                }
                return begin;
            }
        };
    } else {
        // Bound packed relocations to one entry per four bytes of the host file.
        const relocationLimit = Math.floor(byteLength / 4);
        ({ slots, names } = collectExperimentSlots(image, rodata, patch.relativeType, relocationLimit));
        if (image.is64Bit) {
            const findRange = getFindRange();
            findFunction = (reference, patchSize) => findRange(reference, patchSize).start - code.address;
        } else {
            findFunction = thumbFunctionLookup(image.section(".ARM.exidx"), code);
        }
    }

    function apply(precomputedReferences?: Iterable<CodeRange | Reference>) {
        const evaluators = new Set<number>();
        const references = precomputedReferences ?? patch!.references(code, slots);
        for (const reference of references) {
            evaluators.add(findFunction(reference, patch!.returnTrue.length));
        }
        if (!evaluators.size) {
            throw new Error(`No Phoenix host function references ${names.join(" or ")} for ${abi}.`);
        }

        // Rust returns Some(true) as 1 in the low byte of the return register.
        for (const evaluator of evaluators) {
            code.bytes.set(patch!.returnTrue, evaluator);
        }
        return {
            offsets: [...evaluators].map(evaluator => code.bytes.byteOffset - byteOffset + evaluator),
            length: patch!.returnTrue.length
        };
    }

    return { slots, apply };
}

export function patchPhoenixHost(bytes: Bytes, abi: string) {
    return preparePhoenixHostPatch(openNativeImage(bytes), abi).apply();
}
