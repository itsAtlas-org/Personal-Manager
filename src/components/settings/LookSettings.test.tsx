// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Settings › Look: the appearance controls that used to open General. Run against the real theme, so
// what is pressed is what is worn.

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../lib/ipc", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getPref: () => Promise.resolve(null),
  setPref: () => Promise.resolve(),
}));

import { ThemeProvider } from "../../theme";
import { LookSettings } from "./LookSettings";
import { SETTINGS_TABS } from "./registry";

beforeEach(() => localStorage.clear());
afterEach(cleanup);

function look(props: { onOpenAccessibility?: () => void } = {}) {
  return render(
    <ThemeProvider>
      <LookSettings {...props} />
    </ThemeProvider>,
  );
}
const group = (name: string) => screen.getByRole("group", { name });
const press = (name: string, option: string) =>
  fireEvent.click(within(group(name)).getByRole("button", { name: option }));

describe("Settings › Look", () => {
  it("has every section the rail and search point at", () => {
    const { container } = look();
    for (const s of SETTINGS_TABS.find((t) => t.id === "look")!.sections) {
      expect(container.querySelector(`#${s.id}[data-settings-section]`), s.id).not.toBeNull();
    }
  });

  it("sets the font, size, corners and motion, and offers to put them back", () => {
    look();
    expect(screen.queryByRole("button", { name: "Reset appearance" })).toBeNull();
    press("Font", "Serif");
    press("Corners", "Square");
    press("Motion", "Calm");
    press("Text size", "Large");
    expect(localStorage.getItem("pm:theme:font")).toBe("serif");
    expect(localStorage.getItem("pm:theme:corners")).toBe("square");
    expect(localStorage.getItem("pm:theme:motion")).toBe("calm");
    expect(localStorage.getItem("pm:a11y:fontScale")).toBe("large");
    fireEvent.click(screen.getByRole("button", { name: "Reset appearance" }));
    expect(localStorage.getItem("pm:theme:font")).toBe("theme");
    expect(localStorage.getItem("pm:theme:corners")).toBe("theme");
  });

  it("says why the levels can't be picked under Plain", () => {
    localStorage.setItem("pm:theme:system", "plain");
    look();
    const day = within(group("Level")).getByRole("button", { name: "Day" }) as HTMLButtonElement;
    expect(day.disabled).toBe(true);
    const why = document.getElementById(group("Level").getAttribute("aria-describedby")!);
    expect(why?.textContent).toContain("Plain has no levels");
  });

  it("shows where sunrise is worked out from, and keeps a typed location", () => {
    localStorage.setItem("pm:theme:modePref", "auto");
    look();
    const input = screen.getByLabelText("Location for sunrise and sunset, as latitude, longitude");
    fireEvent.change(input, { target: { value: "51.51, -0.13" } });
    expect(localStorage.getItem("pm:theme:autoLocation")).toBe("51.51, -0.13");
    expect(screen.getByText(/Sunrise and sunset:/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Reset location" }));
    expect(localStorage.getItem("pm:theme:autoLocation")).toBe("");
  });

  it("links to Accessibility for the rest", () => {
    const onOpenAccessibility = vi.fn();
    look({ onOpenAccessibility });
    fireEvent.click(screen.getByRole("button", { name: "Open Accessibility" }));
    expect(onOpenAccessibility).toHaveBeenCalledOnce();
  });
});
