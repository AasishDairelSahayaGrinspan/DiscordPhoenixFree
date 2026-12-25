<script lang="ts">
    import { onDestroy, onMount } from "svelte";

    import { architectures, platforms } from "../../desktop/download.ts";
    import { detectDesktopTarget } from "../browser/architecture.ts";
    import { saveDownload } from "../browser/saveDownload.ts";
    import type { DesktopMessage, DesktopPhase, DesktopRequest } from "../workers/desktop.worker.ts";

    const macCliCommand = "node scripts/patchDesktop.ts --force --open";
    const macZipFixCommand = [
        'APP="Discord Development.app"',
        'rm -f "$APP/Contents/embedded.provisionprofile" "$APP/Contents/CodeResources"',
        'xattr -dr com.apple.quarantine "$APP"',
        "cat <<'EOF' > /tmp/phoenix-entitlements.plist",
        '<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict><key>com.apple.security.cs.disable-library-validation</key><true/><key>com.apple.security.cs.allow-jit</key><true/><key>com.apple.security.cs.allow-unsigned-executable-memory</key><true/><key>com.apple.security.network.client</key><true/><key>com.apple.security.device.audio-input</key><true/><key>com.apple.security.device.camera</key><true/></dict></plist>',
        "EOF",
        'codesign --force --sign - --entitlements /tmp/phoenix-entitlements.plist "$APP" && rm -f /tmp/phoenix-entitlements.plist',
        'rm -rf "/Applications/$APP" && mv "$APP" "/Applications/$APP" && open "/Applications/$APP"'
    ].join(" && ");

    let platform = $state<DesktopRequest["platform"]>("osx");
    let arch = $state<DesktopRequest["arch"]>("arm64");
    let platformEdited = false;
    let archEdited = false;
    let experiments = $state(true);
    const steps: { id: DesktopPhase; label: string }[] = [
        { id: "downloading", label: "Download" },
        { id: "patching", label: "Patch" },
        { id: "packaging", label: "Package" }
    ];
    const phaseOrder: Record<DesktopPhase, number> = {
        connecting: 0,
        downloading: 1,
        patching: 2,
        packaging: 3
    };

    let status = $state("");
    let phase = $state<DesktopPhase>("connecting");
    let loaded = $state(0);
    let error = $state("");
    let warnings = $state<string[]>([]);
    let download = $state<{ url: string; filename: string; durationMs: number }>();
    let packageInfo = $state<{ version: string; filename: string; size: number }>();
    let copied = $state<"" | "cli" | "zip">("");
    let worker: Worker | undefined;

    $effect(() => {
        const targetPlatform = platform;
        const targetArch = arch;
        const controller = new AbortController();
        packageInfo = undefined;
        const query = new URLSearchParams({ platform: targetPlatform, arch: targetArch, info: "1" });
        fetch(`/api/desktop?${query}`, { signal: controller.signal })
            .then(response => (response.ok ? response.json() : undefined))
            .then((info: { version?: unknown; filename?: unknown; size?: unknown } | undefined) => {
                if (
                    typeof info?.version === "string" &&
                    typeof info.filename === "string" &&
                    typeof info.size === "number"
                ) {
                    packageInfo = { version: info.version, filename: info.filename, size: info.size };
                }
            })
            .catch(() => {});
        return () => controller.abort();
    });

    function formatSize(bytes: number) {
        if (bytes < 1024 * 1024) {
            return `${Math.round(bytes / 1024)} KiB`;
        }
        return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
    }

    async function copyCommand(kind: "cli" | "zip", value: string) {
        try {
            await navigator.clipboard.writeText(value);
            copied = kind;
            setTimeout(() => {
                if (copied === kind) {
                    copied = "";
                }
            }, 1800);
        } catch {
            // Clipboard API blocked; user can select text directly.
        }
    }

    function finish() {
        worker?.terminate();
        worker = undefined;
        status = "";
        phase = "connecting";
        loaded = 0;
    }

    function cancel() {
        finish();
        error = "";
    }

    function submit(event: SubmitEvent) {
        event.preventDefault();
        if (worker) {
            return;
        }
        if (download) {
            URL.revokeObjectURL(download.url);
            download = undefined;
        }
        error = "";
        warnings = [];
        phase = "connecting";
        loaded = 0;
        status = "Connecting to Discord CDN…";
        try {
            worker = new Worker(new URL("../workers/desktop.worker.ts", import.meta.url), { type: "module" });
            worker.onmessage = ({ data }: MessageEvent<DesktopMessage>) => {
                if ("status" in data) {
                    phase = data.phase;
                    status = data.status;
                    if (data.loaded !== undefined) {
                        loaded = data.loaded;
                    }
                    return;
                }
                if ("warning" in data) {
                    warnings.push(data.warning);
                    return;
                }
                finish();
                if ("error" in data) {
                    error = data.error;
                    return;
                }
                const saved = saveDownload(data.zip, data.filename);
                download = { ...saved, durationMs: data.durationMs };
            };
            worker.onerror = event => {
                error = event.message || "The desktop download worker stopped.";
                finish();
            };
            worker.postMessage({ platform, arch, experiments } satisfies DesktopRequest);
        } catch (cause) {
            error = cause instanceof Error ? cause.message : "Could not start the desktop download.";
            finish();
        }
    }

    onMount(async () => {
        const detected = await detectDesktopTarget(navigator);
        if (detected.platform && !platformEdited && !status) {
            platform = detected.platform;
        }
        if (detected.arch && !archEdited && !status) {
            arch = detected.arch;
        }
    });

    onDestroy(() => {
        worker?.terminate();
        if (download) {
            URL.revokeObjectURL(download.url);
        }
    });
</script>

<form onsubmit={submit}>
    <div class="form-fields">
        <label>
            Operating system
            <select bind:value={platform} disabled={!!status} onchange={() => (platformEdited = true)}>
                {#each Object.entries(platforms) as [value, label]}
                    <option {value}>{label}</option>
                {/each}
            </select>
        </label>
        <label>
            Architecture
            <select bind:value={arch} disabled={!!status} onchange={() => (archEdited = true)}>
                {#each Object.entries(architectures) as [value, label]}
                    <option {value}>{label}</option>
                {/each}
            </select>
        </label>
    </div>

    {#if packageInfo}
        <p class="package-meta">
            <span class="badge">Latest</span>
            <span>v{packageInfo.version} · {formatSize(packageInfo.size)} download</span>
        </p>
    {/if}

    <label class="experiments-option">
        <input type="checkbox" bind:checked={experiments} disabled={!!status} />
        <span>Enable Discord Experiments in Settings</span>
    </label>

    <div class="actions">
        <button type="submit" disabled={!!status}>
            {#if !status}
                Build patched {platforms[platform]} ({architectures[arch]}) ZIP
            {:else if phase === "patching"}
                Patching binary…
            {:else if phase === "packaging"}
                Packaging ZIP…
            {:else}
                Downloading…
            {/if}
        </button>
        {#if status}
            <button type="button" class="cancel-btn" onclick={cancel}>Cancel</button>
        {/if}
    </div>

    {#if status}
        <div class="progress-card">
            <div class="phase-steps" aria-hidden="true">
                {#each steps as step}
                    {@const current = phaseOrder[phase]}
                    {@const order = phaseOrder[step.id]}
                    <span class="phase-step" class:active={current === order} class:done={current > order}>
                        {current > order ? "✓ " : ""}{step.label}
                    </span>
                {/each}
            </div>
            <div class="progress-header">
                <small role="status">
                    {#if phase === "patching"}
                        Patching Discord Phoenix…
                    {:else if phase === "packaging"}
                        Packaging ZIP archive…
                    {:else if phase === "downloading"}
                        Downloading &amp; extracting…
                    {:else}
                        Connecting to Discord CDN…
                    {/if}
                </small>
                {#if phase === "downloading" && loaded > 0}
                    <small class="progress-bytes">{formatSize(loaded)} received</small>
                {:else if phase === "patching"}
                    <small class="progress-bytes">Modifying binary in memory</small>
                {:else if phase === "packaging"}
                    <small class="progress-bytes">Finalizing archive</small>
                {/if}
            </div>
            <progress aria-label="Desktop patch progress"></progress>
            <small class="progress-detail">{status}</small>
        </div>
    {/if}

    {#if error}
        <div class="callout callout-error" role="alert">{error}</div>
    {/if}

    {#each warnings as warning}
        <div class="callout callout-warn" role="status">{warning}</div>
    {/each}

    {#if download}
        <div class="callout callout-success">
            <span>Ready in {(download.durationMs / 1000).toFixed(1)}s</span>
            <a href={download.url} download={download.filename}>Save {download.filename}</a>
        </div>
    {/if}

    {#if platform === "osx"}
        <div class="mac-guide">
            <div class="mac-guide-head">
                <strong>macOS Install &amp; Code-Signing</strong>
                <span class="badge">Gatekeeper + /Applications</span>
            </div>
            <p class="mac-note">
                Patching modifies Mach-O code pages, which invalidates Discord's Apple signature. For a true native
                install straight into <code>/Applications</code> (auto-signed &amp; quarantine-free), run the local CLI:
            </p>
            <div class="cmd-row">
                <code class="inline-cmd">{macCliCommand}</code>
                <button type="button" class="copy-btn" onclick={() => copyCommand("cli", macCliCommand)}>
                    {copied === "cli" ? "Copied" : "Copy"}
                </button>
            </div>
            <p class="mac-note">
                Downloaded the browser ZIP instead? Extract it, open Terminal in that folder, and run:
            </p>
            <div class="cmd-row">
                <code class="inline-cmd">{macZipFixCommand}</code>
                <button type="button" class="copy-btn" onclick={() => copyCommand("zip", macZipFixCommand)}>
                    {copied === "zip" ? "Copied" : "Copy"}
                </button>
            </div>
        </div>
    {:else}
        <p class="hint">
            Extract the downloaded ZIP keeping all files together, then launch
            <strong>{platform === "win" ? "DiscordDevelopment.exe" : "DiscordDevelopment"}</strong>.
        </p>
    {/if}
</form>

<style>
    .experiments-option {
        display: flex;
        align-items: center;
        gap: 0.6rem;
        padding: 0.65rem 0.85rem;
        border: 1px solid var(--border);
        border-radius: 0.6rem;
        background: var(--panel-subtle);
        font-weight: 500;
        cursor: pointer;
    }

    .package-meta {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 0.45rem;
        margin: -0.35rem 0 0;
        color: var(--muted);
        font-size: 0.78rem;
        font-variant-numeric: tabular-nums;
    }

    .actions {
        display: flex;
        gap: 0.6rem;
    }

    .actions button[type="submit"] {
        flex: 1;
    }

    .cancel-btn {
        border: 1px solid var(--border-strong);
        background: var(--surface);
        color: var(--text);
    }

    .cancel-btn:hover:not(:disabled) {
        border-color: var(--accent);
        background: var(--panel-subtle);
    }

    .experiments-option input {
        width: 1.05rem;
        height: 1.05rem;
        margin: 0;
        accent-color: var(--accent);
    }

    .progress-card {
        display: grid;
        gap: 0.5rem;
        padding: 0.85rem 0.95rem;
        border: 1px solid var(--border);
        border-radius: 0.7rem;
        background: var(--panel-subtle);
    }

    .phase-steps {
        display: flex;
        flex-wrap: wrap;
        gap: 0.4rem;
    }

    .phase-step {
        padding: 0.16rem 0.55rem;
        border-radius: 999px;
        border: 1px solid var(--border);
        background: var(--surface);
        color: var(--muted);
        font-size: 0.72rem;
        font-weight: 600;
    }

    .phase-step.active {
        border-color: var(--accent);
        background: color-mix(in srgb, var(--accent) 14%, transparent);
        color: var(--accent);
    }

    .phase-step.done {
        border-color: color-mix(in srgb, #34c759 45%, transparent);
        background: color-mix(in srgb, #34c759 12%, transparent);
        color: #34c759;
    }

    .progress-header {
        display: flex;
        flex-wrap: wrap;
        justify-content: space-between;
        gap: 0.35rem 0.75rem;
        font-size: 0.84rem;
        font-weight: 600;
    }

    .progress-bytes {
        color: var(--muted);
        font-weight: 500;
        font-variant-numeric: tabular-nums;
    }

    .progress-detail {
        color: var(--muted);
        font-size: 0.76rem;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

    progress {
        display: block;
        width: 100%;
        height: 0.45rem;
        accent-color: var(--accent);
    }

    .callout {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 0.5rem;
        padding: 0.75rem 0.95rem;
        border-radius: 0.65rem;
        font-size: 0.86rem;
        line-height: 1.45;
        overflow-wrap: anywhere;
    }

    .callout-error {
        border: 1px solid color-mix(in srgb, #ff3b30 45%, transparent);
        background: color-mix(in srgb, #ff3b30 12%, transparent);
    }

    .callout-warn {
        border: 1px solid color-mix(in srgb, #ff9f0a 45%, transparent);
        background: color-mix(in srgb, #ff9f0a 12%, transparent);
    }

    .callout-success {
        border: 1px solid color-mix(in srgb, #34c759 45%, transparent);
        background: color-mix(in srgb, #34c759 12%, transparent);
    }

    .callout-success a {
        color: var(--accent);
        font-weight: 600;
    }

    .mac-guide {
        display: grid;
        gap: 0.65rem;
        padding: 0.95rem 1rem;
        border: 1px solid var(--border);
        border-radius: 0.8rem;
        background: var(--panel-subtle);
    }

    .mac-guide-head {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 0.5rem;
        font-size: 0.88rem;
    }

    .badge {
        padding: 0.15rem 0.55rem;
        border-radius: 999px;
        border: 1px solid var(--border);
        background: var(--surface);
        color: var(--muted);
        font-size: 0.72rem;
        font-weight: 600;
    }

    .mac-note,
    .hint {
        margin: 0;
        font-size: 0.84rem;
        line-height: 1.5;
        color: var(--muted);
    }

    .mac-note code {
        display: inline;
        padding: 0.1rem 0.35rem;
        margin: 0;
        font-size: 0.78rem;
    }

    .cmd-row {
        display: grid;
        grid-template-columns: minmax(0, 1fr) auto;
        gap: 0.5rem;
        align-items: start;
    }

    .inline-cmd {
        display: block;
        margin: 0;
        padding: 0.55rem 0.75rem;
        border: 1px solid var(--border);
        border-radius: 0.55rem;
        background: var(--code-bg);
        font-family: "SF Mono", ui-monospace, SFMono-Regular, Menlo, monospace;
        font-size: 0.76rem;
        line-height: 1.45;
        white-space: nowrap;
        overflow-x: auto;
        user-select: all;
    }

    .copy-btn {
        min-height: 2.2rem;
        padding: 0 0.75rem;
        border: 1px solid var(--border-strong);
        border-radius: 0.55rem;
        background: var(--surface);
        color: var(--text);
        font-size: 0.78rem;
        font-weight: 600;
    }

    .copy-btn:hover:not(:disabled) {
        background: var(--panel-subtle);
        border-color: var(--accent);
    }
</style>
