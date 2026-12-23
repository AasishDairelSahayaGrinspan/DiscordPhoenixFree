import { type Bytes, view } from "../shared/binary.ts";
import { chunk, chunks } from "./chunks.ts";
import { encodeUtf16, StringPool } from "./string-pool.ts";

const tablePackage = 0x0200;
const tableType = 0x0201;
const tableTypeSpec = 0x0202;
const noEntry = 0xffffffff;

interface Configuration {
    header: Bytes;
    entries: Map<number, Bytes>;
}

interface ResourceType {
    flags: number[];
    configurations: Map<string, Configuration>;
}

function readEntry(bytes: Bytes, offset: number, keyIndices: number[], stringOffset: number): Bytes {
    const data = view(bytes);
    const flags = data.getUint16(offset + 2, true);
    if (flags & 8) {
        // Compact entries pack the key index and value type into the entry header.
        const entry = bytes.slice(offset, offset + 8);
        const dest = view(entry);
        const key = keyIndices[data.getUint16(offset, true)];
        if (key > 0xffff) {
            throw new Error("Too many compact resource keys.");
        }
        dest.setUint16(0, key, true);
        if (flags >>> 8 === 3) {
            dest.setUint32(4, dest.getUint32(4, true) + stringOffset, true);
        }
        return entry;
    }

    const header = data.getUint16(offset, true);
    const complex = Boolean(flags & 1);
    const count = complex ? data.getUint32(offset + 12, true) : 1;
    const size = header + count * (complex ? 12 : 8);
    const entry = bytes.slice(offset, offset + size);
    const dest = view(entry);
    dest.setUint32(4, keyIndices[dest.getUint32(4, true)], true);
    for (let i = 0; i < count; i++) {
        const value = complex ? header + i * 12 + 4 : header;
        if (entry[value + 3] === 3) {
            dest.setUint32(value + 4, dest.getUint32(value + 4, true) + stringOffset, true);
        }
    }
    return entry;
}

function addConfiguration(type: ResourceType, bytes: Bytes, keys: number[], strings: number) {
    const data = view(bytes);
    const headerSize = data.getUint16(2, true);
    const key = bytes.subarray(20, headerSize).join(",");
    let config = type.configurations.get(key);
    if (!config) {
        config = { header: bytes.slice(0, headerSize), entries: new Map() };
        type.configurations.set(key, config);
    }

    const count = data.getUint32(12, true);
    const start = data.getUint32(16, true);
    for (let i = 0; i < count; i++) {
        let id = i;
        let offset: number;
        if (bytes[9] & 1) {
            id = data.getUint16(headerSize + i * 4, true);
            offset = data.getUint16(headerSize + i * 4 + 2, true) * 4;
        } else if (bytes[9] & 2) {
            const index = data.getUint16(headerSize + i * 2, true);
            if (index === 0xffff) {
                continue;
            }
            offset = index * 4;
        } else {
            offset = data.getUint32(headerSize + i * 4, true);
            if (offset === noEntry) {
                continue;
            }
        }
        if (config.entries.has(id)) {
            throw new Error("Conflicting resource definitions in selected splits.");
        }
        config.entries.set(id, readEntry(bytes, start + offset, keys, strings));
    }
}

function writeType(id: number, type: ResourceType): Bytes[] {
    const spec = new Uint8Array(16 + type.flags.length * 4);
    const data = view(spec);
    data.setUint16(0, tableTypeSpec, true);
    data.setUint16(2, 16, true);
    data.setUint32(4, spec.length, true);
    spec[8] = id;
    data.setUint32(12, type.flags.length, true);
    type.flags.forEach((flag, i) => data.setUint32(16 + i * 4, flag, true));

    const result = [spec as Bytes];
    for (const { header, entries } of type.configurations.values()) {
        const offsets = new Uint8Array(type.flags.length * 4).fill(255);
        const values: Bytes[] = [];
        let offset = 0;
        for (const [entryId, value] of entries) {
            view(offsets).setUint32(entryId * 4, offset, true);
            values.push(value);
            offset += value.length;
        }
        header[9] = 0;
        view(header).setUint32(12, type.flags.length, true);
        view(header).setUint32(16, header.length + offsets.length, true);
        result.push(chunk(header, offsets, ...values));
    }
    return result;
}

export function mergeResources(tables: Bytes[], packageName: string): Bytes {
    const strings = new StringPool(true);
    const keys = new StringPool(true);
    const keyIds = new Map<string, number>();
    const types = new Map<number, ResourceType>();
    let packageHeader: Bytes | undefined;
    let names: Bytes | undefined;
    const extra: Bytes[] = [];

    for (const [i, table] of tables.entries()) {
        const [values, pkg, ...other] = chunks(table);
        if (view(values).getUint16(0, true) !== 1 || view(pkg).getUint16(0, true) !== tablePackage || other.length) {
            throw new Error("Expected a single Android resource package.");
        }
        const stringOffset = strings.append(StringPool.read(values));
        const [typeNames, keyNames, ...definitions] = chunks(pkg);
        const keyIndices = StringPool.read(keyNames).strings.map(name => {
            let index = keyIds.get(name);
            if (index === undefined) {
                index = keys.strings.push(name) - 1;
                keyIds.set(name, index);
            }
            return index;
        });
        if (i === 0) {
            packageHeader = pkg.slice(0, view(pkg).getUint16(2, true));
            names = typeNames;
        }
        for (const part of definitions) {
            const data = view(part);
            const kind = data.getUint16(0, true);
            const id = part[8];
            if (kind === tableTypeSpec) {
                let type = types.get(id);
                if (!type) {
                    type = { flags: [], configurations: new Map() };
                    types.set(id, type);
                }
                const count = data.getUint32(12, true);
                const header = data.getUint16(2, true);
                for (let j = 0; j < count; j++) {
                    type.flags[j] = (type.flags[j] ?? 0) | data.getUint32(header + j * 4, true);
                }
            } else if (kind === tableType) {
                const type = types.get(id);
                if (!type) {
                    throw new Error("Missing resource type specification.");
                }
                addConfiguration(type, part, keyIndices, stringOffset);
            } else if (i === 0) {
                extra.push(part);
            } else {
                throw new Error("Unsupported split resource chunk.");
            }
        }
    }
    if (!packageHeader || !names) {
        throw new Error("Missing base resource table.");
    }
    packageHeader.fill(0, 12, 268);
    packageHeader.set(encodeUtf16(packageName), 12);
    view(packageHeader).setUint32(268, packageHeader.length, true);
    view(packageHeader).setUint32(276, packageHeader.length + names.length, true);
    const definitions = [...types].flatMap(([id, type]) => writeType(id, type));
    const pkg = chunk(packageHeader, names, keys.write(), ...definitions, ...extra);
    return chunk(tables[0].slice(0, 12), strings.write(), pkg);
}
