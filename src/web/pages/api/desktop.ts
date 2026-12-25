import type { APIRoute } from "astro";

import { downloadDesktop, getDesktopPackage, isArchitecture, isPlatform } from "../../../desktop/download.ts";

export const prerender = false;

export const GET: APIRoute = async ({ url, request, locals }) => {
    const platform = url.searchParams.get("platform") ?? "";
    const arch = url.searchParams.get("arch") ?? "";
    if (!isPlatform(platform) || !isArchitecture(arch)) {
        return new Response("Unsupported desktop platform or architecture.", { status: 400 });
    }
    if (url.searchParams.get("info") === "1") {
        const cacheKey = new URL(url.pathname, url.origin);
        cacheKey.search = new URLSearchParams({ info: "1", platform, arch }).toString();
        let cache: Cache | undefined;
        try {
            cache = await caches.open("desktop-packages");
            const cached = await cache.match(cacheKey);
            if (cached) {
                return cached;
            }
        } catch (error) {
            console.warn("Could not read the desktop package cache", error);
        }
        try {
            const { version, filename, size } = await getDesktopPackage(platform, arch, request.signal);
            const response = new Response(JSON.stringify({ version, filename, size }), {
                headers: {
                    "Content-Type": "application/json",
                    "Cache-Control": "public, max-age=120, s-maxage=180"
                }
            });
            if (cache) {
                locals.cfContext.waitUntil(
                    cache
                        .put(cacheKey, response.clone())
                        .catch(error => console.warn("Could not cache the desktop package info", error))
                );
            }
            return response;
        } catch (error) {
            return new Response(error instanceof Error ? error.message : "Desktop package lookup failed.", {
                status: 502,
                headers: { "Cache-Control": "no-store" }
            });
        }
    }
    try {
        const { body, filename, size } = await downloadDesktop(platform, arch, request.signal);
        const headers = {
            "Cache-Control": "no-store",
            "Content-Type": "application/x-tar",
            "X-Package-Size": String(size),
            "X-Zip-Filename": filename
        };
        if (import.meta.env.DEV) {
            // Miniflare's dev proxy decodes Brotli responses but leaves the compressed Content-Length.
            const tar = body.pipeThrough(new DecompressionStream("brotli" as CompressionFormat));
            return new Response(tar, { headers });
        }
        return new Response(body, {
            encodeBody: "manual",
            headers: { ...headers, "Content-Encoding": "br" }
        });
    } catch (error) {
        return new Response(error instanceof Error ? error.message : "Desktop download failed.", { status: 502 });
    }
};
