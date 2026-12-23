import type { APIRoute } from "astro";

import { downloadSplit } from "../../../android/download.ts";
import { architectures, densities, languages } from "../../../android/splits.ts";

export const prerender = false;

const splits = new Set([
    "base",
    ...[architectures, densities, languages].flatMap(group => Object.keys(group).map(key => "config." + key))
]);

function downloadError(message: string, status: number) {
    return new Response(message, { status, headers: { "Cache-Control": "no-store" } });
}

export const GET: APIRoute = async ({ url, request, locals }) => {
    const version = url.searchParams.get("version");
    const split = url.searchParams.get("split");
    if (!version || !/^\d{1,10}$/.test(version) || !split || !splits.has(split)) {
        return downloadError("Invalid version or split.", 400);
    }
    const range = request.headers.get("Range");
    if (range && !/^bytes=\d+-\d*$/.test(range)) {
        return downloadError("Invalid APK byte range.", 400);
    }

    const cacheKey = new URL(url.pathname, url.origin);
    cacheKey.search = new URLSearchParams({ version, split }).toString();
    const headers = range ? { Range: range } : undefined;

    let cache: Cache | undefined;
    try {
        cache = await caches.open("apk-splits");
        const cached = await cache.match(new Request(cacheKey, { headers }));
        if (cached) {
            return cached;
        }
    } catch (error) {
        console.warn("Could not read the APK split cache", error);
    }

    let response: Response;
    try {
        response = await downloadSplit(Number(version), split, { headers, signal: request.signal });
    } catch (error) {
        console.warn(`APK tracker request failed for ${version}/${split}`, error);
        return downloadError("Could not connect to the APK tracker or its download server.", 502);
    }

    const partial = response.status === 206 && range !== null;
    if (response.status !== 200 && !partial) {
        await response.body?.cancel();
        const status = response.status >= 400 && response.status <= 599 ? response.status : 502;
        return downloadError(`The APK tracker returned HTTP ${response.status}.`, status);
    }
    const contentRange = response.headers.get("Content-Range");
    if (!response.body || (partial && (!contentRange || response.headers.has("Content-Encoding")))) {
        await response.body?.cancel();
        return downloadError("The APK tracker returned an invalid download response.", 502);
    }

    const download = new Response(response.body, {
        status: response.status,
        headers: {
            "Content-Type": "application/vnd.android.package-archive",
            "Cache-Control": partial ? "no-store" : "public, max-age=31536000, s-maxage=31536000, immutable"
        }
    });
    if (contentRange && partial) {
        download.headers.set("Content-Range", contentRange);
    }
    const size = response.headers.get("Content-Length");
    if (size && !partial && !response.headers.has("Content-Encoding")) {
        download.headers.set("X-APK-Size", size);
    }
    if (cache && !partial) {
        locals.cfContext.waitUntil(
            cache.put(cacheKey, download.clone()).catch(error => console.warn("Could not cache the APK split", error))
        );
    }
    return download;
};
