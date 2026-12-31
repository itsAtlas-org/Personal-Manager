// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { defineConfig } from "vite";

export default defineConfig({
  root: "ui",
  // Android's WebView updates itself through the Play Store, so what it runs is new.
  build: { outDir: "../dist", emptyOutDir: true, target: "chrome120", assetsInlineLimit: 0 },
  server: { strictPort: true, fs: { allow: [".."] } },
});
