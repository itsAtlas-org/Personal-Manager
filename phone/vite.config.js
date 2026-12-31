// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { readFileSync } from "node:fs";
import { defineConfig } from "vite";

const { version } = JSON.parse(readFileSync(new URL("src-tauri/tauri.conf.json", import.meta.url)));

export default defineConfig({
  root: "ui",
  define: { VERSION: JSON.stringify(version) },
  // Android's WebView updates itself through the Play Store, so what it runs is new.
  build: { outDir: "../dist", emptyOutDir: true, target: "chrome120", assetsInlineLimit: 0 },
  server: { strictPort: true, fs: { allow: [".."] } },
});
