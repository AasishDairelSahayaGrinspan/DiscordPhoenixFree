import { preparePhoenixHostPatch } from "../../native/host.ts";
import {
    type FunctionRangeLookup,
    type MappedSection,
    type OpenedNativeImage,
    openNativeImage,
    type Reference
} from "../../native/image.ts";
import { arm64References, x64References } from "../../native/references.ts";
import { type Bytes, byteSequenceOffsets, utf8, view } from "../../shared/binary.ts";
import { readArm64JumpTable, readArm64VisibilityDispatch } from "./arm64.ts";
import { readX64JumpTable, readX64VisibilityDispatch } from "./x64.ts";

const titles = ["DESKTOP_EXPERIMENTS", "Build Overrides", "Developer Options"];
const maxPanels = 256;

type JumpTable = { address: number; branchBase: number; entrySize: number; scale: number };
type FindReferences = typeof arm64References | typeof x64References;
type ReadTable = typeof readArm64JumpTable | typeof readX64JumpTable;

function stringAddresses(sections: MappedSection[], string: string) {
    const needle = utf8.encode(string);
    return sections.flatMap(({ address, bytes }) =>
        Array.from(byteSequenceOffsets(bytes, needle), offset => address + offset)
    );
}

function readTargets(sections: MappedSection[], table: JumpTable, start: number, end: number, count = maxPanels) {
    const { address, entrySize, branchBase, scale } = table;
    const section = sections.find(
        section => address >= section.address && address < section.address + section.bytes.length
    );
    if (!section) {
        return;
    }

    const bytes = section.bytes;
    const data = view(bytes);
    const offset = address - section.address;
    const targets: number[] = [];
    const limit = Math.min(offset + count * entrySize, bytes.length);
    for (let entry = offset; entry + entrySize <= limit; entry += entrySize) {
        let displacement: number;
        if (entrySize === 1) {
            displacement = data.getUint8(entry);
        } else if (entrySize === 2) {
            displacement = data.getUint16(entry, true);
        } else {
            displacement = data.getInt32(entry, true);
        }
        const target = branchBase + displacement * scale;
        if (target < start || target >= end) {
            break;
        }
        targets.push(target);
    }
    return { bytes, offset, targets };
}

function findTitleTable(
    code: MappedSection,
    codeView: DataView,
    strings: MappedSection[],
    sections: MappedSection[],
    findRange: FunctionRangeLookup,
    findReferences: FindReferences,
    readTable: ReadTable,
    step: number,
    precomputedLabels?: number[][],
    precomputedReferences?: Reference[]
) {
    const labels = precomputedLabels ?? titles.map(title => stringAddresses(strings, title));
    const references = precomputedReferences ?? [...findReferences(code, new Set(labels.flat()))];
    const candidates: { table: JumpTable; panels: number[] }[] = [];
    const checkedFunctions = new Set<number>();
    for (const reference of references.filter(reference => labels[0].includes(reference.target))) {
        const { start, end } = findRange(reference);
        if (checkedFunctions.has(start)) {
            continue;
        }
        checkedFunctions.add(start);
        const within = references.filter(reference => reference.start >= start && reference.end <= end);
        const branches = labels.map(addresses => within.filter(reference => addresses.includes(reference.target)));
        if (branches.some(matches => !matches.length)) {
            continue;
        }
        const firstTitle = Math.min(...within.map(reference => reference.start)) - code.address;
        for (let offset = start - code.address; offset < firstTitle; offset += step) {
            const table = readTable(code, offset, codeView);
            if (!table || table.end > firstTitle) {
                continue;
            }
            const entries = readTargets(sections, table, code.address + table.end, end)?.targets;
            if (!entries?.length) {
                continue;
            }
            const panels = branches.map(matches => {
                const indices = new Set(
                    matches.map(({ start }) => {
                        const target = Math.max(...entries.filter(entry => entry <= start));
                        const index = entries.indexOf(target);
                        return index === entries.lastIndexOf(target) ? index : -1;
                    })
                );
                return indices.size === 1 ? [...indices][0] : -1;
            });
            if (panels.every(panel => panel >= 0) && new Set(panels).size === titles.length) {
                candidates.push({ table, panels });
            }
        }
    }

    if (candidates.length === 1) {
        return candidates[0];
    }
    if (
        !candidates.length &&
        ["devtools-experiments", "settings-show-dev-tools"].every(title => stringAddresses(strings, title).length)
    ) {
        throw new Error(
            "This build puts Experiments inside Dev Tools. It has no supported standalone Experiments entry."
        );
    }
    throw new Error("Could not uniquely identify the Phoenix settings panel titles.");
}

function visibilityRange(
    code: MappedSection,
    findRange: FunctionRangeLookup,
    start: number,
    end: number,
    allowLeaf: boolean
) {
    const reference = { start: code.address + start, end: code.address + end };
    try {
        return findRange(reference);
    } catch (error) {
        if (!allowLeaf || !(error instanceof Error) || !error.message.includes("no function boundary")) {
            throw error;
        }
        // PE leaf functions may lack an unwind record. Keep their branch targets close to the switch.
        return {
            start: Math.max(code.address, reference.start - 128),
            end: Math.min(code.address + code.bytes.length, reference.end + 128)
        };
    }
}

function getStringSections(opened: OpenedNativeImage) {
    return opened.format === "Mach-O" ? [opened.image.section("__TEXT,__cstring"), opened.rodata] : [opened.rodata];
}

function patchExperimentsOnOpened(
    opened: OpenedNativeImage,
    precomputedLabels?: number[][],
    precomputedTitleRefs?: Reference[]
) {
    const { format, image, code, rodata, getFindRange } = opened;
    const arm64 = [0xb7, 0xaa64, 0x0100000c].includes(image.machine);
    if (!image.is64Bit || (!arm64 && ![0x3e, 0x8664, 0x01000007].includes(image.machine))) {
        throw new Error("Experiments settings patching requires an x64 or ARM64 Phoenix executable.");
    }

    const codeView = view(code.bytes);
    const strings = getStringSections(opened);
    const sections = format === "Mach-O" ? [rodata, code] : [rodata];
    const findRange = getFindRange();
    const findReferences = arm64 ? arm64References : x64References;
    const readTable = arm64 ? readArm64JumpTable : readX64JumpTable;
    const readVisibility = arm64 ? readArm64VisibilityDispatch : readX64VisibilityDispatch;
    const { table, panels } = findTitleTable(
        code,
        codeView,
        strings,
        sections,
        findRange,
        findReferences,
        readTable,
        arm64 ? 4 : 1,
        precomputedLabels,
        precomputedTitleRefs
    );

    // Search after the title table. Its dispatch does not store a table length.
    const nearby = new Set<number>();
    for (let count = Math.max(...panels) + 1; count <= maxPanels; count++) {
        nearby.add(table.address + count * table.entrySize);
    }

    const candidates: { bytes: Bytes; entrySize: number; offset: number; source: number }[] = [];
    for (const reference of findReferences(code, nearby)) {
        const dispatch = readVisibility(code, reference.start - code.address, codeView);
        if (!dispatch || dispatch.address !== reference.target || dispatch.count > maxPanels) {
            continue;
        }

        const { firstPanel, count, entrySize } = dispatch;
        const indices = panels.map(panel => panel - firstPanel);
        if (indices.some(index => index < 0 || index >= count)) {
            continue;
        }

        const range = visibilityRange(code, findRange, dispatch.start, dispatch.end, format === "PE");
        const inlineTable = dispatch.address >= code.address && dispatch.address < code.address + code.bytes.length;
        const end = inlineTable ? Math.min(range.end, dispatch.address) : range.end;
        const entries = readTargets(sections, dispatch, range.start, end, count);
        if (entries?.targets.length !== count) {
            continue;
        }

        const [experiments, buildOverrides, developerOptions] = indices;
        const { bytes, offset: base, targets } = entries;
        const returnsTrue = dispatch.visibleTarget(range);
        const restrictedTargets = [targets[buildOverrides], targets[developerOptions]].filter(
            target => target !== undefined && !returnsTrue(target)
        );
        if (!restrictedTargets.length) {
            continue;
        }

        const visibleTargets = targets.filter((target, index) => index !== experiments && returnsTrue(target));
        if (!visibleTargets.length) {
            continue;
        }

        if (restrictedTargets.includes(targets[experiments]) || visibleTargets.includes(targets[experiments])) {
            const offset = base + experiments * entrySize;
            const source = base + targets.indexOf(visibleTargets[0]) * entrySize;
            candidates.push({ bytes, entrySize, offset, source });
        }
    }

    if (candidates.length !== 1) {
        throw new Error("Could not uniquely identify the Phoenix Experiments settings visibility entry.");
    }
    const [{ bytes: target, entrySize, offset, source }] = candidates;
    target.copyWithin(offset, source, source + entrySize);
}

export function patchExperimentSettings(bytes: Bytes) {
    patchExperimentsOnOpened(openNativeImage(bytes));
}

export function patchDesktopExecutable(
    bytes: Bytes,
    abi: string,
    options: {
        experiments?: boolean;
        onExperimentsStart?: () => void;
        onWarning?: (reason: string) => void;
    } = {}
) {
    const opened = openNativeImage(bytes);
    const hostTask = preparePhoenixHostPatch(opened, abi);
    if (!options.experiments) {
        return hostTask.apply();
    }

    const arm64 = [0xb7, 0xaa64, 0x0100000c].includes(opened.image.machine);
    const x64 = [0x3e, 0x8664, 0x01000007].includes(opened.image.machine);
    if (!opened.image.is64Bit || (!arm64 && !x64)) {
        const result = hostTask.apply();
        options.onExperimentsStart?.();
        try {
            patchExperimentsOnOpened(opened);
        } catch (error) {
            options.onWarning?.(error instanceof Error ? error.message : String(error));
        }
        return result;
    }

    // Combine the host access-gate scan and Experiments title scan into a single .text pass.
    const strings = getStringSections(opened);
    const labels = titles.map(title => stringAddresses(strings, title));
    const titleAddressSet = new Set(labels.flat());
    const combinedTargets = new Set<number>(hostTask.slots);
    for (const address of titleAddressSet) {
        combinedTargets.add(address);
    }

    const findReferences = arm64 ? arm64References : x64References;
    const hostRefs: Reference[] = [];
    const titleRefs: Reference[] = [];
    for (const reference of findReferences(opened.code, combinedTargets)) {
        if (hostTask.slots.has(reference.target)) {
            hostRefs.push(reference);
        }
        if (titleAddressSet.has(reference.target)) {
            titleRefs.push(reference);
        }
    }

    const result = hostTask.apply(hostRefs);
    options.onExperimentsStart?.();
    try {
        patchExperimentsOnOpened(opened, labels, titleRefs);
    } catch (error) {
        options.onWarning?.(error instanceof Error ? error.message : String(error));
    }
    return result;
}
