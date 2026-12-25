// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The dialog shell's semantics, and the ratchet on its one remaining hole.
//
// Modal had no test file at all. Two of the things asserted here are new capability the overlay
// work needs before it can land: `placement="top"` (a search palette hangs from the top of the
// window, and passing `items-start` through className would leave `items-center` in the list too),
// and the topmost-dialog rule — without which one Escape inside Settings would fire the unsaved-
// changes guard AND close Settings, driving straight through the guard `requestClose` enforces.
//
// The matching source scan — every `<Modal>` in the tree carries a name, on a shrinking allow-list —
// lives with the other design rules in `src/theme/designGuards.test.ts`.

import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Modal } from "./Modal";
import { isAnyDialogOpen } from "../lib/useDialogLayer";

afterEach(cleanup);

const noop = () => {};

describe("Modal", () => {
  it("takes its accessible name from `label` when there is no heading to point at", () => {
    // The Pinboard's folder board: its "title" is an editable <input>, not a heading, so
    // `labelledBy` has nothing correct to reference.
    const { getByRole } = render(
      <Modal open onClose={noop} label="Weekend plans">
        <input aria-label="Folder title" defaultValue="Weekend plans" />
      </Modal>,
    );
    expect(getByRole("dialog", { name: "Weekend plans" })).toBeTruthy();
  });

  it("prefers a heading via labelledBy", () => {
    const { getByRole } = render(
      <Modal open onClose={noop} labelledBy="t">
        <h2 id="t">Move conversation</h2>
      </Modal>,
    );
    expect(getByRole("dialog", { name: "Move conversation" })).toBeTruthy();
  });

  it("centres by default and swaps the whole padding string for placement='top'", () => {
    const { getByRole, rerender } = render(
      <Modal open onClose={noop} label="x">
        <p>body</p>
      </Modal>,
    );
    let scrim = getByRole("dialog").parentElement!;
    expect(scrim.className).toContain("items-center");
    expect(scrim.className).toContain("p-6");
    expect(scrim.className).not.toContain("items-start");

    rerender(
      <Modal open onClose={noop} label="x" placement="top">
        <p>body</p>
      </Modal>,
    );
    scrim = getByRole("dialog").parentElement!;
    expect(scrim.className).toContain("items-start");
    expect(scrim.className).toContain("pt-[12vh]");
    // Swap, not layer: `p-6` alongside `pt-[12vh]` would leave the winner to emission order.
    expect(scrim.className).not.toContain("items-center");
    expect(scrim.className).not.toMatch(/(?:^|\s)p-6(?:\s|$)/);
  });

  it("gives Escape to the topmost dialog only", () => {
    const outer = vi.fn();
    const inner = vi.fn();
    const { rerender } = render(
      <Modal open onClose={outer} label="Settings">
        <p>settings</p>
        <Modal open onClose={inner} label="Discard changes?">
          <p>guard</p>
        </Modal>
      </Modal>,
    );

    fireEvent.keyDown(window, { key: "Escape" });
    expect(inner).toHaveBeenCalledTimes(1);
    expect(outer).not.toHaveBeenCalled();

    // With the guard dismissed, the next Escape reaches the dialog behind it.
    rerender(
      <Modal open onClose={outer} label="Settings">
        <p>settings</p>
        <Modal open={false} onClose={inner} label="Discard changes?">
          <p>guard</p>
        </Modal>
      </Modal>,
    );
    fireEvent.keyDown(window, { key: "Escape" });
    expect(outer).toHaveBeenCalledTimes(1);
    expect(inner).toHaveBeenCalledTimes(1);
  });

  // The cover over a changing vault lies beside the dialog that began the change, not inside it. An
  // Escape under it closed that dialog, and the answer it was waiting for was never shown.
  it("gives Escape to the later of two side by side, whichever hears the key first", () => {
    const settings = vi.fn();
    const cover = vi.fn();
    const both = (onClose: () => void) => (
      <>
        <Modal open onClose={onClose} label="Settings">
          <p>settings</p>
          <Modal open onClose={onClose} label="Share this vault">
            <p>wizard</p>
          </Modal>
        </Modal>
        <Modal open onClose={cover} label="Changing your vault" role="alertdialog">
          <p>cover</p>
        </Modal>
      </>
    );
    const { rerender } = render(both(settings));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(settings).not.toHaveBeenCalled();
    expect(cover).toHaveBeenCalledTimes(1);
    // A new `onClose` binds the earlier one's listener again, after the later one's.
    rerender(both(() => settings()));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(settings).not.toHaveBeenCalled();
    expect(cover).toHaveBeenCalledTimes(2);
  });

  it("marks the Escape it handles, and leaves one already handled alone", () => {
    // A host that re-renders re-binds the outer dialog's listener after the inner one's; React can
    // then commit the inner close before the outer listener runs, which would find itself topmost.
    // The mark is what keeps one Escape to one dialog in that order.
    const onClose = vi.fn();
    render(
      <Modal open onClose={onClose} label="Edit task">
        <p>editor</p>
      </Modal>,
    );
    const handled = new KeyboardEvent("keydown", { key: "Escape", cancelable: true });
    handled.preventDefault();
    window.dispatchEvent(handled);
    expect(onClose).not.toHaveBeenCalled();

    const fresh = new KeyboardEvent("keydown", { key: "Escape", cancelable: true });
    window.dispatchEvent(fresh);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(fresh.defaultPrevented).toBe(true);
  });

  it("leaves the Escape that drops what an input method is composing alone", () => {
    const onClose = vi.fn();
    const { getByRole } = render(
      <Modal open onClose={onClose} label="Edit task">
        <input />
      </Modal>,
    );
    const box = getByRole("textbox");
    // While it composes, and as WebKit sends it, once it no longer does.
    fireEvent.keyDown(box, { key: "Escape", keyCode: 229, isComposing: true });
    fireEvent.keyDown(box, { key: "Escape", keyCode: 229 });
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(box, { key: "Escape", keyCode: 27 });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("cannot be rendered without an accessible name", () => {
    // The point of the whole batch, and the reason `designGuards`' allow-list could be deleted:
    // this is a `tsc` failure now, not an audit finding. Enforced by the check gate's
    // `tsc --noEmit` — if the union were relaxed back to two optionals, the directive would go
    // unused and the typecheck would fail on THIS line.
    const unnamed = (
      // @ts-expect-error a Modal with neither labelledBy nor label is announced as bare "dialog"
      <Modal open onClose={noop}>
        <p>body</p>
      </Modal>
    );
    expect(unnamed).toBeTruthy();

    const bothNames = (
      // @ts-expect-error the two are exclusive: aria-labelledby wins outright, so an aria-label
      // alongside it is text nobody ever hears
      <Modal open onClose={noop} labelledBy="t" label="x">
        <h2 id="t">Move conversation</h2>
      </Modal>
    );
    expect(bothNames).toBeTruthy();
  });

  it("puts helpId on the dialog element, where help mode can outline it", () => {
    // Not on a wrapper inside: `.help-mode [data-help]:hover` draws the outline that tells you help
    // is there, and an element with no box of its own paints none. Omitted, it emits no attribute at
    // all rather than an empty one — `closest("[data-help]")` matches on presence.
    const { getByRole, rerender } = render(
      <Modal open onClose={noop} label="Command palette" helpId="command-palette">
        <p>body</p>
      </Modal>,
    );
    expect(getByRole("dialog").getAttribute("data-help")).toBe("command-palette");

    rerender(
      <Modal open onClose={noop} label="Command palette">
        <p>body</p>
      </Modal>,
    );
    expect(getByRole("dialog").hasAttribute("data-help")).toBe(false);
  });

  it("renders nothing when closed, and deregisters so a sibling dialog is topmost again", () => {
    const onClose = vi.fn();
    const { queryByRole } = render(
      <Modal open={false} onClose={onClose} label="x">
        <p>body</p>
      </Modal>,
    );
    expect(queryByRole("dialog")).toBeNull();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
  });

  // A click on the dimmed page or the title bar leaves focus on the body. jsdom moves no focus on Tab,
  // so the test does what the engine does between the key and the next task.
  describe("with focus on nothing", () => {
    const page = (
      <>
        <button>behind</button>
        <Modal open onClose={noop} label="Settings">
          <button>first</button>
          <button>last</button>
        </Modal>
      </>
    );
    const tab = (init: object, to: HTMLElement) => {
      (document.activeElement as HTMLElement).blur();
      fireEvent.keyDown(document.body, init);
      to.focus();
    };

    it("brings Tab back in from the page behind, at the end it was going to", () => {
      const { getByText } = render(page);
      tab({ key: "Tab", code: "Tab" }, getByText("behind"));
      expect(document.activeElement).toBe(getByText("first"));
      tab({ key: "Unidentified", code: "Tab", shiftKey: true }, getByText("behind"));
      expect(document.activeElement).toBe(getByText("last"));
    });

    it("leaves Tab alone when it goes into the dialog by itself", () => {
      const { getByText } = render(page);
      tab({ key: "Tab", code: "Tab" }, getByText("last"));
      expect(document.activeElement).toBe(getByText("last"));
    });

    it("leaves focus that no Tab moved", async () => {
      const { getByText } = render(page);
      tab({ key: "a", code: "KeyA" }, getByText("behind"));
      expect(document.activeElement).toBe(getByText("behind"));
      (document.activeElement as HTMLElement).blur();
      fireEvent.keyDown(document.body, { key: "Tab", code: "Tab" });
      await new Promise((r) => setTimeout(r, 1));
      getByText("behind").focus();
      expect(document.activeElement).toBe(getByText("behind"));
    });

    it("brings it to the dialog itself when there is nothing in it to press", () => {
      const { getByText, getByRole } = render(
        <>
          <button>behind</button>
          <Modal open onClose={noop} label="Changing your vault" role="alertdialog">
            <p>wait</p>
          </Modal>
        </>,
      );
      tab({ key: "Tab", code: "Tab" }, getByText("behind"));
      expect(document.activeElement).toBe(getByRole("alertdialog"));
    });
  });

  // The button that began a change of the vault is disabled until the answer is in.
  it("hands focus to the dialog left on top when its opener can't take it", () => {
    const settings = (cover: boolean) => (
      <>
        <Modal open onClose={noop} label="Settings">
          <button disabled={cover}>Change passphrase</button>
        </Modal>
        <Modal open={cover} onClose={noop} label="Changing your vault" role="alertdialog">
          <p>wait</p>
        </Modal>
      </>
    );
    const { rerender, getByRole, getByText } = render(settings(false));
    expect(document.activeElement).toBe(getByText("Change passphrase"));
    rerender(settings(true));
    expect(document.activeElement).toBe(getByRole("alertdialog"));
    (getByText("Change passphrase") as HTMLButtonElement).disabled = true;
    rerender(
      <>
        <Modal open onClose={noop} label="Settings">
          <button disabled>Change passphrase</button>
        </Modal>
        <Modal open={false} onClose={noop} label="Changing your vault" role="alertdialog">
          <p>wait</p>
        </Modal>
      </>,
    );
    expect(document.activeElement).toBe(getByRole("dialog"));
  });

  // Page-level listeners (the Calendar tab's ←/→/t and its swipe) ask this at event time so they
  // stand down behind any dialog.
  it("reports whether any dialog is open, for page-level listeners", () => {
    expect(isAnyDialogOpen()).toBe(false);
    const { rerender } = render(
      <Modal open onClose={noop} label="Settings">
        <p>body</p>
      </Modal>,
    );
    expect(isAnyDialogOpen()).toBe(true);
    rerender(
      <Modal open={false} onClose={noop} label="Settings">
        <p>body</p>
      </Modal>,
    );
    expect(isAnyDialogOpen()).toBe(false);
  });
});
