// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// PM locking itself, as a window sees it: what was on the page is still there afterwards, no key reaches it
// meanwhile, and only real use of PM counts as somebody being there. Over the real `lib/appLock`, with Rust
// scripted.

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { StrictMode, useEffect, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ipc = vi.hoisted(() => ({
  tell: null as ((locked: boolean) => void) | null,
  appLockInput: vi.fn(() => Promise.resolve()),
  unlockApp: vi.fn(() => Promise.resolve(true)),
  openWithoutVerifying: vi.fn(() => Promise.resolve()),
  onAppLockChanged: vi.fn(async (handler: (locked: boolean) => void) => {
    ipc.tell = handler;
    return () => {};
  }),
}));
vi.mock("../lib/ipc", () => ipc);
vi.mock("../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({ system: "daybook", mode: "dark", accent: "ink", depth: "standard" }),
}));

const { INPUT_EVERY_MS, watchAppLock, whenAppOpens } = await import("../lib/appLock");
const { AppLockCover } = await import("./AppLockCover");

let stop: () => void;
beforeEach(() => {
  vi.useFakeTimers({
    toFake: ["performance", "setTimeout", "clearTimeout", "requestAnimationFrame"],
  });
  stop = watchAppLock();
});
afterEach(async () => {
  await tell(false);
  stop();
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});
const tell = (locked: boolean) => act(async () => ipc.tell!(locked));
const cover = () => screen.queryByRole("alertdialog", { name: "PM is locked" });

/** A page with a mail half written and a shortcut for the whole window. */
function Page({ onKey }: { onKey: (key: string) => void }) {
  const [text, setText] = useState("");
  useEffect(() => {
    const hear = (e: KeyboardEvent) => onKey(e.key);
    window.addEventListener("keydown", hear);
    return () => window.removeEventListener("keydown", hear);
  }, [onKey]);
  return (
    <div data-under-app-lock="">
      <textarea aria-label="mail" value={text} onChange={(e) => setText(e.target.value)} />
    </div>
  );
}

describe("PM locking itself", () => {
  it("covers the page, keeps what was on it, and gives it back with its focus", async () => {
    const onKey = vi.fn();
    // Strict, as in the real window: everything that starts on its own starts twice there.
    render(
      <StrictMode>
        <Page onKey={onKey} />
        <AppLockCover />
      </StrictMode>,
    );
    const mail = screen.getByLabelText("mail") as HTMLTextAreaElement;
    fireEvent.change(mail, { target: { value: "Dear Ana, " } });
    mail.focus();

    await tell(true);
    expect(cover()).toBeTruthy();
    expect(document.documentElement.hasAttribute("data-app-locked")).toBe(true);
    expect(mail.isConnected).toBe(true);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Unlock" }));
    expect(ipc.unlockApp).not.toHaveBeenCalled();

    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Unlock" })));
    expect(cover()).toBeNull();
    expect(document.documentElement.hasAttribute("data-app-locked")).toBe(false);
    act(() => void vi.advanceTimersByTime(50));
    expect(document.activeElement).toBe(mail);
    expect(mail.value).toBe("Dear Ana, ");
  });

  it("lets no key through to the page, nor a shortcut to the browser", async () => {
    const onKey = vi.fn();
    render(
      <>
        <Page onKey={onKey} />
        <AppLockCover />
      </>,
    );
    fireEvent.keyDown(document.body, { key: "k", ctrlKey: true });
    expect(onKey).toHaveBeenCalledOnce();
    await tell(true);
    onKey.mockClear();
    // False from fireEvent: the default was prevented.
    expect(fireEvent.keyDown(document.body, { key: "f", ctrlKey: true })).toBe(false);
    expect(fireEvent.keyDown(document.body, { key: "F3" })).toBe(false);
    // What the button, the window and the Mac's menu need stays.
    for (const key of ["Tab", "Enter", " ", "Escape"])
      expect(fireEvent.keyDown(document.body, { key })).toBe(true);
    expect(fireEvent.keyDown(document.body, { key: "F4", altKey: true })).toBe(true);
    expect(fireEvent.keyDown(document.body, { key: "q", metaKey: true })).toBe(true);
    expect(onKey).not.toHaveBeenCalled();
  });

  it("tells whoever waits that PM opened, also where nothing was covered", async () => {
    const opened = vi.fn();
    const off = whenAppOpens(opened);
    await tell(false);
    expect(opened).toHaveBeenCalledOnce();
    off();
  });
});

describe("somebody being there", () => {
  const later = (ms: number) => act(() => void vi.advanceTimersByTime(ms));

  it("is said at the first touch and then now and again", () => {
    fireEvent.pointerMove(document.body);
    fireEvent.keyDown(document.body, { key: "a" });
    expect(ipc.appLockInput).toHaveBeenCalledOnce();
    later(INPUT_EVERY_MS);
    fireEvent.wheel(document.body);
    expect(ipc.appLockInput).toHaveBeenCalledTimes(2);
  });

  it("counts a mod's frame on this page, in a window that is in front", () => {
    const frame = document.body.appendChild(document.createElement("iframe"));
    // jsdom's frame names a page that isn't the one the test sees.
    Object.defineProperty(frame.contentWindow, "parent", { value: document.defaultView });
    const focus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const say = (data: unknown, source: MessageEventSource | null) =>
      window.dispatchEvent(new MessageEvent("message", { data, source }));
    say("pm:input", document.defaultView);
    say("something else", frame.contentWindow);
    focus.mockReturnValue(false);
    say("pm:input", frame.contentWindow);
    expect(ipc.appLockInput).not.toHaveBeenCalled();
    focus.mockReturnValue(true);
    say("pm:input", frame.contentWindow);
    expect(ipc.appLockInput).toHaveBeenCalledOnce();
    frame.remove();
    focus.mockRestore();
  });

  it("isn't said from the lock screen", async () => {
    await tell(true);
    fireEvent.pointerMove(document.body);
    expect(ipc.appLockInput).not.toHaveBeenCalled();
  });
});
