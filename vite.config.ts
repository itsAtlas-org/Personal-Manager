// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// @ts-expect-error process is a nodejs global
const host = process.env.TAURI_DEV_HOST;

// https://vite.dev/config/
export default defineConfig(async () => ({
  plugins: [react(), tailwindcss()],

  // Scan only PM's own page for dependencies to pre-bundle. Vite's default is every *.html under
  // the root, which wanders into mods/*/src, tests/mod-fixtures/*/src and tests/sealed-frame/*,
  // pages their own pipelines build (with `inline-worker:` imports this scan cannot resolve). The
  // scan then failed, pre-bundling ran late, and the forced reload could leave the window white.
  // The calendar pop-out and the briefing window are query strings on this one page.
  optimizeDeps: { entries: ["index.html"] },

  // A font is never inlined. Vite turns any asset under 4 KB into a `data:` URI, which caught twelve
  // small font files: both formats of the five Cyrillic Extended faces, and the woff2 of JetBrains
  // Mono's two Vietnamese ones. PM's content security policy (tauri.conf.json) has no
  // `font-src data:`, and should not grow one, so a built PM refused all twelve at launch. Cyrillic
  // Extended had nothing left to load and fell back to a system font; Vietnamese still had its
  // larger woff. `tauri dev` never showed it: the dev server does not inline. Everything else keeps
  // Vite's default (a small image may be inlined: `img-src` allows `data:`). A mod's build inlines
  // nothing at all (mods/vite.config.ts).
  build: {
    assetsInlineLimit: (file: string) => (/\.woff2?$/i.test(file) ? false : undefined),
  },

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  //
  // 1. prevent Vite from obscuring rust errors
  clearScreen: false,
  // 2. tauri expects a fixed port, fail if that port is not available
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      // 3. tell Vite to ignore watching `src-tauri`
      ignored: ["**/src-tauri/**"],
    },
  },
}));
