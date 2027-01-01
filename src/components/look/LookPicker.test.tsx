// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Setup's "Light or dark": Sunrise needs a place, so it is asked for before anything changes.

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ Channel: class {}, invoke: () => Promise.resolve(null) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: () => Promise.resolve(() => {}) }));

import { ThemeProvider, useTheme } from "../../theme";
import { ModeCards } from "./LookPicker";

function Now() {
  const { modePref, autoLocation } = useTheme();
  return <output>{`${modePref}|${autoLocation}`}</output>;
}
beforeEach(async () => {
  localStorage.clear();
  vi.stubEnv("TZ", "Europe/Berlin");
  render(
    <ThemeProvider>
      <ModeCards />
      <Now />
    </ThemeProvider>,
  );
  await act(async () => {});
});
afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

const said = () => document.querySelector("output")!.textContent;
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const sunrise = () => fireEvent.click(screen.getByRole("radio", { name: "Sunrise" }));

it("asks for the time zone first, and turns Sunrise on once it may use it", () => {
  const before = said();
  sunrise();
  expect(said()).toBe(before);
  expect(screen.getByText(/May PM use this computer’s time zone\?/)).toBeTruthy();
  press("Allow");
  expect(said()).toBe("auto|");
  expect(screen.queryByRole("button", { name: "Allow" })).toBeNull();
});

it("leaves the light as it was after Not now", () => {
  const before = said();
  sunrise();
  press("Not now");
  expect(said()).toBe(before);
  expect(screen.queryByRole("button", { name: "Allow" })).toBeNull();
});

it("takes a city instead, and can change it later", () => {
  sunrise();
  press("Choose a city");
  expect(screen.getByLabelText("Filter timezones")).toBeTruthy();
  press("Use the time zone");
  expect(said()).toBe("auto|");
  press("Change the place");
  expect(screen.getByLabelText("Filter timezones")).toBeTruthy();
});
