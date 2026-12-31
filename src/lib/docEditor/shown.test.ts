// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Everything in the page that starts PM again, or ends it, asks about unsaved text first (#1135). A quit
// from outside the page is the backend's to hold (src-tauri/src/unsaved.rs).

import { expect, it } from "vitest";

const RAW = import.meta.glob("../../**/*.{ts,tsx}", {
  query: "?raw",
  import: "default",
  eager: true,
}) as Record<string, string>;

/** Every line that starts the page or PM again, or ends PM, and where it asks. A new one has to ask with
 *  `beforeLosingText` before it is added here. */
const ENDS: Record<string, number> = {
  // The reload key of a dev build asks itself. The other is VaultJoin's `onJoined`: its form asks.
  "App.tsx": 2,
  // "Delete PM data" asks, and the wipe then closes the editor: "Close PM", and a reload.
  "components/RemovePmData.tsx": 2,
  // Joining, deleting and leaving a shared vault: each button asks.
  "components/VaultCard.tsx": 3,
  // Starting PM again after a change of the vault that stopped: the button asks.
  "components/VaultChange.tsx": 1,
  // Leaving the vault for this account's own, giving up on one that can't be put right, and starting fresh:
  // each button asks.
  "components/VaultOpenError.tsx": 3,
  "components/VaultUnlock.tsx": 1,
  // The switch asks. "Continue" is what comes after it, with the vault already switched.
  "components/backup/RestoredVaultCard.tsx": 2,
  "components/ui/ErrorBoundary.tsx": 1,
  // Another language: the button asks, and every window then reads its page again.
  "lib/changeLanguage.ts": 1,
  // Asks before each step (useUpdater.test.tsx).
  "lib/useUpdater.ts": 1,
};

it("nothing reloads, restarts or exits PM without asking first", () => {
  const ends = /\blocation\s*\.\s*(reload|replace|assign)\s*\(|\brelaunch\(|(?<![.\w])exit\(/g;
  const found: Record<string, number> = {};
  for (const [path, raw] of Object.entries(RAW)) {
    if (/\.test\.tsx?$/.test(path) || path.endsWith("/changelog.ts")) continue;
    const text = raw.replace(/^\s*(\/\/|\/?\*).*$/gm, "");
    const count = [...text.matchAll(ends)].length;
    if (!count) continue;
    // Vite names each file from here, as briefly as it can.
    const name = new URL(path, "file:///lib/docEditor/").pathname.slice(1);
    found[name] = count;
    // VaultJoin.tsx asks for App.tsx's, and is held to it below.
    expect(text, name).toContain("beforeLosingText(");
  }
  expect(found).toEqual(ENDS);
  expect(RAW["../../components/VaultJoin.tsx"]).toContain(
    'beforeLosingText("restart", () => void join())',
  );
});
