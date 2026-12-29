// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// PM changing the vault's key or place, as a window sees it: nothing is sent while it runs, a cover says
// so, and neither can outlast it. Over the real `lib/ipc`, with Tauri itself scripted.

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createPortal } from "react-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { VaultChange } from "../lib/vaultChange";

const tauri = vi.hoisted(() => ({
  sent: [] as string[],
  /** What Rust answers `vault_change_status` with. */
  status: (async () => "still") as () => Promise<string>,
  tell: null as ((e: { payload: string }) => void) | null,
  relaunch: vi.fn(async () => {}),
}));
vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (cmd: string) => {
    if (cmd === "vault_change_status") return tauri.status();
    tauri.sent.push(cmd);
    return "answered";
  },
  Channel: class {},
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: async (event: string, handler: (e: { payload: string }) => void) => {
    if (event === "vault://change") tauri.tell = handler;
    return () => {};
  },
  emit: async () => {},
}));
vi.mock("@tauri-apps/plugin-process", () => ({ relaunch: tauri.relaunch }));
/** Whether the editor holds text, and what has been asked about it. Nobody answers here. */
const losing = vi.hoisted(() => ({ asks: false, by: [] as string[] }));
vi.mock("../lib/docEditor/shown", () => ({
  beforeLosingText: (by: string, go: () => void) => (losing.asks ? losing.by.push(by) : go()),
}));
vi.mock("../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({ system: "daybook", mode: "dark", accent: "ink", depth: "standard" }),
}));

const {
  activeLocalMeasure,
  activeLocalPull,
  answerQuit,
  getPref,
  hasOpenRouterKey,
  localLlmStatus,
  modsHeartbeat,
  setUnsavedText,
} = await import("../lib/ipc");
const { setVaultChange } = await import("../lib/vaultChange");
const { ASK_AGAIN_MS, watchVaultChange } = await import("../lib/vaultChangeWatch");
const { UnderVaultChangeCover, VaultChangeCover, VaultChangeFailedStrip } =
  await import("./VaultChange");
const { Modal } = await import("./ui");

/** A child of the body, as a portalled panel is. */
function hung() {
  const el = document.body.appendChild(document.createElement("div"));
  el.dataset.hung = "";
  return el;
}
/** Whether `el` or anything around it is inert. React sets the attribute, the cover the property, and
 *  jsdom doesn't make one of the other. */
function dead(el: HTMLElement | null): boolean {
  return !!el && (el.inert || el.hasAttribute("inert") || dead(el.parentElement));
}
const settle = () => act(async () => void (await vi.advanceTimersByTimeAsync(0)));
const tell = (payload: VaultChange) => act(async () => tauri.tell!({ payload }));
const covered = () => screen.queryByRole("alertdialog", { name: "Changing your vault…" });

beforeEach(() => {
  vi.useFakeTimers();
  tauri.sent = [];
  tauri.status = async () => "still";
  tauri.relaunch.mockClear();
  losing.by = [];
});
afterEach(async () => {
  // The next test's window starts clean, and this one's timer stops.
  await tell("still");
  cleanup();
  vi.useRealTimers();
});

function open() {
  watchVaultChange();
  render(
    <>
      <VaultChangeFailedStrip />
      <VaultChangeCover />
    </>,
  );
}

describe("a window while PM changes the vault", () => {
  it("is covered and sends nothing until it is over, then what it was asked for", async () => {
    open();
    await settle();
    expect(covered()).toBeNull();
    await getPref("before");
    expect(tauri.sent).toEqual(["get_pref"]);

    await tell("changing");
    expect(covered()).toBeTruthy();
    // Nothing on it to press, and Escape doesn't take it away.
    expect(screen.queryAllByRole("button")).toEqual([]);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(covered()).toBeTruthy();
    const answer = getPref("meanwhile");
    await settle();
    expect(tauri.sent).toEqual(["get_pref"]);
    // A mod's page would be taken for a frozen one without this.
    await modsHeartbeat(true);
    // And what a quit waits for, or PM would take the page for dead and quit over the text in it.
    await setUnsavedText(true);
    await answerQuit(false);
    const quits = ["set_unsaved_text", "answer_quit"];
    expect(tauri.sent).toEqual(["get_pref", "mods_heartbeat", ...quits]);

    await tell("still");
    expect(covered()).toBeNull();
    expect(await answer).toBe("answered");
    expect(tauri.sent).toEqual(["get_pref", "mods_heartbeat", ...quits, "get_pref"]);
  });

  it("says that PM closes when it is over, and lets whoever can't wait close it", async () => {
    open();
    await settle();
    await tell("changing");
    const answer = getPref("meanwhile");
    await tell("closing");
    expect(screen.getByRole("alertdialog", { name: "PM closes when this is done" })).toBeTruthy();
    // Which of the two it is depends on how far the change has got (vault/recover.rs).
    expect(
      screen.getByText(/undoes the change the next time you open it, or finishes it/),
    ).toBeTruthy();
    await settle();
    expect(tauri.sent).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Close PM now" }));
    await settle();
    expect(tauri.sent).toEqual(["quit_during_change"]);
    await tell("still");
    expect(await answer).toBe("answered");
  });

  it("asks about unsaved text before PM is closed in the middle of it, or restarted", async () => {
    open();
    await settle();
    losing.asks = true;
    try {
      await tell("closing");
      fireEvent.click(screen.getByRole("button", { name: "Close PM now" }));
      await tell("failed");
      fireEvent.click(screen.getByRole("button", { name: "Restart PM" }));
      await settle();
    } finally {
      losing.asks = false;
    }
    expect(losing.by).toEqual(["quit", "restart"]);
    expect(tauri.sent).toEqual([]);
    expect(tauri.relaunch).not.toHaveBeenCalled();
  });

  it("can't be worked under the cover, and gives focus back after it", async () => {
    watchVaultChange();
    const closed = vi.fn();
    render(
      <>
        <button>minimise</button>
        <UnderVaultChangeCover className="page">
          <Modal open onClose={closed} label="Settings">
            <input aria-label="New passphrase" />
          </Modal>
        </UnderVaultChangeCover>
        <VaultChangeCover />
      </>,
    );
    await settle();
    const page = document.querySelector(".page")!;
    const field = screen.getByLabelText("New passphrase");
    field.focus();
    await tell("changing");
    // jsdom has no `inert` of its own, so this is only that it is there; the title bar is outside it.
    expect(page.hasAttribute("inert")).toBe(true);
    expect(page.contains(screen.getByText("minimise"))).toBe(false);
    expect(document.activeElement).toBe(covered());
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(closed).not.toHaveBeenCalled();
    await tell("still");
    expect(page.hasAttribute("inert")).toBe(false);
    expect(document.activeElement).toBe(field);
    fireEvent.keyDown(field, { key: "Escape" });
    expect(closed).toHaveBeenCalledTimes(1);
  });

  // The pop-out Calendar's date picker and the task editor are drawn at the end of the body.
  it("covers what hangs from the body too, a dialog among it", async () => {
    watchVaultChange();
    const closed = vi.fn();
    const [picker, editor] = [hung(), hung()];
    render(
      <>
        <button>minimise</button>
        <UnderVaultChangeCover>
          <p>page</p>
        </UnderVaultChangeCover>
        <VaultChangeCover />
        {createPortal(<button>13 October</button>, picker)}
        {createPortal(
          <Modal open onClose={closed} label="Edit task">
            <input aria-label="Title" />
          </Modal>,
          editor,
        )}
      </>,
    );
    await settle();
    const title = screen.getByLabelText("Title");
    title.focus();
    await tell("changing");
    expect([picker.inert, editor.inert]).toEqual([true, true]);
    expect(dead(screen.getByText("page"))).toBe(true);
    expect(dead(covered()!)).toBe(false);
    expect(dead(screen.getByText("minimise"))).toBe(false);
    // Last in the page, so painted over the editor, and Escape is the cover's.
    expect(editor.compareDocumentPosition(covered()!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    // And over a popover's panel, which is painted over dialogs (kit/ui/Popover, ContextMenuHost).
    const layer = [...document.body.children].find((el) => el.contains(covered()))!;
    expect(Number(/z-\[(\d+)\]/.exec(layer.className)?.[1])).toBeGreaterThan(70);
    expect(document.activeElement).toBe(covered());
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(closed).not.toHaveBeenCalled();
    await tell("still");
    expect([picker.inert, editor.inert]).toEqual([false, false]);
    expect(document.activeElement).toBe(title);
    cleanup();
    picker.remove();
    editor.remove();
  });

  it("asks once afterwards what a timer asked again and again meanwhile", async () => {
    open();
    await settle();
    await tell("changing");
    const answers = [localLlmStatus(), localLlmStatus(), activeLocalPull(), localLlmStatus()];
    const measuring = [activeLocalMeasure(), activeLocalMeasure()];
    const others = [getPref("a"), getPref("b")];
    await tell("still");
    const all = await Promise.all([...answers, ...measuring, ...others]);
    expect(all).toEqual(Array(8).fill("answered"));
    expect([...tauri.sent].sort()).toEqual([
      "active_local_measure",
      "active_local_pull",
      "get_pref",
      "get_pref",
      "local_llm_status",
    ]);
    // And again in the next change, not the last one's answer.
    await tell("changing");
    const next = localLlmStatus();
    await tell("still");
    await next;
    await localLlmStatus();
    expect(tauri.sent.filter((c) => c === "local_llm_status")).toHaveLength(3);
  });

  it("says where to restart PM, in a window that can't", async () => {
    watchVaultChange();
    render(<VaultChangeFailedStrip canRestart={false} />);
    await tell("failed");
    expect(screen.getByRole("alert").textContent).toBe(
      "A change to your vault didn't finish. Restart PM now, from its main window. Anything you do " +
        "before then will be undone.",
    );
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("is let go when the change fails, and says so until PM restarts", async () => {
    open();
    await settle();
    await tell("changing");
    const answer = getPref("meanwhile");
    await tell("failed");
    expect(covered()).toBeNull();
    expect(await answer).toBe("answered");
    expect(screen.getByRole("alert").textContent).toContain(
      "Restart PM now. Anything you do before then will be undone.",
    );
    expect(screen.queryByRole("button", { name: /dismiss/i })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Restart PM" }));
    expect(tauri.relaunch).toHaveBeenCalledTimes(1);
  });

  it("says how to restart by hand when PM can't", async () => {
    tauri.relaunch.mockRejectedValueOnce("not allowed");
    open();
    await tell("failed");
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Restart PM" })));
    expect(screen.getByRole("alert").textContent).toContain("close it and open it again");
  });

  it("is covered when it is reloaded in the middle, and notices the end by itself", async () => {
    let status = "changing";
    tauri.status = async () => status;
    open();
    // Sent by the page as it loads, before it has been told anything.
    const answer = hasOpenRouterKey();
    await settle();
    expect(covered()).toBeTruthy();
    expect(tauri.sent).toEqual([]);
    // The event that ends it never comes.
    status = "still";
    await act(async () => void (await vi.advanceTimersByTimeAsync(ASK_AGAIN_MS)));
    expect(covered()).toBeNull();
    expect(await answer).toBe("answered");
  });

  it("offers no way to close PM in a window that mayn't, and notices the end of that one too", async () => {
    let status = "closing";
    tauri.status = async () => status;
    watchVaultChange();
    render(<VaultChangeCover canQuit={false} />);
    await settle();
    expect(screen.getByRole("alertdialog", { name: "PM closes when this is done" })).toBeTruthy();
    expect(screen.queryAllByRole("button")).toEqual([]);
    expect(screen.queryByText(/If you close it now/)).toBeNull();
    expect(screen.getByText(/from its main window/)).toBeTruthy();
    status = "failed";
    await act(async () => void (await vi.advanceTimersByTimeAsync(ASK_AGAIN_MS)));
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("is never left waiting for an answer that can't be had", async () => {
    tauri.status = async () => {
      throw new Error("no such command");
    };
    open();
    const answer = hasOpenRouterKey();
    await settle();
    expect(covered()).toBeNull();
    expect(await answer).toBe("answered");
  });

  it("believes the event over an answer that was already on its way", async () => {
    let arrive: (status: string) => void = () => {};
    tauri.status = () => new Promise((resolve) => (arrive = resolve));
    open();
    await settle();
    await tell("changing");
    await act(async () => arrive("still"));
    expect(covered()).toBeTruthy();
  });

  it("lets a page with nobody watching send at once", async () => {
    setVaultChange("still");
    await getPref("x");
    expect(tauri.sent).toEqual(["get_pref"]);
  });
});
