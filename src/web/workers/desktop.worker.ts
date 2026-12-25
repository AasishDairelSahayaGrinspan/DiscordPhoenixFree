import { desktopZip } from "../../desktop/archive.ts";
import type { architectures, platforms } from "../../desktop/download.ts";
import type { Bytes } from "../../shared/binary.ts";

export interface DesktopRequest {
    platform: keyof typeof platforms;
    arch: keyof typeof architectures;
    experiments: boolean;
}

export type DesktopPhase = "connecting" | "downloading" | "patching" | "packaging";

export type DesktopMessage =
    | { phase: DesktopPhase; status: string; loaded?: number }
    | { warning: string }
    | { error: string }
    | { zip: Blob; filename: string; durationMs: number };

const stallTimeout = 60_000;

self.onmessage = async ({ data }: MessageEvent<DesktopRequest>) => {
    const startedAt = performance.now();
    const controller = new AbortController();
    const abortStalledDownload = () =>
        controller.abort(new Error(`No desktop download data received for ${stallTimeout / 1000} seconds.`));
    let timer = setTimeout(abortStalledDownload, stallTimeout);
    try {
        const query = new URLSearchParams({ platform: data.platform, arch: data.arch });
        const response = await fetch(`/api/desktop?${query}`, { signal: controller.signal });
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

        let loaded = 0;
        let phase: DesktopPhase = "downloading";
        let currentStatus = "Downloading build from Discord CDN…";
        let hasPatched = false;
        let nextUpdate = 0;

        function postProgress(nextPhase: DesktopPhase, status: string, force = false) {
            phase = nextPhase;
            currentStatus = status;
            const now = performance.now();
            if (!force && now < nextUpdate) {
                return;
            }
            nextUpdate = now + 80;
            self.postMessage({ phase, status, loaded } satisfies DesktopMessage);
        }

        const metered = response.body.pipeThrough(
            new TransformStream<Bytes, Bytes>({
                transform(chunk, transformController) {
                    clearTimeout(timer);
                    timer = setTimeout(abortStalledDownload, stallTimeout);
                    loaded += chunk.byteLength;
                    if (phase === "downloading") {
                        postProgress("downloading", currentStatus);
                    }
                    transformController.enqueue(chunk);
                },
                flush() {
                    clearTimeout(timer);
                }
            })
        );

        const zip = await desktopZip(metered, data.platform, data.arch, {
            compress: false,
            experiments: data.experiments,
            onProgress: ({ status }) => {
                if (status.startsWith("Patching ")) {
                    hasPatched = true;
                    postProgress("patching", status, true);
                } else if (status.startsWith("Finalizing")) {
                    postProgress("packaging", status, true);
                } else if (hasPatched) {
                    postProgress("packaging", status, true);
                } else {
                    postProgress("downloading", status, true);
                }
            },
            onWarning: warning => {
                self.postMessage({ warning } satisfies DesktopMessage);
            }
        });
        const durationMs = Math.round(performance.now() - startedAt);
        self.postMessage({ zip, filename, durationMs } satisfies DesktopMessage);
    } catch (error) {
        const failure = controller.signal.aborted ? controller.signal.reason : error;
        self.postMessage({
            error: failure instanceof Error ? failure.message : "Could not package the desktop app."
        } satisfies DesktopMessage);
    } finally {
        clearTimeout(timer);
    }
};
