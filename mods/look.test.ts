// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { chosenOverLook, olderPmVars } from "./look";

const OLD = {
  "--bg": "oklch(0.2 0 0)",
  "--ink": "oklch(0.9 0 0)",
  "--ui": "Atkinson",
  "--accent": "oklch(0.7 0.1 40)",
  "--accent-ink": "oklch(0.1 0 0)",
};

describe("a PM older than the looks", () => {
  it("has the card's, the menu's and the hot card's variables worked out from the page's", () => {
    const vars = olderPmVars(OLD, "dark");
    expect(vars["--pp-bg"]).toBe(OLD["--bg"]);
    expect(vars["--mn-ink"]).toBe(OLD["--ink"]);
    expect(vars["--pp-scheme"]).toBe("dark");
    expect(vars["--hc-bg"]).toBe(OLD["--accent"]);
    expect(vars["--hc-ink"]).toBe(OLD["--accent-ink"]);
    expect(vars["--num"]).toBe("Atkinson");
  });

  it("changes nothing of a newer PM's, or of a theme that says too little", () => {
    const newer = { ...OLD, "--pp-bg": "oklch(0.3 0 0)" };
    expect(olderPmVars(newer, "dark")).toBe(newer);
    const bare = { "--bg": "oklch(0.2 0 0)" };
    expect(olderPmVars(bare, "light")).toBe(bare);
  });
});

describe("what the person chose over the look", () => {
  it("is read only when it is one of the choices there are", () => {
    expect(
      chosenOverLook({ "--pm-motion": "calm", "--pm-corners": "round", "--pm-contrast": "high" }),
    ).toEqual({
      motion: "calm",
      corners: "round",
      font: undefined,
      contrast: "high",
    });
    expect(chosenOverLook({ "--pm-motion": "fast" }).motion).toBeUndefined();
  });
});
