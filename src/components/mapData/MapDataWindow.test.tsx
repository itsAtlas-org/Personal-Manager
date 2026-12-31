// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The "Map data" window: off until the person turns it on, who hears it said in the open, what is kept
// and how to clear it, and the truth after a change that couldn't be saved. The areas are in
// `areas.test.tsx`.

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { MapDataInfo } from "../../lib/types";

const ipc = vi.hoisted(() => ({
  getMapData: vi.fn(),
  setMapStreaming: vi.fn(),
  setMapTownLevel: vi.fn(),
  clearMapData: vi.fn(),
  peopleCountries: vi.fn(),
}));
vi.mock("../../lib/ipc", () => ipc);
// The primitives reach for `useTheme`; the real provider pulls in IPC.
vi.mock("../../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({ system: "daybook", mode: "dark", accent: "ink", depth: "standard" }),
}));

import { PROMPT_GUARD_MS } from "../mods/ModPermissionPrompt";
import { MapDataWindow } from "./MapDataWindow";

const MB = 1024 * 1024;
const base: MapDataInfo = {
  streaming: false,
  keptBytes: 0,
  keptCapBytes: 200 * MB,
  keptDays: 30,
  credit: "An invented town, not a real map",
  areas: [],
  listUnread: false,
  townLevel: true,
  lists: [],
  listsComing: [],
  listsMissed: [],
  listCountries: ["FR", "GB", "NL"],
};
let now: MapDataInfo;
const onClose = vi.fn();

const wait = (ms: number) => act(async () => void vi.advanceTimersByTime(ms));
/** The window as it is once the switch can be turned on. */
async function open(info: Partial<MapDataInfo> = {}) {
  now = { ...base, ...info };
  render(<MapDataWindow onClose={onClose} />);
  await wait(0);
  await wait(PROMPT_GUARD_MS);
}
const streaming = () => screen.getByRole("switch", { name: "Stream the map" });
const clear = () => screen.getByRole("button", { name: "Clear" }) as HTMLButtonElement;
const press = (what: HTMLElement) => act(async () => void fireEvent.click(what));

beforeEach(() => {
  vi.useFakeTimers();
  ipc.peopleCountries.mockResolvedValue([]);
  ipc.setMapTownLevel.mockImplementation(async (on: boolean) => (now = { ...now, townLevel: on }));
  ipc.getMapData.mockImplementation(async () => now);
  ipc.setMapStreaming.mockImplementation(async (on: boolean) => (now = { ...now, streaming: on }));
  ipc.clearMapData.mockImplementation(async () => (now = { ...now, keptBytes: 0 }));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("MapDataWindow", () => {
  it("opens with streaming off, says in the open who would hear, and changes nothing by itself", async () => {
    await open();
    const dialog = screen.getByRole("dialog", { name: "Map data" });
    expect(streaming().getAttribute("aria-checked")).toBe("false");
    expect(dialog.textContent).toContain(
      "PM asks OpenFreeMap for each part of the map you look at. OpenFreeMap, and Cloudflare, which " +
        "carries its traffic, can see your internet address and which parts you ask for. OpenFreeMap " +
        "says its access logs keep neither, but its error log may.",
    );
    expect(dialog.textContent).toContain("PM asks nobody for the map you look at.");
    expect(dialog.textContent).toContain("An invented town, not a real map");
    expect(ipc.setMapStreaming).not.toHaveBeenCalled();
    expect(ipc.clearMapData).not.toHaveBeenCalled();
  });

  it("starts at the top of its text, not on a Close that may be out of sight", async () => {
    await open();
    const text = streaming().closest('[tabindex="-1"]');
    expect(text).not.toBeNull();
    expect(document.activeElement).toBe(text);
  });

  it("says how to get an area, and offers no download, when it was opened on none", async () => {
    await open({ streaming: true, keptBytes: MB });
    expect(screen.getByRole("dialog").textContent).toContain(
      "To get one, go close to the place on the map and press Download there.",
    );
    // Only for the lists, which are for the people, and none of those is ticked.
    const download = screen.getByRole("button", { name: /Download/ });
    expect(download.textContent).toBe("Download selected");
    expect(download.getAttribute("aria-disabled")).toBe("true");
  });

  it("shows people at town level until the person says otherwise, on a switch that was there a moment", async () => {
    now = { ...base, streaming: true };
    render(<MapDataWindow onClose={onClose} />);
    await wait(0);
    const town = screen.getByRole("switch", {
      name: "Show people and your places at town level only while streaming",
    });
    expect(town.getAttribute("aria-checked")).toBe("true");
    expect(screen.getByRole("dialog").textContent).toContain(
      "While a map shows your people or where you've been, PM fetches nothing closer than a town for it, also when you open it again.",
    );
    // Turning it off is what lets a map of people go nearer, so that one waits.
    await press(town);
    expect(ipc.setMapTownLevel).not.toHaveBeenCalled();
    await wait(PROMPT_GUARD_MS);
    await press(town);
    expect(ipc.setMapTownLevel).toHaveBeenLastCalledWith(false);
    expect(town.getAttribute("aria-checked")).toBe("false");
    cleanup();
    // And turning it on again doesn't.
    render(<MapDataWindow onClose={onClose} />);
    await wait(0);
    await press(
      screen.getByRole("switch", {
        name: "Show people and your places at town level only while streaming",
      }),
    );
    expect(ipc.setMapTownLevel).toHaveBeenLastCalledWith(true);
  });

  it("takes no press to turn it on until the switch has been there for a moment, focus kept", async () => {
    now = base;
    let answer: (info: MapDataInfo) => void = () => {};
    ipc.getMapData.mockReturnValue(new Promise<MapDataInfo>((resolve) => (answer = resolve)));
    render(<MapDataWindow onClose={onClose} />);
    // However long the window was open without it: the wait is the switch's own.
    await wait(PROMPT_GUARD_MS * 4);
    await act(async () => answer(base));
    streaming().focus();
    await press(streaming());
    await wait(PROMPT_GUARD_MS - 1);
    await press(streaming());
    expect(ipc.setMapStreaming).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(streaming());
    await wait(1);
    await press(streaming());
    expect(ipc.setMapStreaming).toHaveBeenCalledTimes(1);
    expect(ipc.setMapStreaming).toHaveBeenCalledWith(true);
  });

  it("turns it off at once", async () => {
    now = { ...base, streaming: true };
    render(<MapDataWindow onClose={onClose} />);
    await wait(0);
    await press(streaming());
    expect(ipc.setMapStreaming).toHaveBeenCalledWith(false);
    // And the second half of a double-click doesn't turn it on again.
    await press(streaming());
    expect(ipc.setMapStreaming).toHaveBeenCalledTimes(1);
  });

  it("turns it on and off", async () => {
    await open();
    await press(streaming());
    expect(ipc.setMapStreaming).toHaveBeenLastCalledWith(true);
    expect(streaming().getAttribute("aria-checked")).toBe("true");
    await press(streaming());
    expect(ipc.setMapStreaming).toHaveBeenLastCalledWith(false);
    expect(streaming().getAttribute("aria-checked")).toBe("false");
  });

  it("asks once however often it is pressed while the answer is on its way", async () => {
    await open();
    let answer: (info: MapDataInfo) => void = () => {};
    ipc.setMapStreaming.mockReturnValue(new Promise<MapDataInfo>((resolve) => (answer = resolve)));
    await press(streaming());
    await press(streaming());
    expect(ipc.setMapStreaming).toHaveBeenCalledTimes(1);
    await act(async () => answer({ ...base, streaming: true }));
    expect(streaming().getAttribute("aria-checked")).toBe("true");
  });

  it("shows what is true after an off that couldn't be saved: it is off, and why that may not last", async () => {
    await open({ streaming: true });
    ipc.setMapStreaming.mockImplementation(async () => {
      now = { ...now, streaming: false };
      throw "Streaming is off, but PM couldn't save that.";
    });
    await press(streaming());
    expect(screen.getByRole("alert").textContent).toContain("couldn't save that");
    expect(streaming().getAttribute("aria-checked")).toBe("false");
  });

  it("stays off after an on that couldn't be saved", async () => {
    await open();
    ipc.setMapStreaming.mockRejectedValue("PM couldn't save that, so streaming stays off.");
    await press(streaming());
    expect(screen.getByRole("alert").textContent).toContain("stays off");
    expect(streaming().getAttribute("aria-checked")).toBe("false");
  });

  it("says what is kept, for how long and that turning it off keeps it, and clears it", async () => {
    await open({ keptBytes: 12 * MB });
    expect(screen.getByTestId("map-kept").textContent).toBe("12 MB");
    const said = screen.getByRole("dialog").textContent;
    expect(said).toContain("30 days");
    expect(said).toContain("200 MB at most");
    expect(said).toContain("Turning streaming off doesn't delete it");
    // The size is in a status that was there before it changed, so the change is announced, and the
    // button pressed keeps its focus though there is nothing left for it to do.
    const kept = () => screen.getByTestId("map-kept").closest('[role="status"]')!;
    const status = kept();
    expect(status.textContent).toBe("Kept: 12 MB");
    clear().focus();
    await press(clear());
    expect(ipc.clearMapData).toHaveBeenCalledTimes(1);
    expect(kept()).toBe(status);
    expect(status.textContent).toBe("Kept: Nothing");
    expect(clear().disabled).toBe(false);
    expect(clear().getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(clear());
    await press(clear());
    expect(ipc.clearMapData).toHaveBeenCalledTimes(1);
  });

  it("can be closed", async () => {
    await open();
    await press(screen.getByRole("button", { name: "Close" }));
    expect(onClose).toHaveBeenCalled();
  });
});
