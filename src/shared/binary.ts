export type Bytes = Uint8Array<ArrayBuffer>;

export const utf8 = new TextEncoder();
export const text = new TextDecoder("utf-8", { ignoreBOM: true });

export function view(bytes: Bytes) {
    return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

export function* byteSequenceOffsets(bytes: Bytes, sequence: Bytes) {
    const length = sequence.length;
    if (!length || bytes.length < length) {
        return;
    }
    const first = sequence[0];
    const lastIndex = length - 1;
    const last = sequence[lastIndex];
    const limit = bytes.length - length;
    for (let offset = bytes.indexOf(first); offset >= 0 && offset <= limit; offset = bytes.indexOf(first, offset + 1)) {
        if (bytes[offset + lastIndex] !== last) {
            continue;
        }
        let matched = true;
        for (let index = 1; index < lastIndex; index++) {
            if (bytes[offset + index] !== sequence[index]) {
                matched = false;
                break;
            }
        }
        if (matched) {
            yield offset;
        }
    }
}

export function concat(...parts: Bytes[]): Bytes {
    const result = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
    let offset = 0;
    for (const part of parts) {
        result.set(part, offset);
        offset += part.length;
    }
    return result;
}

export function uint32(value: number): Bytes {
    const data = new Uint8Array(4);
    view(data).setUint32(0, value, true);
    return data;
}

export function padded(bytes: Bytes): Bytes {
    return concat(bytes, new Uint8Array((4 - (bytes.length % 4)) % 4));
}
