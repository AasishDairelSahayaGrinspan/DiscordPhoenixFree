import { type Bytes, concat, uint32, utf8, view } from "../shared/binary.ts";
import type { pack } from "../shared/zip.ts";

const rsa = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };

export async function generateKey(): Promise<JsonWebKey> {
    const keys = await crypto.subtle.generateKey(
        { ...rsa, modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) },
        true,
        ["sign", "verify"]
    );
    return crypto.subtle.exportKey("jwk", keys.privateKey);
}

function der(tag: number, ...parts: Bytes[]): Bytes {
    const body = concat(...parts);
    const size: number[] = [];
    if (body.length < 128) {
        size.push(body.length);
    } else {
        for (let length = body.length; length; length >>>= 8) {
            size.unshift(length & 255);
        }
        size.unshift(0x80 | size.length);
    }
    return concat(new Uint8Array([tag, ...size]), body);
}

async function certificate(key: CryptoKey, publicKey: Bytes) {
    const algorithm = der(0x30, der(6, Uint8Array.of(0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 1, 1, 11)), der(5));
    const name = der(
        0x30,
        der(0x31, der(0x30, der(6, Uint8Array.of(0x55, 4, 3)), der(12, utf8.encode("Phoenix APK"))))
    );
    const validity = der(0x30, der(23, utf8.encode("200101000000Z")), der(24, utf8.encode("20700101000000Z")));
    const serial = new Uint8Array(await crypto.subtle.digest("SHA-256", publicKey)).slice(0, 16);
    serial[0] = (serial[0] & 0x7f) | 1;
    const tbs = der(0x30, der(2, serial), algorithm, name, validity, name, publicKey);
    const signature = new Uint8Array(await crypto.subtle.sign(rsa, key, tbs));
    return der(0x30, tbs, algorithm, der(3, Uint8Array.of(0), signature));
}

function prefixed(...parts: Bytes[]): Bytes {
    const bytes = concat(...parts);
    return concat(uint32(bytes.length), bytes);
}

async function contentDigest(sections: Blob[]): Promise<Bytes> {
    const slices: Blob[] = [];
    for (const section of sections) {
        for (let pos = 0; pos < section.size; pos += 1024 * 1024) {
            slices.push(section.slice(pos, pos + 1024 * 1024));
        }
    }

    const digests = new Array<Bytes>(slices.length);
    const concurrency = Math.min(4, Math.max(1, slices.length));
    let next = 0;
    await Promise.all(
        Array.from({ length: concurrency }, async () => {
            while (next < slices.length) {
                const index = next++;
                const bytes = new Uint8Array(await slices[index].arrayBuffer());
                const chunk = new Uint8Array(5 + bytes.byteLength);
                chunk[0] = 0xa5;
                view(chunk).setUint32(1, bytes.byteLength, true);
                chunk.set(bytes, 5);
                digests[index] = new Uint8Array(await crypto.subtle.digest("SHA-256", chunk));
            }
        })
    );

    const list = concat(Uint8Array.of(0x5a), uint32(digests.length), ...digests);
    return new Uint8Array(await crypto.subtle.digest("SHA-256", list));
}

export async function signApk(zip: ReturnType<typeof pack>, jwk: JsonWebKey): Promise<Blob> {
    const privateKey = await crypto.subtle.importKey("jwk", jwk, rsa, false, ["sign"]);
    const publicKey = await crypto.subtle.importKey("jwk", { kty: "RSA", n: jwk.n, e: jwk.e }, rsa, true, ["verify"]);
    const spki = new Uint8Array(await crypto.subtle.exportKey("spki", publicKey));
    const cert = await certificate(privateKey, spki);
    const digest = await contentDigest([zip.files, zip.directory, new Blob([zip.end])]);
    const algorithm = uint32(0x0103);
    const signed = concat(prefixed(prefixed(algorithm, prefixed(digest))), prefixed(prefixed(cert)), prefixed());
    const signature = new Uint8Array(await crypto.subtle.sign(rsa, privateKey, signed));
    const signer = concat(prefixed(signed), prefixed(prefixed(algorithm, prefixed(signature))), prefixed(spki));
    const pair = concat(uint32(0x7109871a), prefixed(prefixed(signer)));
    const pairSize = concat(uint32(pair.length), uint32(0));
    const blockSize = concat(uint32(pair.length + 32), uint32(0));
    const block = concat(blockSize, pairSize, pair, blockSize, utf8.encode("APK Sig Block 42"));
    view(zip.end).setUint32(16, zip.files.size + block.length, true);
    return new Blob([zip.files, block, zip.directory, zip.end], { type: "application/vnd.android.package-archive" });
}
