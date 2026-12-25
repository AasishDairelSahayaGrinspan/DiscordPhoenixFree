import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { sanitizeMacEntitlements } from "../scripts/lib/macos.ts";
import { generateKey, signApk } from "../src/android/sign.ts";
import { StringPool } from "../src/android/string-pool.ts";
import { arm64References, x64References } from "../src/native/references.ts";
import { type Bytes, byteSequenceOffsets, concat, utf8, view } from "../src/shared/binary.ts";
import { pack, storeBytes } from "../src/shared/zip.ts";

function bytes(...values: number[]): Bytes {
    return Uint8Array.from(values);
}

function words(...values: number[]): Bytes {
    const result = new Uint8Array(values.length * 4);
    const data = view(result);
    values.forEach((value, index) => data.setUint32(index * 4, value, true));
    return result;
}

describe("byteSequenceOffsets", () => {
    it("finds normal hits", () => {
        const haystack = bytes(0, 1, 2, 3, 1, 2, 4);
        assert.deepEqual([...byteSequenceOffsets(haystack, bytes(1, 2))], [1, 4]);
    });

    it("finds overlapping hits", () => {
        assert.deepEqual([...byteSequenceOffsets(bytes(1, 1, 1, 1), bytes(1, 1))], [0, 1, 2]);
        assert.deepEqual([...byteSequenceOffsets(bytes(2, 1, 1, 1, 2), bytes(1, 1, 1))], [1]);
    });

    it("returns nothing for an empty needle", () => {
        assert.deepEqual([...byteSequenceOffsets(bytes(1, 2, 3), bytes())], []);
    });

    it("returns nothing when the needle is longer than the buffer", () => {
        assert.deepEqual([...byteSequenceOffsets(bytes(1, 2), bytes(1, 2, 3))], []);
    });

    it("returns nothing when the needle is missing", () => {
        assert.deepEqual([...byteSequenceOffsets(bytes(1, 2, 3), bytes(4, 5))], []);
        assert.deepEqual([...byteSequenceOffsets(bytes(1, 2, 3), bytes(1, 3))], []);
    });
});

function x64Instruction(rex: number, opcode: number, pc: number, target: number): Bytes {
    const instruction = new Uint8Array(7);
    instruction[0] = rex;
    instruction[1] = opcode;
    instruction[2] = 0x05;
    view(instruction).setInt32(3, target - (pc + 7), true);
    return instruction;
}

describe("x64References", () => {
    const address = 0x1000;
    const specs: [number, number][] = [
        [0x48, 0x8b],
        [0x4c, 0x8d],
        [0x4c, 0x8b],
        [0x48, 0x8d]
    ];
    const targets = [0x1017, 0x102e, 0x1045, 0x105c];
    const section = {
        address,
        bytes: concat(
            ...specs.map(([rex, opcode], index) => x64Instruction(rex, opcode, address + index * 7, targets[index]))
        )
    };

    it("finds MOV and LEA references at even and odd offsets", () => {
        const references = [...x64References(section, new Set(targets))];
        assert.deepEqual(
            references,
            targets.map((target, index) => ({
                start: address + index * 7,
                end: address + index * 7 + 7,
                target
            }))
        );
    });

    it("returns only references whose target is in the slot set", () => {
        assert.deepEqual(
            [...x64References(section, new Set([targets[2]]))],
            [{ start: address + 14, end: address + 21, target: targets[2] }]
        );
    });

    it("skips targets outside the slot range", () => {
        assert.deepEqual([...x64References(section, new Set([0x100]))], []);
        assert.deepEqual([...x64References(section, new Set([0x2000]))], []);
    });

    it("returns nothing for empty slots", () => {
        assert.deepEqual([...x64References(section, new Set())], []);
    });
});

function arm64Adrp(register: number, pages: number): number {
    const immediate = pages & 0x1fffff;
    const immlo = immediate & 3;
    const immhi = (immediate >>> 2) & 0x7ffff;
    return (0x90000000 | (immlo << 29) | (immhi << 5) | register) >>> 0;
}

function arm64Add(register: number, destination: number, immediate: number): number {
    return (0x91000000 | (immediate << 10) | (register << 5) | destination) >>> 0;
}

function arm64Ldr(register: number, destination: number, immediate: number): number {
    return (0xf9400000 | (immediate << 10) | (register << 5) | destination) >>> 0;
}

describe("arm64References", () => {
    it("finds ADRP + ADD references", () => {
        const section = { address: 0x1000, bytes: words(arm64Adrp(1, 1), arm64Add(1, 2, 0x10)) };
        assert.deepEqual(
            [...arm64References(section, new Set([0x2010]))],
            [{ start: 0x1000, end: 0x1008, target: 0x2010 }]
        );
    });

    it("finds ADRP + LDR references", () => {
        const section = { address: 0x2000, bytes: words(arm64Adrp(2, 2), arm64Ldr(2, 3, 0x20)) };
        assert.deepEqual(
            [...arm64References(section, new Set([0x4100]))],
            [{ start: 0x2000, end: 0x2008, target: 0x4100 }]
        );
    });

    it("skips non-matching pages", () => {
        const section = { address: 0x1000, bytes: words(arm64Adrp(1, 1), arm64Add(1, 2, 0x10)) };
        assert.deepEqual([...arm64References(section, new Set([0x3010]))], []);
    });

    it("returns nothing for empty slots", () => {
        const section = { address: 0x1000, bytes: words(arm64Adrp(1, 1), arm64Add(1, 2, 0x10)) };
        assert.deepEqual([...arm64References(section, new Set())], []);
    });
});

function styleSpans(entries: [number, number, number][]): Bytes {
    const result = new Uint8Array(entries.length * 12 + 4);
    const data = view(result);
    entries.forEach(([name, first, last], index) => {
        data.setUint32(index * 12, name, true);
        data.setUint32(index * 12 + 4, first, true);
        data.setUint32(index * 12 + 8, last, true);
    });
    data.setUint32(entries.length * 12, 0xffffffff, true);
    return result;
}

describe("StringPool", () => {
    for (const useUtf8 of [true, false]) {
        it(`round-trips ${useUtf8 ? "UTF-8" : "UTF-16"} strings and styles`, () => {
            const pool = new StringPool(useUtf8);
            pool.strings = useUtf8 ? ["Hello", "héllo 🌍", ""] : ["Hello", "héllo", "世界"];
            const first = styleSpans([[1, 0, 4]]);
            const second = styleSpans([
                [0, 0, 2],
                [1, 3, 5]
            ]);
            pool.styles = [first, undefined, second];

            const roundTrip = StringPool.read(pool.write());
            assert.equal(roundTrip.useUtf8, useUtf8);
            assert.deepEqual(roundTrip.strings, pool.strings);
            assert.deepEqual(roundTrip.styles[0], first);
            assert.equal(roundTrip.styles[1], undefined);
            assert.deepEqual(roundTrip.styles[2], second);
        });
    }
});

describe("signApk", () => {
    it("produces an APK with an APK Signature Scheme v2 block", async () => {
        const zip = pack([storeBytes("classes.dex", utf8.encode("dex"), 0o100644)]);
        const apk = await signApk(zip, await generateKey());
        const signed = new Uint8Array(await apk.arrayBuffer());
        const text = new TextDecoder("latin1").decode(signed);
        assert.equal(apk.type, "application/vnd.android.package-archive");
        assert.ok(text.includes("APK Sig Block 42"));
        assert.deepEqual([...signed.slice(0, 4)], [0x50, 0x4b, 0x03, 0x04]);
    });
});

describe("sanitizeMacEntitlements", () => {
    const existing = {
        "com.apple.security.app-sandbox": true,
        "com.apple.security.network.client": false,
        "com.apple.application-identifier": "TEAM.com.discord.phoenix",
        "com.apple.developer.team-identifier": "TEAM",
        "com.apple.developer.associated-domains": ["applinks:discord.com"],
        "com.apple.private.tcc.allow": ["kTCCServiceCamera"],
        "keychain-access-groups": ["TEAM.com.discord.phoenix"],
        "aps-environment": "development",
        "beta-reports-active": true,
        "com.example.safe": "keep"
    };

    it("strips restricted keys and keeps safe existing keys", () => {
        assert.deepEqual(sanitizeMacEntitlements(existing, false), {
            "com.apple.security.app-sandbox": true,
            "com.apple.security.network.client": false,
            "com.example.safe": "keep"
        });
    });

    it("ensures required main safe entitlements when requested", () => {
        assert.deepEqual(sanitizeMacEntitlements(existing, true), {
            "com.apple.security.app-sandbox": true,
            "com.apple.security.network.client": true,
            "com.apple.security.cs.disable-library-validation": true,
            "com.apple.security.cs.allow-jit": true,
            "com.apple.security.cs.allow-unsigned-executable-memory": true,
            "com.apple.security.device.audio-input": true,
            "com.apple.security.device.camera": true,
            "com.example.safe": "keep"
        });
    });
});
