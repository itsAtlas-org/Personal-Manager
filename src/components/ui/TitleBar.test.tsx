// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// @vitest-environment jsdom
//
// Escape leaves fullscreen, so a frameless fullscreen never traps the user, and stands down only for
// a dialog that owns the key: a modal one, one it was pressed inside, or an event's details (which
// close on Escape pressed anywhere). The calendar's quick create owns only a key pressed inside it
// and stays open while a title is typed, so beside it Escape still leaves fullscreen.

import { useRef, useState } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useDialogLayer } from "../../lib/useDialogLayer";
import { Modal } from "./Modal";

const setFullscreen = vi.fn(() => Promise.resolve());
const close = vi.fn(() => Promise.resolve());

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    isMaximized: () => Promise.resolve(false),
    isFullscreen: () => Promise.resolve(true),
    setFullscreen,
    close,
    onResized: () => Promise.resolve(() => {}),
  }),
}));

vi.mock("@tauri-apps/api/app", () => ({
  getVersion: () => Promise.resolve("3.151.0-alpha"),
}));

vi.mock("./useEdgeResizeCursor", () => ({
  useEdgeResizeCursor: () => {},
}));

vi.mock("../../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({ system: "daybook", depth: "standard" }),
}));

import { HelpContext } from "../../lib/help";
import { HelpOverlay } from "../HelpOverlay";
import { TitleBar } from "./TitleBar";

afterEach(() => {
  cleanup();
  setFullscreen.mockClear();
});

/** Quick create's shape: a dialog layer that leaves the page live (no `aria-modal`). */
function QuickCreate() {
  const ref = useRef<HTMLDivElement>(null);
  useDialogLayer(true, ref);
  return (
    <div ref={ref} role="dialog" aria-label="New event">
      <input aria-label="Title" />
    </div>
  );
}

/** Press Escape on `target`, and let the window's fullscreen be read. */
async function escape(target: Element) {
  fireEvent.keyDown(target, { key: "Escape" });
  await act(async () => {});
}

// What a close then means (ask, hide or quit) is the backend's to say: src-tauri/src/unsaved.rs.
it("the Close button closes the window", () => {
  render(<TitleBar />);
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(close).toHaveBeenCalledOnce();
});

describe("TitleBar's Escape", () => {
  it("leaves fullscreen with no dialog open", async () => {
    render(<TitleBar />);
    await escape(document.body);
    expect(setFullscreen.mock.calls).toEqual([[false]]);
  });

  it("leaves fullscreen beside quick create, with focus on the page", async () => {
    render(
      <>
        <TitleBar />
        <QuickCreate />
        <button type="button">A day</button>
      </>,
    );
    await escape(screen.getByRole("button", { name: "A day" }));
    expect(setFullscreen.mock.calls).toEqual([[false]]);
  });

  it("stands down for a key pressed inside quick create", async () => {
    render(
      <>
        <TitleBar />
        <QuickCreate />
      </>,
    );
    await escape(screen.getByLabelText("Title"));
    expect(setFullscreen).not.toHaveBeenCalled();
  });

  it("stands down for a modal dialog, wherever the key is pressed", async () => {
    render(
      <>
        <TitleBar />
        <button type="button">A day</button>
        <Modal open onClose={() => {}} label="Settings">
          <button type="button">Save</button>
        </Modal>
      </>,
    );
    await escape(screen.getByRole("button", { name: "A day" }));
    await escape(screen.getByRole("button", { name: "Save" }));
    expect(setFullscreen).not.toHaveBeenCalled();
  });

  // An event's details aren't a dialog layer, and close on Escape pressed anywhere: the one key does
  // one thing.
  it("stands down for an event's details, wherever the key is pressed", async () => {
    render(
      <>
        <TitleBar />
        <button type="button">A day</button>
        <div role="dialog" aria-label="Dentist" />
      </>,
    );
    await escape(screen.getByRole("button", { name: "A day" }));
    expect(setFullscreen).not.toHaveBeenCalled();
  });
});

// The pop-out Calendar's way back to PM's main window: a button in the bar, so it is there on every
// screen of that window, locked and crashed ones included.
describe("TitleBar's Open PM", () => {
  it("offers Open PM only when given onOpenMain, and calls it", () => {
    const onOpenMain = vi.fn();
    render(<TitleBar subtitle="Calendar" onOpenMain={onOpenMain} />);
    // Named by its visible words, with no aria-label of its own.
    const button = screen.getByRole("button", { name: "Open PM" });
    expect(button.getAttribute("aria-label")).toBeNull();
    // A real button inside the drag region, never the drag region itself.
    expect(button.hasAttribute("data-tauri-drag-region")).toBe(false);
    fireEvent.click(button);
    expect(onOpenMain).toHaveBeenCalledOnce();
  });

  it("has no Open PM in the main window (no prop)", () => {
    render(<TitleBar />);
    expect(screen.queryByRole("button", { name: "Open PM" })).toBeNull();
  });

  it("sits right after the label, before the window's own controls", () => {
    render(<TitleBar subtitle="Calendar" onOpenMain={() => {}} />);
    const open = screen.getByRole("button", { name: "Open PM" });
    const fullScreen = screen.getByRole("button", { name: "Full screen" });
    expect(
      open.compareDocumentPosition(fullScreen) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });
});

// Help mode's switch is App's, and the bar stands above App: it has a button while App can explain things.
describe("TitleBar's help mode", () => {
  function Page() {
    const [enabled, setEnabled] = useState(false);
    return (
      <HelpContext.Provider value={{ enabled, setEnabled }}>
        <div data-help="nav-focus">Focus</div>
        <HelpOverlay />
      </HelpContext.Provider>
    );
  }
  const button = () => screen.queryByRole("button", { name: "Help mode" });

  it("turns it on and off, and colours the areas on the whole page, dialogs too", () => {
    render(
      <>
        <TitleBar />
        <Page />
      </>,
    );
    expect(button()?.getAttribute("aria-pressed")).toBe("false");
    fireEvent.click(button()!);
    expect(button()?.getAttribute("aria-pressed")).toBe("true");
    expect(document.documentElement.classList.contains("help-mode")).toBe(true);
    fireEvent.mouseOver(screen.getByText("Focus"));
    expect(screen.getByText(/^Your home screen/)).toBeTruthy();
    fireEvent.click(button()!);
    expect(button()?.getAttribute("aria-pressed")).toBe("false");
    expect(document.documentElement.classList.contains("help-mode")).toBe(false);
  });

  it("stands left of the window's own buttons", () => {
    render(
      <>
        <TitleBar />
        <Page />
      </>,
    );
    const names = screen.getAllByRole("button").map((b) => b.getAttribute("aria-label"));
    expect(names.indexOf("Help mode")).toBeLessThan(names.indexOf("Full screen"));
    expect(names.indexOf("Help mode")).toBeGreaterThanOrEqual(0);
  });

  it("is away where nothing can be explained: setup, the locked screen, the pop-out", () => {
    const { rerender } = render(<TitleBar />);
    expect(button()).toBeNull();
    rerender(
      <>
        <TitleBar />
        <Page />
      </>,
    );
    expect(button()).not.toBeNull();
    rerender(<TitleBar />);
    expect(button()).toBeNull();
  });
});
