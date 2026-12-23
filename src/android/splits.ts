import type { Progress } from "../shared/progress.ts";

export const architectures = {
    arm64_v8a: "ARM64 (arm64-v8a)",
    armeabi_v7a: "ARM 32-bit (armeabi-v7a)",
    x86_64: "x86-64",
    x86: "x86"
};

export const densities = {
    hdpi: "HDPI (240 dpi)",
    xxhdpi: "XXHDPI (480 dpi)"
};

export const languages = {
    en: "English",
    de: "Deutsch"
};

export const tracker = "https://tracker.vendetta.rocks/tracker";

export function selectedSplits(architecture: string, density: string, language: string) {
    if (
        !Object.hasOwn(architectures, architecture) ||
        !Object.hasOwn(densities, density) ||
        !Object.hasOwn(languages, language)
    ) {
        throw new Error("Choose a supported architecture, screen density and language.");
    }
    return ["base", `config.${architecture}`, `config.${density}`, `config.${language}`];
}

export async function latestAlpha(): Promise<number> {
    const response = await fetch(tracker + "/index");
    if (!response.ok) {
        throw new Error("Could not read the Discord alpha tracker.");
    }
    const { latest } = (await response.json()) as { latest?: { alpha?: number } };
    const alpha = latest?.alpha;
    if (typeof alpha !== "number" || !Number.isSafeInteger(alpha) || alpha <= 0) {
        throw new Error("Invalid Discord alpha version.");
    }
    return alpha;
}

export async function downloadSplits(
    splits: string[],
    fetchSplit: (split: string) => Promise<Response>,
    progress: (update: Progress) => void
) {
    let completed = 0;
    function report() {
        progress({ status: "Downloading APKs…", completed, total: splits.length });
    }

    report();
    return Promise.all(
        splits.map(async split => {
            const response = await fetchSplit(split);
            if (!response.ok) {
                throw new Error("Could not download " + split + ".apk");
            }
            const file = await response.blob();
            completed++;
            report();
            return file;
        })
    );
}
