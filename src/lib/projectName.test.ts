// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { afterEach, describe, expect, it } from "vitest";

import { setWords } from "../kit/lib/words";
import { projectName, storedProjectName, UNSORTED } from "./projectName";

afterEach(() => setWords("en", {}));

describe("PM's inbox in another language", () => {
  it("is shown under PM's word and stored under the English one", () => {
    setWords("de", { Unsorted: "Unsortiert" });
    expect(projectName(UNSORTED)).toBe("Unsortiert");
    expect(storedProjectName(" unsortiert ")).toBe(UNSORTED);
    expect(projectName("Garten")).toBe("Garten");
    expect(storedProjectName(" Garten ")).toBe("Garten");
  });

  it("stays as it was in English", () => {
    expect(projectName(UNSORTED)).toBe("Unsorted");
    expect(storedProjectName("unsorted")).toBe(UNSORTED);
  });
});
