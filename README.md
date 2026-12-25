# [DiscordPhoenixFree](https://discord-phoenix-free.aasishdairel.workers.dev/)

Client-side and CLI binary patcher for **Discord Phoenix** (macOS, Linux, Windows, Android). Removes the access gate, enables Experiments in Settings, restores Android RPC, and on macOS auto-signs, clears quarantine, and installs to `/Applications/Discord Development.app`.

**Web App:** https://discord-phoenix-free.aasishdairel.workers.dev/

## Prerequisites

- **CLI:** [Node.js 24+](https://nodejs.org/en/download) (no `pnpm install` needed)
- **macOS:** macOS 13+ (uses built-in `codesign`, `xattr`, `plutil`, `sysctl`, `open`)
- **Web UI / Deploy:** `pnpm` 12+ and a Cloudflare account (only if self-hosting)
- **Optional:** `squashfs-tools` for Linux AppImages; Java 11+ & Android `d8` only if editing `rpc-cache/RpcCacheProvider.java`

## Quick Start

On macOS, install and launch in one line (requires Node.js 24+):

```sh
curl -fsSL https://raw.githubusercontent.com/AasishDairelSahayaGrinspan/DiscordPhoenixFree/main/scripts/install-macos.sh | bash
```

Or clone locally:

```sh
git clone https://github.com/AasishDairelSahayaGrinspan/DiscordPhoenixFree.git
cd DiscordPhoenixFree
```

### Desktop (macOS / Linux / Windows)

```sh
node scripts/patchDesktop.ts --force --open
```

- **macOS:** detects native `arm64`/`x64` (Rosetta-aware), sanitizes entitlements, ad-hoc signs, clears quarantine, installs to `/Applications/Discord Development.app` (or `~/Applications`), and launches it.
- **Linux / Windows:** extracts the patched app to `discord-phoenix-<version>-<platform>-<arch>`.
- Common flags: `--check` (macOS: check installed version), `--platform linux|osx|win`, `--architecture x64|arm64`, `--output PATH` (use `.zip` for an archive), `--no-install`, `--no-sign`, `--no-experiments`, `--input FILE.distro --sha256 HASH`.

### macOS ZIP Fix (if downloaded from the Web App)

Extract the ZIP, open Terminal in that folder, and run:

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

### Android

```sh
node scripts/patchAndroid.ts --architecture arm64_v8a --density xxhdpi --language en --package com.discord.phoenix --output phoenix.apk
```

### Standalone Experiments Patcher

```sh
node scripts/patchExperimentSettings.ts ./DiscordPhoenix.AppImage ./output
```

## Web UI Development

```sh
pnpm install
pnpm dev      # Local dev server
pnpm test     # Type checks and formatting check
pnpm deploy   # Build and deploy to Cloudflare Workers
```

## Credits

Based on [Vendicated/DiscordPhoenixPatcher](https://github.com/Vendicated/DiscordPhoenixPatcher).
