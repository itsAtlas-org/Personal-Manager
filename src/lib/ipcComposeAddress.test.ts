// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The composer's wrapper names the right command and sends exactly its argument.

import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeMock = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (cmd: string, args?: Record<string, unknown>) => invokeMock(cmd, args),
  Channel: class {},
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn() }));

const { composeAddress } = await import("./ipc");

beforeEach(() => {
  invokeMock.mockReset();
  invokeMock.mockResolvedValue(undefined);
});

describe("composeAddress", () => {
  it("composes from the parts", async () => {
    await composeAddress({ street: "1 Example Road", extended: "Flat 2" });
    expect(invokeMock).toHaveBeenCalledWith("compose_address", {
      parts: { street: "1 Example Road", extended: "Flat 2" },
    });
  });
});
