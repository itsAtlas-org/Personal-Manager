// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { applyTheme } from "../../../../src/kit/design/tokens";
import { start } from "./app";

const dark = matchMedia("(prefers-color-scheme: dark)");
const look = () =>
  applyTheme(
    document.documentElement,
    "daybook",
    dark.matches ? "dark" : "light",
    "ink",
    "standard",
  );
look();
dark.addEventListener("change", look);

const place = document.getElementById("app")!;
if (import.meta.env.MODE === "pretend") {
  // Two tabs of a browser instead of two computers, to work on the page.
  const { pretendEngine } = await import("./engine.pretend");
  start(place, pretendEngine());
} else {
  const { tauriEngine } = await import("./engine.tauri");
  start(place, tauriEngine());
}
