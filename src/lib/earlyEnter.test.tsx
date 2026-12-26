// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EARLY_ENTER_MS, useEarlyEnter } from "./earlyEnter";

afterEach(() => vi.restoreAllMocks());

describe("useEarlyEnter", () => {
  it("is too soon only for a guarded form, and only at first", () => {
    const now = vi.spyOn(performance, "now").mockReturnValue(1000);
    const guarded = renderHook(() => useEarlyEnter(true));
    const other = renderHook(() => useEarlyEnter(false));
    expect(other.result.current()).toBe(false);
    now.mockReturnValue(1000 + EARLY_ENTER_MS - 1);
    // Timed from when the form opened, not from its last render.
    guarded.rerender();
    expect(guarded.result.current()).toBe(true);
    now.mockReturnValue(1000 + EARLY_ENTER_MS);
    expect(guarded.result.current()).toBe(false);
  });
});
