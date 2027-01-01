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
  const choice = () => screen.getByRole<HTMLSelectElement>("combobox");
  const example = () =>
    screen.getByTestId("region-example").textContent!.replace(/\s/g, " ").replace(/’/g, "'");
  const written = (value: string) => {
    fireEvent.change(choice(), { target: { value } });
    expect(choice().value).toBe(value);
    return example();
  };
  expect(choice().value).toBe("computer");
  expect(example()).toBe("15:30 · Thursday 31 December · 1,234,567.5");
  expect(written("american")).toBe("3:30 PM · Thursday, December 31 · 1,234,567.5");
  // The day keeps PM's own language, and a region that speaks it writes it its way.
  expect(written("german")).toBe("15:30 · Thursday 31 December · 1.234.567,5");
  expect(written("french")).toBe("15:30 · Thursday 31 December · 1 234 567,5");
  expect(written("swiss")).toBe("15:30 · Thursday 31 December · 1'234'567.5");
  expect(written("indian")).toBe("3:30 pm · Thursday, 31 December · 12,34,567.5");
  expect(written("chinese")).toBe("15:30 · Thursday 31 December · 1,234,567.5");
  stop();
});
