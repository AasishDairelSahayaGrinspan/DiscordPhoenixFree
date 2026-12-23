import { readFileSync } from "fs";

import cloudflare from "@astrojs/cloudflare";
import svelte from "@astrojs/svelte";
import { defineConfig } from "astro/config";
import { loadEnv } from "vite";

// Set file paths in .env to use https
const { CERT, CERT_KEY } = loadEnv(import.meta.env.NODE_ENV, process.cwd(), "");

export default defineConfig({
    srcDir: "./src/web",
    adapter: cloudflare({ imageService: "passthrough" }),
    session: false,
    integrations: [svelte()],

    server: {
        allowedHosts: import.meta.env.DEV || undefined
    },

    vite: {
        server: {
            https:
                CERT && CERT_KEY
                    ? {
                          cert: readFileSync(CERT),
                          key: readFileSync(CERT_KEY)
                      }
                    : undefined
        }
    }
});
