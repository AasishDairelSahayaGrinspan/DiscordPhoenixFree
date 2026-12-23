import { type Bytes, concat, view } from "../shared/binary.ts";

export function chunk(header: Bytes, ...parts: Bytes[]): Bytes {
    const bytes = concat(header, ...parts);
    view(bytes).setUint32(4, bytes.length, true);
    return bytes;
}

export function* chunks(bytes: Bytes): Generator<Bytes> {
    const data = view(bytes);
    let offset = data.getUint16(2, true);
    while (offset < bytes.length) {
        const size = data.getUint32(offset + 4, true);
        if (size < 8 || offset + size > bytes.length) {
            throw new Error("Invalid Android resource chunk.");
        }
        yield bytes.subarray(offset, offset + size);
        offset += size;
    }
}
