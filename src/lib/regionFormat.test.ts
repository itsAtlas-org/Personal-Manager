// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { regionLocale, setRegionLocale } from "../kit/lib/region";

const ipc = vi.hoisted(() => ({
  osRegionFormat: vi.fn(async (): Promise<string | null> => "en-GB"),
  getPref: vi.fn(async (): Promise<string | null> => null),
  setPref: vi.fn(async () => {}),
}));
vi.mock("./ipc", () => ipc);

import {
  chooseRegionFormat,
  onRegionFormat,
  regionFormat,
  watchRegionFormat,
} from "./regionFormat";

let stop = () => {};
const settled = async () => {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
};
const start = async () => {
  stop = watchRegionFormat();
  await settled();
};

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  ipc.osRegionFormat.mockResolvedValue("en-GB");
  ipc.getPref.mockResolvedValue(null);
});
afterEach(() => {
  stop();
  setRegionLocale(null);
});

describe("the region format", () => {
  it("is the computer's own at first", async () => {
    ipc.osRegionFormat.mockResolvedValue("de-DE");
    await start();
    expect(regionFormat()).toBe("computer");
    expect(regionLocale()).toBe("de-DE");
    expect(document.documentElement.dataset.region).toBe("de-DE");
  });

  it("is British when the computer names none, or none that is known", async () => {
    for (const said of [null, "??"]) {
      ipc.osRegionFormat.mockResolvedValue(said);
      await start();
      expect(regionLocale()).toBe("en-GB");
      stop();
      localStorage.clear();
    }
  });

  it("is left to the web engine where there is no computer to ask", async () => {
    ipc.osRegionFormat.mockRejectedValue(new Error("not in PM"));
    await start();
    expect(regionLocale()).toBeUndefined();
    expect(document.documentElement.dataset.region).toBeUndefined();
  });

  it("changes at once, is kept, and doesn't wait for the computer next time", async () => {
    await start();
    const heard = vi.fn();
    const quiet = onRegionFormat(heard);
    chooseRegionFormat("american");
    expect(regionLocale()).toBe("en-US");
    expect(document.documentElement.dataset.region).toBe("en-US");
    expect(heard).toHaveBeenCalled();
    expect(ipc.setPref).toHaveBeenCalledWith("region_format", "american");
    quiet();
    stop();
    setRegionLocale(null);
    stop = watchRegionFormat();
    expect(regionLocale()).toBe("en-US");
    chooseRegionFormat("computer");
    expect(regionLocale()).toBe("en-GB");
  });

  it("writes as each place does, and forgets a word it doesn't know", async () => {
    await start();
    chooseRegionFormat("german");
    expect(regionLocale()).toBe("de-DE");
    chooseRegionFormat("indian");
    expect(regionLocale()).toBe("en-IN");
    stop();
    localStorage.setItem("pm.region.format", "toString");
    await start();
    expect(regionFormat()).toBe("computer");
    expect(regionLocale()).toBe("en-GB");
  });

  it("takes the vault's copy when this webview has no choice, once the vault is open", async () => {
    ipc.getPref.mockRejectedValueOnce(new Error("locked"));
    await start();
    expect(regionFormat()).toBe("computer");
    ipc.getPref.mockResolvedValue("american");
    window.dispatchEvent(new Event("pm:settings-changed"));
    await settled();
    expect(regionFormat()).toBe("american");
    expect(localStorage.getItem("pm.region.format")).toBe("american");
  });

  it("follows another window, and the computer when it is set to something else", async () => {
    await start();
    localStorage.setItem("pm.region.format", "american");
    window.dispatchEvent(new StorageEvent("storage", { key: "pm.region.format" }));
    expect(regionLocale()).toBe("en-US");
    chooseRegionFormat("computer");
    ipc.osRegionFormat.mockResolvedValue("en-US");
    window.dispatchEvent(new Event("focus"));
    await settled();
    expect(regionLocale()).toBe("en-US");
  });
});
