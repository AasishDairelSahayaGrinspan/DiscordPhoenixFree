import type { architectures as androidArchitectures } from "../../android/splits.ts";
import type { architectures as desktopArchitectures, platforms as desktopPlatforms } from "../../desktop/download.ts";

interface BrowserNavigator extends Navigator {
    userAgentData?: {
        platform: string;
        getHighEntropyValues(hints: string[]): Promise<{ architecture?: string; bitness?: string }>;
    };
}

export async function detectAndroidArchitecture(
    browser: BrowserNavigator
): Promise<keyof typeof androidArchitectures | undefined> {
    const { userAgentData, platform, userAgent } = browser;
    if (!/\bAndroid\b/i.test(userAgent)) {
        return;
    }

    const hints = await userAgentData?.getHighEntropyValues(["architecture", "bitness"]).catch(() => undefined);
    if (hints?.bitness === "32" || hints?.bitness === "64") {
        if (hints.architecture === "arm") {
            return hints.bitness === "64" ? "arm64_v8a" : "armeabi_v7a";
        }
        if (hints.architecture === "x86") {
            return hints.bitness === "64" ? "x86_64" : "x86";
        }
    }

    const device = `${platform} ${userAgent}`;
    if (/\b(?:aarch64|arm64(?:[-_]v8a)?)\b/i.test(device)) {
        return "arm64_v8a";
    }
    if (/\b(?:x86[_-]64|amd64)\b/i.test(device)) {
        return "x86_64";
    }
    if (/\b(?:armv7l?|armeabi[-_]v7a)\b/i.test(device)) {
        return "armeabi_v7a";
    }
    if (/\b(?:x86|i[3-6]86)\b/i.test(device)) {
        return "x86";
    }
}

function detectMacGpuArch(): keyof typeof desktopArchitectures | undefined {
    try {
        const canvas = document.createElement("canvas");
        const gl =
            (canvas.getContext("webgl") as WebGLRenderingContext | null) ??
            (canvas.getContext("experimental-webgl") as WebGLRenderingContext | null);
        if (!gl) {
            return;
        }
        const debugInfo = gl.getExtension("WEBGL_debug_renderer_info");
        const renderer = String(
            debugInfo ? gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)
        );
        if (/\bApple\s+(?:M\d|GPU)\b/i.test(renderer)) {
            return "arm64";
        }
        if (/\b(?:Intel|AMD|Radeon|NVIDIA)\b/i.test(renderer)) {
            return "x64";
        }
    } catch {
        // WebGL unavailable or blocked.
    }
}

export async function detectDesktopTarget(browser: BrowserNavigator): Promise<{
    platform?: keyof typeof desktopPlatforms;
    arch?: keyof typeof desktopArchitectures;
}> {
    const rawPlatform = `${browser.userAgentData?.platform ?? ""} ${browser.platform} ${browser.userAgent}`;
    let platform: keyof typeof desktopPlatforms | undefined;
    if (/\b(?:Mac|Macintosh|MacIntel|macOS)\b/i.test(rawPlatform) && !/\b(?:iPhone|iPad|iPod)\b/i.test(rawPlatform)) {
        platform = "osx";
    } else if (/\bWin(?:dows|32|64)\b/i.test(rawPlatform)) {
        platform = "win";
    } else if (/\bLinux\b/i.test(rawPlatform) && !/\bAndroid\b/i.test(rawPlatform)) {
        platform = "linux";
    }

    let arch: keyof typeof desktopArchitectures | undefined;
    const hints = await browser.userAgentData?.getHighEntropyValues(["architecture", "bitness"]).catch(() => undefined);
    if (hints?.architecture === "arm") {
        arch = "arm64";
    } else if (hints?.architecture === "x86") {
        arch = "x64";
    } else if (platform === "osx") {
        arch = detectMacGpuArch();
    } else if (/\b(?:aarch64|arm64)\b/i.test(rawPlatform)) {
        arch = "arm64";
    } else if (/\b(?:x86_64|x64|amd64|Win64|WOW64)\b/i.test(rawPlatform)) {
        arch = "x64";
    }

    return { platform, arch };
}
