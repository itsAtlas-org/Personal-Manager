// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { expect, test } from "vitest";
import type { LanguageOptions } from "../../lib/types";
import { suggestedSearch } from "./suggestedSearch";

const search = (more: Partial<LanguageOptions> = {}): LanguageOptions => ({
  options: [
    { id: "bge", label: "English", multilingual: false },
    { id: "e5", label: "Multilingual", multilingual: true },
  ],
  selected: "bge",
  has_documents: false,
  ...more,
});

test("PM in another language starts setup with Multilingual, PM in English with what is chosen", () => {
  expect(suggestedSearch(search(), "en")).toBe("bge");
  for (const language of ["de", "hi", "zh-Hans"] as const)
    expect(suggestedSearch(search(), language)).toBe("e5");
});

test("a library with documents keeps the model it was read with", () => {
  expect(suggestedSearch(search({ has_documents: true }), "de")).toBe("bge");
});

test("without a multilingual model the choice stands", () => {
  const one = search({ options: [{ id: "bge", label: "English", multilingual: false }] });
  expect(suggestedSearch(one, "hi")).toBe("bge");
});
