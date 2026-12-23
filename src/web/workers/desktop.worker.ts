import { desktopZip } from "../../desktop/archive.ts";
import type { architectures, platforms } from "../../desktop/download.ts";
import type { Bytes } from "../../shared/binary.ts";

export interface DesktopRequest {
    platform: keyof typeof platforms;
    arch: keyof typeof architectures;
    experiments: boolean;
}

export type DesktopMessage =
    | { status: string; completed?: number; total?: number }
    | { warning: string }
    | { error: string }
    | { zip: Blob; filename: string; durationMs: number };

self.onmessage = async ({ data }: MessageEvent<DesktopRequest>) => {
    const startedAt = performance.now();
    try {
        const query = new URLSearchParams({ platform: data.platform, arch: data.arch });
        const response = await fetch(`/api/desktop?${query}`);
        if (!response.ok) {
            throw new Error((await response.text()) || `Desktop download failed (HTTP ${response.status}).`);
        }
        const filename = response.headers.get("X-Zip-Filename");
        if (!filename) {
            throw new Error("Missing desktop download filename.");
        }
        if (!response.body) {
            throw new Error("Missing desktop download body.");
        }

        const total = Number(response.headers.get("X-Package-Size")) || 0;
        let loaded = 0;
        let currentStatus = "Downloading & streaming package…";
        let nextUpdate = 0;

        function postProgress(status: string, force = false) {
            currentStatus = status;
            const now = performance.now();
            if (!force && now < nextUpdate) {
                return;
            }
            nextUpdate = now + 80;
            self.postMessage({ status, completed: loaded, total } satisfies DesktopMessage);
        }

        const metered = response.body.pipeThrough(
            new TransformStream<Bytes, Bytes>({
                transform(chunk, controller) {
                    loaded += chunk.byteLength;
                    postProgress(currentStatus);
                    controller.enqueue(chunk);
                }
            })
        );

        const zip = await desktopZip(metered, data.platform, data.arch, {
            compress: false,
            experiments: data.experiments,
            onProgress: ({ status }) => {
                postProgress(status, true);
            },
            onWarning: warning => {
                self.postMessage({ warning } satisfies DesktopMessage);
            }
        });
        const durationMs = Math.round(performance.now() - startedAt);
        self.postMessage({ zip, filename, durationMs } satisfies DesktopMessage);
    } catch (error) {
        self.postMessage({
            error: error instanceof Error ? error.message : "Could not package the desktop app."
        } satisfies DesktopMessage);
    }
};
