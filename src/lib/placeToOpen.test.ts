// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { placeToOpen } from "./placeToOpen";
import type { DocumentLocation } from "./types";

const place = (
  source_id: string,
  state: DocumentLocation["state"],
  external_ref: string | null = `https://drive.example/${source_id}`,
): DocumentLocation => ({
  source_id,
  state,
  external_ref,
  source_modified_at: null,
  source_parent_folder_name: null,
  source_folder_path: null,
  anchor: source_id === "first",
});

describe("placeToOpen", () => {
  it("keeps to the first copy while it is there", () => {
    expect(placeToOpen([place("first", "ok"), place("second", "ok")])?.source_id).toBe("first");
  });

  it("goes to a copy that is still there when the first is gone or out of reach", () => {
    for (const state of ["source_missing", "unreachable"] as const) {
      expect(placeToOpen([place("first", state), place("second", "ok")])?.source_id).toBe("second");
    }
  });

  it("names none when there is no address to go to", () => {
    expect(placeToOpen([])).toBeNull();
    expect(placeToOpen([place("first", "ok", null)])).toBeNull();
  });
});
