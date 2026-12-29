// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Ctrl+K, "Settings", Enter, Escape: focus goes back to what had it before Ctrl+K was pressed.
//
// The palette's Settings row opens Settings and closes the palette in ONE event, so both land in one
// React commit. Settings' focus trap records its opener during the render that first sees it open,
// and in that render the palette's input is still in the page and still focused: it recorded the
// palette's own input, which is gone by the time Settings closes, so focus fell to the page body.
// (The link notice's × is one visible case: it is remade when a dialog opens and closes over it, and
// is handed focus back by name; the same lost opener broke that hand-on too.) The app's wiring is
// copied here: the same Modal, the real palette, the real notice, one Ctrl+K handler.

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useEffect, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../lib/calendarPrefs", () => ({ readHidden: () => new Set<string>() }));
vi.mock("../lib/ipc", () => ({
  listConversations: () => Promise.resolve([]),
  listDocuments: () => Promise.resolve([]),
  listProjectOverviews: () => Promise.resolve([]),
  searchCalendarEvents: () => Promise.resolve([]),
  searchPeople: () => Promise.resolve([]),
  openUrl: vi.fn(async () => undefined),
}));
vi.mock("../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({
    system: "daybook",
    mode: "dark",
    modePref: "system",
    modeSource: "system",
    accent: "ink",
    depth: "standard",
    autoLocation: "",
    setSystem: () => {},
    setModePref: () => {},
    setAccent: () => {},
    setDepth: () => {},
    setAutoLocation: () => {},
  }),
}));
vi.mock("../lib/capabilities", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useDevMode: () => ({ devMode: false, setDevMode: () => {} }),
}));

import { dismissLinkFailure, showLinkFailure } from "../lib/linkFailure";
import { CommandPalette } from "./CommandPalette";
import { LinkNotice } from "./LinkNotice";
import { Modal } from "./ui";

const noop = () => {};

/** App's wiring for the palette and Settings: Ctrl+K toggles the palette, and its Settings row
 *  opens Settings and closes the palette in the same event. */
function Shell() {
  const [palette, setPalette] = useState(false);
  const [settings, setSettings] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "k" && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        setPalette((p) => !p);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return (
    <>
      <LinkNotice />
      <button type="button">Page control</button>
      {palette && (
        <CommandPalette
          onClose={() => setPalette(false)}
          onOpenProject={noop}
          onOpenConversation={noop}
          onOpenEvent={noop}
          onOpenPerson={noop}
          onNavigate={noop}
          onOpenSettings={() => setSettings(true)}
        />
      )}
      <Modal open={settings} onClose={() => setSettings(false)} label="Settings">
        <button type="button">General</button>
      </Modal>
    </>
  );
}

/** Ctrl+K, type "Settings", Enter on its row, then Escape: the way the person gets there and back. */
async function throughSettings() {
  fireEvent.keyDown(window, { key: "k", ctrlKey: true });
  const input = await screen.findByRole("combobox");
  fireEvent.change(input, { target: { value: "Settings" } });
  await waitFor(() => expect(screen.getAllByRole("option").length).toBeGreaterThan(0));
  fireEvent.keyDown(input, { key: "Enter" });
  await screen.findByRole("dialog", { name: "Settings" });
  expect(screen.queryByRole("dialog", { name: /command|search|palette/i })).toBeNull();
  fireEvent.keyDown(window, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Settings" })).toBeNull());
}

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  cleanup();
  dismissLinkFailure();
  document.body.innerHTML = "";
});

describe("Ctrl+K, Settings, Escape", () => {
  it("returns focus to the control that had it before Ctrl+K", async () => {
    render(<Shell />);
    const control = screen.getByRole("button", { name: "Page control" });
    control.focus();
    await throughSettings();
    expect(document.activeElement).toBe(control);
  });

  it("returns focus to the link notice's × when that was it, and keeps the notice", async () => {
    render(<Shell />);
    act(() => showLinkFailure("Couldn't open the link (NotFound)."));
    screen.getByRole("button", { name: "Dismiss" }).focus();
    await throughSettings();
    const dismiss = screen.getByRole("button", { name: "Dismiss" });
    expect(document.activeElement).toBe(dismiss);
    expect(dismiss.getAttribute("data-focus-return")).toBe("link-notice-dismiss");
    expect(screen.getByRole("status").textContent).toContain("Couldn't open the link");
  });

  it("leaves focus on the body when nothing had it before Ctrl+K", async () => {
    render(<Shell />);
    await throughSettings();
    expect(document.activeElement).toBe(document.body);
  });
});
