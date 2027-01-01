// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { expect, it } from "vitest";

import { plainModelName } from "./plainModelName";

it("says a Hugging Face tag as the model's name, and leaves any other id alone", () => {
  expect(plainModelName("hf.co/unsloth/Qwen3.5-9B-GGUF:Q3_K_M")).toBe("Qwen3.5-9B");
  expect(plainModelName("hf.co/lab/Four-4B")).toBe("Four-4B");
  expect(plainModelName("qwen3.5:9b")).toBe("qwen3.5:9b");
  expect(plainModelName("lab/four-gguf")).toBe("lab/four-gguf");
});
