#!/usr/bin/env bash
set -euo pipefail

if [[ "$(uname -s)" != "Darwin" ]]; then
    echo "This installer only supports macOS." >&2
    exit 1
fi

if ! command -v node >/dev/null 2>&1; then
    echo "Node.js 24+ is required." >&2
    exit 1
fi

if (( $(node -p 'process.versions.node.split(".")[0]') < 24 )); then
    echo "Node.js 24+ is required (found $(node -v))." >&2
    exit 1
fi

workdir="$(mktemp -d)"
trap 'rm -rf "$workdir"' EXIT

curl -fsSL https://github.com/AasishDairelSahayaGrinspan/DiscordPhoenixFree/archive/refs/heads/main.tar.gz |
    tar -xz -C "$workdir"
cd "$workdir/DiscordPhoenixFree-main"

if [[ $# -eq 0 ]]; then
    set -- --force --open
fi
node scripts/patchDesktop.ts "$@"
