# [DiscordPhoenixFree](https://discord-phoenix-free.aasishdairel.workers.dev/)

A fast, zero-dependency binary patcher for **Discord Phoenix** (Desktop: macOS, Linux, Windows & Android) — running **100% client-side** in browser Web Workers or locally with Node.js 24+.

**Live Web App:** https://discord-phoenix-free.aasishdairel.workers.dev/

It downloads official Phoenix builds directly from Discord's CDN (or Discord's Android Alpha splits), removes the account access gate, enables Experiments in Settings (desktop), restores Android Rich Presence via `RpcCacheProvider`, and on **macOS** automatically strips restricted Apple entitlements, ad-hoc re-signs, clears Gatekeeper quarantine, and installs directly to `/Applications/Discord Development.app`.

---

## Highlights & Speed Optimizations

Everything runs locally on your machine or inside a browser Web Worker — the Cloudflare Worker server only proxies downloads.

- **~3.9× faster desktop binary patching** — measured on a real 453 MB macOS `x86_64` Mach-O binary (`9.4s` → `2.4s`):
    - **Single-pass Horspool-2 x64 scanner** (`src/native/references.ts`) avoids millions of JS↔C++ `indexOf` crossings and scans `.text` in one pass.
    - **Shared `openNativeImage()` context** (`src/native/image.ts`) parses headers and unwind / `LC_FUNCTION_STARTS` tables once for both access-gate and Experiments patching.
    - **Combined `.text` pass** (`src/desktop/experiments/settings.ts`) merges host gate and settings title reference scans into a single sweep, with hoisted `DataView` hot loops.
    - **Dynamic experiment discovery** (`src/native/host.ts`) matches `YYYY-MM-phoenix-app-access(-desktop)?` in one `.rodata` pass and materializes ELF64 `APS2` packed relocations once instead of per experiment.
- **Zero-disk-temp desktop streaming** — `scripts/patchDesktop.ts` pipes `full.distro` straight through `DecompressionStream("brotli")` into tar extraction while verifying SHA-256 before committing the staging folder.
- **Faster Android APK builds** — patches `.so` libraries, `classes*.dex`, `AndroidManifest.xml`, and `resources.arsc` concurrently, uses single-allocation `StringPool.write()`, and hashes APK Signature Scheme v2 chunks concurrently.
- **First-class macOS experience** — Rosetta-aware `arm64`/`x64` detection, automatic entitlement sanitization & ad-hoc `codesign` with strict verification, `xattr` quarantine removal, direct `/Applications/Discord Development.app` install, and a macOS-inspired Web UI with auto-detection and live progress bars.

---

## Prerequisites

| Use case                                       | Requirements                                                                                                                                                                                                                                                            |
| :--------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Local CLI (Desktop & Android)**              | [Node.js 24 or newer](https://nodejs.org/en/download) — runs TypeScript directly with built-in Brotli streaming and zero `pnpm install` needed                                                                                                                          |
| **macOS Auto-Sign & Install**                  | **macOS 13 (Ventura) or newer** (required by Discord Phoenix). Built-in system tools (`codesign`, `xattr`, `plutil`, `sysctl`, `open`) are used automatically — no Xcode required. Installs to `/Applications` (or `~/Applications` if `/Applications` is not writable) |
| **Web UI (Local Dev / Self-Hosting)**          | [pnpm 12+](https://pnpm.io/) (or Corepack enabled) for `pnpm dev` / `pnpm build`; Cloudflare account for `pnpm deploy`                                                                                                                                                  |
| **Linux AppImage Patching** _(optional)_       | `squashfs-tools` (`unsquashfs` and `mksquashfs`) — only needed for `.AppImage` inputs in `scripts/patchExperimentSettings.ts`                                                                                                                                           |
| **Rebuilding `RpcCacheProvider`** _(optional)_ | Java 11+ (`javac`) and Android SDK Build-Tools (`d8`) — only needed if editing `rpc-cache/RpcCacheProvider.java` (a prebuilt `rpc-cache/classes.dex` is already included)                                                                                               |

---

## Quick Start (macOS — Recommended)

1. Install [Node.js 24 or newer](https://nodejs.org/en/download).
2. Clone this repo (or download the [source zip](https://github.com/AasishDairelSahayaGrinspan/DiscordPhoenixFree/archive/refs/heads/main.zip) and extract it):

```sh
git clone https://github.com/AasishDairelSahayaGrinspan/DiscordPhoenixFree.git
cd DiscordPhoenixFree
```

3. Patch, sign, install to `/Applications`, and launch in one command:

```sh
node scripts/patchDesktop.ts --force --open
```

### What happens automatically on macOS

Patching modifies Mach-O code pages, which invalidates Discord's official Apple Developer ID signature. `scripts/patchDesktop.ts` handles every macOS step automatically (`scripts/lib/macos.ts`):

1. **Rosetta-aware architecture detection** — picks native `arm64` on Apple Silicon even inside a Rosetta `x86_64` terminal, and `x64` on Intel Macs.
2. **Removes `Contents/embedded.provisionprofile` and stale `Contents/CodeResources`** — avoids AMFI rejections tied to Discord's Apple Team ID (`53Q6R32WPB`).
3. **Sanitizes entitlements** — strips team-restricted keys (`com.apple.application-identifier`, `com.apple.developer.*`, `com.apple.private.*`, `keychain-access-groups`, `aps-environment`) while keeping required safe capabilities (`com.apple.security.cs.disable-library-validation`, `allow-jit`, `allow-unsigned-executable-memory`, `network.client`, `audio-input`, `camera`).
4. **Ad-hoc signs & strictly verifies** — signs `Discord Development.app` with `/usr/bin/codesign` (falling back to inside-out signing of nested `.dylib`, `.framework`, and helper `.app` bundles if needed) and verifies via `codesign --verify --deep --strict`.
5. **Clears Gatekeeper quarantine** — runs `xattr -dr com.apple.quarantine`.
6. **Installs directly to `/Applications/Discord Development.app`** (or `~/Applications/Discord Development.app` if `/Applications` is not writable) so it appears immediately in Finder Applications, Spotlight, and Launchpad.

### If you downloaded the macOS ZIP from the Web UI

Extract the ZIP, open Terminal in the extracted folder, and run:

```sh
APP="Discord Development.app"
rm -f "$APP/Contents/embedded.provisionprofile" "$APP/Contents/CodeResources"
xattr -dr com.apple.quarantine "$APP"
cat <<'EOF' > /tmp/phoenix-entitlements.plist
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>com.apple.security.cs.disable-library-validation</key><true/>
<key>com.apple.security.cs.allow-jit</key><true/>
<key>com.apple.security.cs.allow-unsigned-executable-memory</key><true/>
<key>com.apple.security.network.client</key><true/>
<key>com.apple.security.device.audio-input</key><true/>
<key>com.apple.security.device.camera</key><true/>
</dict></plist>
EOF
codesign --force --sign - --entitlements /tmp/phoenix-entitlements.plist "$APP"
rm -f /tmp/phoenix-entitlements.plist
rm -rf "/Applications/$APP" && mv "$APP" "/Applications/$APP"
open "/Applications/$APP"
```

---

## CLI Usage

### Desktop (`scripts/patchDesktop.ts`)

```sh
node scripts/patchDesktop.ts [options]
```

| Flag                         | Description                                                                 |
| :--------------------------- | :-------------------------------------------------------------------------- |
| `--platform linux\|osx\|win` | Target OS (defaults to host OS)                                             |
| `--architecture x64\|arm64`  | Target CPU architecture (Rosetta-aware on macOS)                            |
| `--output PATH`              | Output directory, `.app` bundle, or `FILE.zip`                              |
| `--force`, `-f`              | Overwrite an existing output file, app bundle, or directory                 |
| `--open`, `-o`               | Launch `Discord Development.app` after installing (macOS)                   |
| `--no-install`               | On macOS, extract to a local folder instead of `/Applications`              |
| `--no-sign`                  | On macOS, skip automatic entitlement sanitization and ad-hoc signing        |
| `--no-experiments`           | Skip enabling Experiments in Settings                                       |
| `--compress`                 | Deflate-compress entries when writing a `.zip` (default is fast store mode) |
| `--input FILE.distro`        | Patch a local `full.distro` archive offline                                 |
| `--sha256 HASH`              | Verify `--input` using a 64-char hex or `sha256-<base64>` SRI digest        |

| Platform | Default output / executable                                     |
| :------- | :-------------------------------------------------------------- |
| macOS    | `/Applications/Discord Development.app`                         |
| Linux    | `discord-phoenix-<version>-linux-<arch>/bin/DiscordDevelopment` |
| Windows  | `discord-phoenix-<version>-win-<arch>/DiscordDevelopment.exe`   |

### Standalone Experiments Patcher (`scripts/patchExperimentSettings.ts`)

Enable Experiments in Settings on an already-unlocked executable or Linux AppImage (`squashfs-tools` required for AppImages):

```sh
node scripts/patchExperimentSettings.ts ./DiscordPhoenix.AppImage ./output
```

### Android (`scripts/patchAndroid.ts`)

```sh
node scripts/patchAndroid.ts \
  --architecture arm64_v8a \
  --density xxhdpi \
  --language en \
  --package com.discord.phoenix \
  --output phoenix.apk
```

---

## Web UI & Cloudflare Workers Deployment

Built with **Astro 7**, **Svelte 5**, and **Cloudflare Workers**.

```sh
pnpm install
pnpm dev      # Start local dev server
pnpm test     # Run type checks (wrangler types + astro check) and oxfmt check
pnpm build    # Build static client + Cloudflare Worker server
pnpm deploy   # Deploy to Cloudflare Workers
```

---

## Credits

Based on [Vendicated/DiscordPhoenixPatcher](https://github.com/Vendicated/DiscordPhoenixPatcher).
