// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The hook behind the sidebar footer's current model line: a settings read after a `route://changed`,
// coalesced (one in flight, a burst of events costs one more read), the newest answer is the one that
// ends up applied, a read that lands after the app is gone is dropped, and the listener is released
// (even when the un-listen arrives after the unmount).

import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ getSettings: vi.fn(), onRouteChanged: vi.fn() }));
vi.mock("./ipc", () => ({
  getSettings: () => m.getSettings(),
  onRouteChanged: (...a: unknown[]) => m.onRouteChanged(...a),
}));

import { settingsFor } from "./directProvidersFixture";
import { useSettingsOnRouteChange } from "./useSettingsOnRouteChange";

// Unmounted between tests: a hook left behind would answer the next test's window focus.
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const flush = () => act(async () => {});

describe("useSettingsOnRouteChange", () => {
  it("hands every re-read to setSettings, and nothing is read before the first event", async () => {
    let fire!: () => void;
    m.onRouteChanged.mockImplementation((h: () => void) => {
      fire = h;
      return Promise.resolve(() => {});
    });
    const next = settingsFor({ chat_cloud_model: "a/two" });
    m.getSettings.mockResolvedValue(next);
    const setSettings = vi.fn();
    renderHook(() => useSettingsOnRouteChange(setSettings));
    await flush();
    expect(m.getSettings).not.toHaveBeenCalled();
    fire();
    await flush();
    expect(setSettings).toHaveBeenCalledTimes(1);
    expect(setSettings).toHaveBeenCalledWith(next);
  });

  it("ends on the newest read when a second event arrives while the first read is slow", async () => {
    let fire!: () => void;
    m.onRouteChanged.mockImplementation((h: () => void) => {
      fire = h;
      return Promise.resolve(() => {});
    });
    let slow!: (s: unknown) => void;
    m.getSettings.mockImplementationOnce(() => new Promise((r) => (slow = r)));
    const newer = settingsFor({ chat_cloud_model: "a/newer" });
    m.getSettings.mockResolvedValueOnce(newer);
    const setSettings = vi.fn();
    renderHook(() => useSettingsOnRouteChange(setSettings));
    await flush();
    fire();
    fire();
    await flush();
    // The second event did not start a read of its own while the first was out.
    expect(m.getSettings).toHaveBeenCalledTimes(1);
    slow(settingsFor({ chat_cloud_model: "a/older" }));
    await flush();
    // One more read followed, and what ends up applied is its answer, never the older one after it.
    expect(m.getSettings).toHaveBeenCalledTimes(2);
    expect(setSettings).toHaveBeenLastCalledWith(newer);
  });

  it("reads once more, not once per event, for a burst of events", async () => {
    let fire!: () => void;
    m.onRouteChanged.mockImplementation((h: () => void) => {
      fire = h;
      return Promise.resolve(() => {});
    });
    let answer!: (s: unknown) => void;
    m.getSettings.mockImplementationOnce(() => new Promise((r) => (answer = r)));
    const last = settingsFor({ chat_cloud_model: "a/last" });
    m.getSettings.mockResolvedValue(last);
    const setSettings = vi.fn();
    renderHook(() => useSettingsOnRouteChange(setSettings));
    await flush();
    for (let i = 0; i < 20; i += 1) fire();
    await flush();
    answer(settingsFor({ chat_cloud_model: "a/first" }));
    await flush();
    expect(m.getSettings).toHaveBeenCalledTimes(2);
    expect(setSettings).toHaveBeenLastCalledWith(last);
    // Once idle again, the next event reads again.
    fire();
    await flush();
    expect(m.getSettings).toHaveBeenCalledTimes(3);
  });

  it("keeps going after a failed read", async () => {
    let fire!: () => void;
    m.onRouteChanged.mockImplementation((h: () => void) => {
      fire = h;
      return Promise.resolve(() => {});
    });
    m.getSettings.mockRejectedValueOnce(new Error("busy"));
    const next = settingsFor({ chat_cloud_model: "a/after" });
    m.getSettings.mockResolvedValueOnce(next);
    const setSettings = vi.fn();
    renderHook(() => useSettingsOnRouteChange(setSettings));
    await flush();
    fire();
    await flush();
    expect(setSettings).not.toHaveBeenCalled();
    fire();
    await flush();
    expect(setSettings).toHaveBeenCalledWith(next);
  });

  it("drops a read that lands after unmount, and releases a listener that arrives late", async () => {
    let fire!: () => void;
    let release!: (un: () => void) => void;
    m.onRouteChanged.mockImplementation((h: () => void) => {
      fire = h;
      return new Promise((r) => (release = r));
    });
    let answer!: (s: unknown) => void;
    m.getSettings.mockImplementation(() => new Promise((r) => (answer = r)));
    const setSettings = vi.fn();
    const { unmount } = renderHook(() => useSettingsOnRouteChange(setSettings));
    fire();
    unmount();
    const un = vi.fn();
    release(un);
    answer(settingsFor());
    await flush();
    expect(un).toHaveBeenCalledTimes(1);
    expect(setSettings).not.toHaveBeenCalled();
  });

  // A time zone change emits nothing, and the chat chip's "free" or "paused" is read from this
  // snapshot (#1201).
  it("reads again when the window comes back to the front, and stops once the app is gone", async () => {
    m.onRouteChanged.mockResolvedValue(() => {});
    const next = settingsFor({ chat_route_terms: "blocked" });
    m.getSettings.mockResolvedValue(next);
    const setSettings = vi.fn();
    const { unmount } = renderHook(() => useSettingsOnRouteChange(setSettings));
    await flush();
    window.dispatchEvent(new Event("focus"));
    await flush();
    expect(setSettings).toHaveBeenCalledWith(next);
    unmount();
    window.dispatchEvent(new Event("focus"));
    await flush();
    expect(m.getSettings).toHaveBeenCalledTimes(1);
  });

  it("survives a missing event bridge", async () => {
    m.onRouteChanged.mockImplementation(() => {
      throw new Error("no bridge");
    });
    const setSettings = vi.fn();
    expect(() => renderHook(() => useSettingsOnRouteChange(setSettings))).not.toThrow();
    await flush();
    expect(setSettings).not.toHaveBeenCalled();
  });
});
