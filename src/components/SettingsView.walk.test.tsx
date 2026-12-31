// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// @vitest-environment jsdom
// "Go through all settings": which pages it goes past, that every step shows one section of the real page,
// and that a walk that was stopped goes on where it was.

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ThemeProvider } from "../theme";
import { CapabilityProvider } from "../lib/capabilities";
import { writeSettingsLayout } from "../lib/settingsLayout";
import { SETTINGS_TABS, type SettingsFeatures } from "./settings/registry";
import { pageBeside, pageToShow, readWalk, stopsOf, writeWalk, type Walk } from "./settings/walk";
import { SettingsView } from "./SettingsView";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => new Promise(() => {})) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));

const onClose = vi.fn();
const open = (props: Partial<Parameters<typeof SettingsView>[0]> = {}) =>
  render(
    <ThemeProvider>
      <CapabilityProvider>
        <SettingsView onClose={onClose} onRunSetup={() => {}} initialWalk {...props} />
      </CapabilityProvider>
    </ThemeProvider>,
  );
const press = async (name: string | RegExp) => {
  fireEvent.click(screen.getByRole("button", { name }));
  await act(async () => {});
};
const tick = (name: string) => fireEvent.click(screen.getByRole("checkbox", { name }));
const ticked = () =>
  screen
    .getAllByRole<HTMLInputElement>("checkbox")
    .filter((b) => b.checked)
    .map((b) => b.getAttribute("aria-label"));
/** Only these pages. */
const start = async (...pages: string[]) => {
  for (const name of ticked()) if (!pages.includes(name!)) tick(name!);
  await press("Start");
};
const shows = (id: string) => getComputedStyle(document.getElementById(id)!).display !== "none";
const where = () => screen.getByRole("group", { name: "Go through all settings" }).textContent;

beforeEach(() => {
  localStorage.clear();
  onClose.mockClear();
  Element.prototype.scrollIntoView = vi.fn();
  Element.prototype.scrollTo = vi.fn() as never;
  window.matchMedia ??= ((query: string) => ({
    matches: false,
    media: query,
    addEventListener() {},
    removeEventListener() {},
  })) as never;
});
afterEach(cleanup);

describe("the walk", () => {
  it("begins with every page ticked but those with nothing to set up", () => {
    open();
    const names = ticked();
    expect(names).toEqual(
      expect.arrayContaining(["Look", "General", "AI & Models", "Connectors", "Backup"]),
    );
    expect(names).not.toContain("Storage");
    expect(names).not.toContain("Developer");
    expect(screen.getByRole("checkbox", { name: "Developer" })).toBeTruthy();
    for (const name of names) tick(name!);
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Start" }).disabled).toBe(true);
  });

  it("shows one section at a time, whatever the layout, and then the next page", async () => {
    writeSettingsLayout("board");
    open();
    await start("Look", "Accessibility");
    await waitFor(() => expect(shows("sec-general-appearance")).toBe(true));
    expect(shows("sec-look-type")).toBe(false);
    expect(where()).toContain("Look: Look and colours, 1 of 5");
    await press("Next");
    expect(shows("sec-look-type")).toBe(true);
    expect(shows("sec-general-appearance")).toBe(false);
    await press("Skip this page");
    expect(shows("sec-a11y-text")).toBe(true);
    // Going back lands where the page was left, not at its beginning.
    await press("Previous");
    expect(where()).toContain("Look: Font and size, 2 of 5");
  });

  it("ends after the last section, and is then forgotten", async () => {
    open();
    await start("Look");
    for (let i = 0; i < 4; i++) await press("Next");
    expect(readWalk()?.page).toBe("look");
    // The reset at the end of a page isn't a stop.
    await press("Finish");
    expect(screen.getByText("That’s all of them")).toBeTruthy();
    expect(readWalk()).toBeNull();
    await press("Back to PM");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("makes way for a page of Settings that is picked instead", async () => {
    open({ initialTab: "look" });
    const rail = within(screen.getByRole("navigation", { name: "Settings pages" }));
    expect(rail.queryByRole("button", { current: "page" })).toBeNull();
    // The page behind it too, which is no change of page.
    await press("Look");
    expect(screen.queryByRole("button", { name: "Start" })).toBeNull();
    expect(rail.getByRole("button", { current: "page" }).textContent).toContain("Look");
  });

  it("goes on where it was stopped", async () => {
    open();
    await start("Look", "Accessibility");
    await press("Skip this page");
    await press("Next");
    cleanup();
    open();
    expect(screen.getByText(/You stopped at Accessibility/)).toBeTruthy();
    await press("Go on from there");
    expect(where()).toContain("Accessibility: Contrast, 2 of 7");
    const pages = within(screen.getByRole("navigation", { name: "Pages to go through" }));
    expect(pages.getByRole("button", { name: /Look/ }).textContent).toContain("Seen");
    // Its list goes to any stop, and the rail comes back on asking.
    fireEvent.click(pages.getByRole("button", { name: "Motion" }));
    await waitFor(() => expect(shows("sec-a11y-motion")).toBe(true));
    await press("Show all of Settings");
    expect(screen.getByRole("navigation", { name: "Settings pages" })).toBeTruthy();
    expect(shows("sec-a11y-motion")).toBe(true);
  });

  it("starts under General too", async () => {
    open({ initialWalk: false, initialTab: "general" });
    expect(screen.queryByRole("checkbox", { name: "Look" })).toBeNull();
    fireEvent.click(document.querySelector('[data-section="sec-general-setup"]')!);
    await press("Go through all settings");
    expect(screen.getByRole("checkbox", { name: "Look" })).toBeTruthy();
  });
});

describe("its pages", () => {
  const features: SettingsFeatures = { localAi: false, apps: false, voice: false };
  const walk: Walk = { pages: ["look", "localai", "search"], page: "look", seen: {} };

  it("go past one that isn't there, and past the walk's own page once it has gone", () => {
    expect(pageBeside(walk, features, 1)).toBe("search");
    expect(pageBeside(walk, { ...features, localAi: true }, 1)).toBe("localai");
    expect(pageBeside(walk, features, -1)).toBeNull();
    expect(pageToShow({ ...walk, page: "localai" }, features)).toBe("search");
    expect(pageToShow({ ...walk, pages: ["look", "localai"], page: "localai" }, features)).toBe(
      "look",
    );
  });

  it("have a stop each, unless they are one surface", () => {
    for (const tab of SETTINGS_TABS)
      if (tab.sections.length > 0) expect(stopsOf(tab.sections).length, tab.id).toBeGreaterThan(0);
  });

  it("are read back only as far as they make sense", () => {
    writeWalk(walk);
    expect(readWalk()).toEqual(walk);
    localStorage.setItem("pm.settings.walk", '{"pages":["look","gone"],"page":"gone"}');
    expect(readWalk()).toBeNull();
    localStorage.setItem("pm.settings.walk", "{broken");
    expect(readWalk()).toBeNull();
  });
});
