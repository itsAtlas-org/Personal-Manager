// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Settings' two layouts: a section beside the list of them, or every section on a board. The pages are the
// same either way, so what is held here is which section shows, and that nothing is unmounted for it.

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ThemeProvider } from "../theme";
import { readSettingsLayout, writeSettingsLayout } from "../lib/settingsLayout";
import { SETTINGS_TABS, RESET_SECTION } from "./settings/registry";
import { sectionIcon } from "./settings/sectionIcons";
import { SettingsView } from "./SettingsView";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(() => new Promise(() => {})) }));
vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => () => {}) }));

const open = (props: Partial<Parameters<typeof SettingsView>[0]> = {}) =>
  render(
    <ThemeProvider>
      <SettingsView onClose={() => {}} onRunSetup={() => {}} {...props} />
    </ThemeProvider>,
  );
const list = () => screen.getByRole("navigation", { name: "Look: sections" });
const row = (name: RegExp) => within(list()).getByRole("button", { name });
const shows = (id: string) => getComputedStyle(document.getElementById(id)!).display !== "none";

beforeEach(() => {
  localStorage.clear();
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

describe("side by side", () => {
  it("is the layout a person starts with, and opens on the page's first section", () => {
    open();
    expect(readSettingsLayout()).toBe("beside");
    expect(row(/^Look and colours/).getAttribute("aria-current")).toBe("true");
    expect(shows("sec-general-appearance")).toBe(true);
    expect(shows("sec-look-type")).toBe(false);
  });

  it("opens the section picked, and keeps the others mounted", async () => {
    open();
    fireEvent.click(row(/^Font and size/));
    await waitFor(() => expect(shows("sec-look-type")).toBe(true));
    expect(shows("sec-general-appearance")).toBe(false);
    expect(row(/^Font and size/).getAttribute("aria-current")).toBe("true");
  });

  it("goes back to the list, onto the row it came from", async () => {
    open();
    fireEvent.click(row(/^Corners and motion/));
    fireEvent.click(await screen.findByText(/All of Look/));
    await waitFor(() => expect(document.activeElement).toBe(row(/^Corners and motion/)));
  });

  it("opens the section a link leads into", async () => {
    open({ initialTab: "look", initialSection: "sec-look-motion" });
    await waitFor(() => expect(shows("sec-look-motion")).toBe(true));
    expect(document.getElementById("sec-look-motion")!.classList.contains("pm-locate")).toBe(true);
  });
});

describe("the board", () => {
  it("shows every section and no list", () => {
    writeSettingsLayout("board");
    open();
    expect(screen.queryByRole("navigation", { name: "Look: sections" })).toBeNull();
    expect(shows("sec-general-appearance")).toBe(true);
    expect(shows("sec-look-type")).toBe(true);
  });

  it("is chosen under Look, and applies at once", async () => {
    open();
    fireEvent.click(row(/^Settings layout/));
    fireEvent.click(await screen.findByRole("radio", { name: "Board" }));
    expect(readSettingsLayout()).toBe("board");
    expect(screen.queryByRole("navigation", { name: "Look: sections" })).toBeNull();
    act(() => writeSettingsLayout("beside"));
    expect(list()).toBeTruthy();
  });
});

it("has a picture for every section", () => {
  for (const s of [...SETTINGS_TABS.flatMap((t) => t.sections), RESET_SECTION]) {
    expect(sectionIcon(s.id), s.id).toBeTruthy();
  }
});
