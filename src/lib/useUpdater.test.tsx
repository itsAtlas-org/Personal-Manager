// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The failed-install path. On Windows the updater plugin hides every window and drops the tray
// BEFORE it finds out the installer won't launch, then (since 2.11) throws into a PM that is still
// running.
// If the hook reported that failure without first bringing the main window back, the banner would
// render into a hidden window and PM would sit there with nothing on screen and no tray icon. So:
// the window is shown first, the failure is only reported after, and a failure to show never hides
// the install failure.

import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const install = vi.fn<() => Promise<void>>();
const download = vi.fn(async () => undefined);
const showMainWindow = vi.fn<() => Promise<void>>();
const relaunch = vi.fn(async () => undefined);
const suspendModFrames = vi.fn<(reason: string) => Promise<void>>(async () => undefined);
const macosVersion = vi.fn<() => Promise<string | null>>();
/** The feed as the updater received it; a test sets the minimum macOS it states. */
let rawJson: Record<string, unknown> = {};

vi.mock("@tauri-apps/plugin-updater", () => ({
  check: vi.fn(async () => ({
    version: "3.140.0-alpha",
    rawJson,
    download: () => download(),
    install: () => install(),
  })),
}));
vi.mock("@tauri-apps/plugin-process", () => ({ relaunch: () => relaunch() }));
vi.mock("@tauri-apps/api/app", () => ({ getVersion: vi.fn(async () => "3.139.4-alpha") }));
vi.mock("./ipc", () => ({
  smartAppControlState: vi.fn(async () => "off"),
  packageManagedLinux: vi.fn(async () => false),
  macosVersion: () => macosVersion(),
  showMainWindow: () => showMainWindow(),
  suspendModFrames: (reason: string) => suspendModFrames(reason),
}));

import { answerUnsavedAsk, closeEditor, editorShown, newDocument } from "./docEditor/shown";
import { useUpdater } from "./useUpdater";

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  install.mockRejectedValue(new Error("the installer would not launch"));
  showMainWindow.mockResolvedValue(undefined);
  macosVersion.mockResolvedValue(null);
  rawJson = {};
});
afterEach(() => {
  cleanup();
  closeEditor();
  suspendModFrames.mockImplementation(async () => undefined);
});

/** Mount the hook and wait until the update is downloaded and waiting for a restart. */
async function staged() {
  const hook = renderHook(() => useUpdater());
  await waitFor(() => expect(hook.result.current.status).toBe("ready"));
  return hook;
}

describe("useUpdater restart", () => {
  it("shows the main window before it reports a failed install", async () => {
    let shown!: () => void;
    showMainWindow.mockImplementation(() => new Promise<void>((resolve) => (shown = resolve)));
    const { result } = await staged();

    act(() => result.current.restart());
    await waitFor(() => expect(showMainWindow).toHaveBeenCalledTimes(1));
    // The window is still on its way back: nothing may be reported into it yet.
    await act(async () => {});
    expect(result.current.installFailed).toBe(false);
    expect(result.current.status).toBe("installing");

    await act(async () => shown());
    await waitFor(() => expect(result.current.installFailed).toBe(true));
    expect(result.current.status).toBe("ready");
    expect(relaunch).not.toHaveBeenCalled();
  });

  it("still reports the failed install when the window can't be shown", async () => {
    showMainWindow.mockRejectedValue(new Error("no window"));
    const { result } = await staged();

    act(() => result.current.restart());
    await waitFor(() => expect(result.current.installFailed).toBe(true));
    expect(showMainWindow).toHaveBeenCalledTimes(1);
    expect(result.current.status).toBe("ready");
  });

  it("leaves the window alone when the install goes through", async () => {
    install.mockResolvedValue(undefined);
    const { result } = await staged();

    act(() => result.current.restart());
    await waitFor(() => expect(relaunch).toHaveBeenCalledTimes(1));
    expect(showMainWindow).not.toHaveBeenCalled();
    expect(result.current.installFailed).toBe(false);
  });

  it("asks the mods' frames to save before the installer can end the app", async () => {
    const order: string[] = [];
    suspendModFrames.mockImplementation(async (reason: string) => {
      order.push(`suspend:${reason}`);
    });
    install.mockImplementation(async () => {
      order.push("install");
    });
    const { result } = await staged();

    act(() => result.current.restart());
    await waitFor(() => expect(relaunch).toHaveBeenCalledTimes(1));
    expect(order).toEqual(["suspend:quit", "install"]);
  });

  /** Type in the document editor, open or not. */
  const type = async (text: string) => {
    if (editorShown().state !== "open") await newDocument();
    const shown = editorShown();
    if (shown.state !== "open") throw new Error(shown.state);
    shown.session.showMarkdown(true);
    shown.session.setPlain(text);
  };

  it("touches nothing while a document isn't saved, until its text may go", async () => {
    install.mockResolvedValue(undefined);
    const { result } = await staged();
    await type("Not saved");
    act(() => result.current.restart());
    await act(async () => {});
    expect(suspendModFrames).not.toHaveBeenCalled();
    expect(install).not.toHaveBeenCalled();
    // Asked once: the text is what was let go, the whole way.
    act(() => answerUnsavedAsk(true));
    await waitFor(() => expect(relaunch).toHaveBeenCalledTimes(1));
  });

  it("asks about text typed while the frames save, before Windows' installer can end PM", async () => {
    install.mockResolvedValue(undefined);
    suspendModFrames.mockImplementation(() => type("Typed since"));
    const { result } = await staged();
    act(() => result.current.restart());
    await waitFor(() => expect(result.current.status).toBe("ready"));
    await act(async () => {});
    expect(install).not.toHaveBeenCalled();
    // Going back takes nothing away, and blames no installer at the next start.
    act(() => answerUnsavedAsk(false));
    expect(install).not.toHaveBeenCalled();
    expect(localStorage.getItem("pm.update.attemptedVersion")).toBeNull();
    act(() => result.current.restart());
    act(() => answerUnsavedAsk(true));
    await waitFor(() => expect(relaunch).toHaveBeenCalledTimes(1));
  });

  it("asks about text typed while the update installs, and then only starts PM again", async () => {
    install.mockImplementation(() => type("Typed since"));
    const { result } = await staged();
    act(() => result.current.restart());
    await waitFor(() => expect(install).toHaveBeenCalledTimes(1));
    await act(async () => {});
    expect(relaunch).not.toHaveBeenCalled();
    expect(result.current.status).toBe("ready");
    act(() => answerUnsavedAsk(false));
    expect(relaunch).not.toHaveBeenCalled();
    act(() => result.current.restart());
    act(() => answerUnsavedAsk(true));
    await waitFor(() => expect(relaunch).toHaveBeenCalledTimes(1));
    expect(install).toHaveBeenCalledTimes(1);
  });
});

// An update that needs a newer macOS than this Mac has would install a PM macOS refuses to open,
// replacing the one that works. So nothing is downloaded, and the banner is told which macOS.
describe("useUpdater and the update's minimum macOS", () => {
  it("downloads nothing when the update needs a newer macOS than this Mac has", async () => {
    rawJson = { minimum_macos_version: "15.0" };
    macosVersion.mockResolvedValue("14.5");
    const { result } = await staged();
    expect(result.current.macosBlock).toEqual({ required: "15", running: "14.5" });
    expect(result.current.version).toBe("3.140.0-alpha");
    expect(download).not.toHaveBeenCalled();
    // Nothing is staged, so a restart does nothing.
    act(() => result.current.restart());
    await act(async () => {});
    expect(install).not.toHaveBeenCalled();
  });

  it("downloads as usual when this Mac's macOS is new enough", async () => {
    rawJson = { minimum_macos_version: "14.0" };
    macosVersion.mockResolvedValue("14.0");
    const { result } = await staged();
    expect(result.current.macosBlock).toBeNull();
    expect(download).toHaveBeenCalledTimes(1);
  });

  it("downloads as usual off macOS, or when the macOS version can't be read", async () => {
    rawJson = { minimum_macos_version: "15.0" };
    macosVersion.mockResolvedValue(null);
    const first = await staged();
    expect(first.result.current.macosBlock).toBeNull();
    expect(download).toHaveBeenCalledTimes(1);
    first.unmount();

    macosVersion.mockRejectedValue(new Error("no such command"));
    const second = await staged();
    expect(second.result.current.macosBlock).toBeNull();
    expect(download).toHaveBeenCalledTimes(2);
  });
});
