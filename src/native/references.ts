import { view } from "../shared/binary.ts";
import type { MappedSection } from "./image.ts";

export function arm64DirectBranchTarget(instruction: number, pc: number) {
    const displacement = (instruction << 6) >> 6;
    return pc + displacement * 4;
}

export function arm64PcRelativeAddress(instruction: number, pc: number) {
    const immediate = ((instruction >>> 5) & 0x7ffff) * 4 + ((instruction >>> 29) & 3);
    const displacement = (immediate << 11) >> 11;
    return instruction >>> 31 ? pc - (pc % 4096) + displacement * 4096 : pc + displacement;
}

export function* arm64References({ address, bytes }: MappedSection, slots: Set<number>) {
    if (!slots.size) {
        return;
    }
    const slotPages = new Set<number>();
    for (const slot of slots) {
        slotPages.add(slot - (slot % 4096));
    }
    const code = view(bytes);
    for (let offset = 0; offset <= code.byteLength - 8; offset += 4) {
        const instruction = code.getUint32(offset, true);
        if ((instruction & 0x9f000000) >>> 0 !== 0x90000000) {
            continue;
        }

        // ADRP forms the page address. A nearby ADD or LDR supplies the offset.
        const pc = address + offset;
        const page = arm64PcRelativeAddress(instruction, pc);
        if (!slotPages.has(page)) {
            continue;
        }
        const register = instruction & 31;
        const end = Math.min(offset + 16, code.byteLength - 4);
        for (let next = offset + 4; next <= end; next += 4) {
            const partner = code.getUint32(next, true);
            if (((partner >>> 5) & 31) !== register) {
                continue;
            }

            const displacement = (partner >>> 10) & 0xfff;
            const opcode = (partner & 0xffc00000) >>> 0;
            const target = page + (opcode === 0xf9400000 ? displacement * 8 : displacement);
            if ((opcode === 0x91000000 || opcode === 0xf9400000) && slots.has(target)) {
                yield { start: pc, end: address + next + 4, target };
                break;
            }
        }
    }
}

const x64StepTable = (() => {
    const table = new Uint8Array(256);
    table[0x48] = 1;
    table[0x4c] = 1;
    table[0x8b] = 2;
    table[0x8d] = 2;
    return table;
})();

export function* x64References({ address, bytes }: MappedSection, slots: Set<number>) {
    if (!slots.size) {
        return;
    }
    let minSlot = Infinity;
    let maxSlot = -Infinity;
    for (const slot of slots) {
        if (slot < minSlot) {
            minSlot = slot;
        }
        if (slot > maxSlot) {
            maxSlot = slot;
        }
    }
    const code = view(bytes);
    const limit = bytes.length - 6;
    const rexLimit = bytes.length - 7;
    // {0x48, 0x4c} and {0x8b, 0x8d} are disjoint, so stepping by 2 hits every REX + opcode pair once.
    for (let i = 1; i <= limit; i += 2) {
        const kind = x64StepTable[bytes[i]];
        if (kind === 0) {
            continue;
        }
        if (kind === 2) {
            const prefix = bytes[i - 1];
            if ((prefix === 0x48 || prefix === 0x4c) && (bytes[i + 1] & 0xc7) === 5) {
                const pc = address + i - 1;
                const target = pc + 7 + code.getInt32(i + 2, true);
                if (target >= minSlot && target <= maxSlot && slots.has(target)) {
                    yield { start: pc, end: pc + 7, target };
                }
            }
        } else if (i <= rexLimit) {
            const op = bytes[i + 1];
            if ((op === 0x8b || op === 0x8d) && (bytes[i + 2] & 0xc7) === 5) {
                const pc = address + i;
                const target = pc + 7 + code.getInt32(i + 3, true);
                if (target >= minSlot && target <= maxSlot && slots.has(target)) {
                    yield { start: pc, end: pc + 7, target };
                }
            }
        }
    }
}
