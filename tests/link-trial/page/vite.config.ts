// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { defineConfig } from "vitest/config";

export default defineConfig(({ mode }) => ({
  root: ".",
  // Loro's usual build for browsers fetches its WebAssembly while the page stands still, in a way that the
  // bundler breaks. This one is started by hand (src/libs.ts). Under Node, in the tests, neither is used.
  resolve: {
    alias: mode === "test" ? [] : [{ find: /^loro-crdt$/, replacement: "loro-crdt/web" }],
  },
  base: "./",
  build: {
    target: "es2023",
    outDir: "dist",
    // Kept as files, so that the security rules need no data: addresses for code.
    assetsInlineLimit: 0,
    chunkSizeWarningLimit: 4000,
  },
  test: { include: ["src/**/*.test.ts"] },
}));
