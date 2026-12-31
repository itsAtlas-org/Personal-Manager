// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("../../lib/ipc", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  osRegionFormat: async () => "en-GB",
  getPref: async () => null,
  setPref: async () => {},
}));
vi.mock("../../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({ system: "daybook", depth: "standard", mode: "light" }),
}));

import { setRegionLocale } from "../../kit/lib/region";
import { watchRegionFormat } from "../../lib/regionFormat";
import { RegionFormatSettings } from "./RegionFormatSettings";

afterEach(() => {
  cleanup();
  localStorage.clear();
  setRegionLocale(null);
});

it("starts on the computer's own, and its example follows the choice", async () => {
  const stop = watchRegionFormat();
  render(<RegionFormatSettings />);
  await act(async () => {});
  const pressed = (name: string) =>
    screen.getByRole("button", { name }).getAttribute("aria-pressed");
  const example = () => screen.getByTestId("region-example").textContent!.replace(/\s/g, " ");
  expect(pressed("Same as this computer")).toBe("true");
  expect(example()).toBe("15:30 · Thursday 31 December · 1,234.5");
  fireEvent.click(screen.getByRole("button", { name: "American" }));
  expect(pressed("American")).toBe("true");
  expect(example()).toBe("3:30 PM · Thursday, December 31 · 1,234.5");
  stop();
});
