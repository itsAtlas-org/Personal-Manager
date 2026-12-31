// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { expect, it } from "vitest";
import { themeSnapshot, type ModThemeAxes } from "./modTheme";

const AXES: ModThemeAxes = {
  mode: "light",
  system: "daybook",
  accent: "ink",
  colorblind: false,
  depth: "standard",
  reduceMotion: false,
};

it("sends PM's variables, what the person chose over the look, and the region, and nothing else", () => {
  const root = document.createElement("div");
  root.style.setProperty("--bg", "white");
  root.style.color = "red";
  root.dataset.motion = "calm";
  root.dataset.region = "en-GB";
  root.dataset.other = "x";
  expect(themeSnapshot(root, AXES)).toEqual({
    ...AXES,
    vars: { "--bg": "white", "--pm-motion": "calm", "--pm-region": "en-GB" },
  });
  // Outside PM's own app nobody names a region: left out.
  delete root.dataset.region;
  expect(themeSnapshot(root, AXES).vars["--pm-region"]).toBeUndefined();
});
