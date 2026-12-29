// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// "Show on map" from the press to the mod's frame (#1397): the press opens the mod's tab, waits there until
// the frame has its port, is handed over once, and is dropped by everything that ends what it meant. The
// hook, the tab host, the tab and the frame are the real ones; the test plays the backend and the frame.

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ModRowsContext } from "../../lib/modRows";
import type { ModInfo } from "../../lib/modsTypes";
import type { View } from "../../lib/nav";
import { useShowPlace, type PlaceKeys } from "../../lib/showPlace";
import { ModTabHost } from "./ModTabHost";
import { RUNNING, mod, standing } from "./modFixtures";

const modShowPlace = vi.fn();
const disclaimer = vi.fn();
const suspended = vi.fn();
let sessions = 0;
let hears: ((message: unknown) => void) | null = null;
vi.mock("../../lib/ipc", () => ({
  modsHeartbeat: () => Promise.resolve(),
  modFrameOpen: (_mod: string, onEvent: (message: unknown) => void) => {
    hears = onEvent;
    sessions += 1;
    return Promise.resolve({ entryUrl: "pmmod://localhost/map", session: `session-${sessions}` });
  },
  modFrameClose: () => Promise.resolve(),
  modCall: () => Promise.resolve({ kind: "value", value: null }),
  modEventsAck: () => Promise.resolve(),
  modThemeChanged: () => Promise.resolve(),
  modShowPlace: (session: string, place: unknown) => modShowPlace(session, place),
  modsDisclaimerState: () => disclaimer(),
  acceptModsDisclaimer: () => Promise.resolve(),
  suspendModFrames: () => suspended(),
  vaultStatus: () => Promise.resolve({ vault_id: "vault-a" }),
  onVaultFault: () => Promise.resolve(() => {}),
  onModsChanged: () => Promise.resolve(() => {}),
}));
vi.mock("../../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({ system: "daybook", mode: "dark", accent: "ink", depth: "standard" }),
}));
vi.mock("../../lib/capabilities", () => ({ useDevMode: () => ({ devMode: false }) }));
vi.mock("../../lib/reader", () => ({ useReader: () => ({ openReaderById: () => {} }) }));

const PERSON = "0a1b2c3d4e5f60718293a4b5c6d7e8f9";
const HOME: PlaceKeys = { person: PERSON, kind: "address", id: "12" };
const NOW: PlaceKeys = { person: PERSON, kind: "now", id: "13" };

const MAP: ModInfo = mod({
  id: "atlas.a-map",
  name: "A map",
  tier: "first",
  navTab: "A map",
  showsPlaces: true,
});

function People({ open }: { open: boolean }) {
  const [view, setView] = useState<View>("people");
  const { show, held, taken } = useShowPlace({ view, open, onOpen: setView });
  return (
    <>
      <p data-testid="view">{view}</p>
      {show && <button onClick={() => show(HOME)}>Home</button>}
      {show && <button onClick={() => show(NOW)}>Now</button>}
      <button onClick={() => setView("people")}>Back to People</button>
      <button onClick={() => setView(`mod:${MAP.id}`)}>The map&apos;s tab</button>
      <button onClick={() => setView(`mod:${mod().id}`)}>Another mod&apos;s tab</button>
      <ModTabHost
        view={view}
        onOpenMods={() => {}}
        onOpenSettings={() => {}}
        held={held}
        onPlaceTaken={taken}
      />
    </>
  );
}

const app = (rows: ModInfo[], { open = true, loaded = true } = {}) => (
  <ModRowsContext.Provider
    value={{ rows, loaded, problem: null, refresh: () => Promise.resolve() }}
  >
    <People open={open} />
  </ModRowsContext.Provider>
);

const press = (name: string) => act(async () => fireEvent.click(screen.getByText(name)));
const settle = () => act(async () => {});
const frame = () =>
  waitFor(() => {
    const found = document.querySelector("iframe");
    if (!found) throw new Error("no frame yet");
    return found;
  });

/** The frame has loaded, and asks PM for its port. */
async function connect() {
  const source = (await frame()).contentWindow!;
  vi.spyOn(source, "postMessage").mockImplementation(() => {});
  await act(async () => {
    const data = { pm: "connect", version: 1 };
    window.dispatchEvent(new MessageEvent("message", { data, origin: "null", source }));
  });
}

beforeEach(() => {
  sessions = 0;
  hears = null;
  modShowPlace.mockReset().mockResolvedValue(undefined);
  disclaimer.mockReset().mockResolvedValue({ accepted: true, problem: null });
  suspended.mockReset().mockResolvedValue(undefined);
});
afterEach(cleanup);

describe("a press of Show on map", () => {
  it("opens the map's tab, and is handed over once its frame can hear it", async () => {
    render(app([mod(), MAP]));
    await press("Home");
    expect(screen.getByTestId("view").textContent).toBe(`mod:${MAP.id}`);
    await frame();
    expect(modShowPlace).not.toHaveBeenCalled();
    await connect();
    expect(modShowPlace.mock.calls).toEqual([["session-1", HOME]]);
    // Once: neither a visit later nor another look at the rows says it again.
    await press("Back to People");
    await press("The map's tab");
    await connect();
    expect(modShowPlace).toHaveBeenCalledTimes(1);
  });

  it("is handed over at once when the tab is open, also for the same place again", async () => {
    render(app([MAP]));
    await press("The map's tab");
    await connect();
    await press("Home");
    await press("Now");
    await press("Now");
    expect(modShowPlace.mock.calls.map(([, place]) => place)).toEqual([HOME, NOW, NOW]);
    expect(sessions).toBe(1);
  });

  it("reaches the frame of a tab that was just left and is still there", async () => {
    render(app([MAP]));
    await press("The map's tab");
    await connect();
    // The frame is still saving when the person is back.
    suspended.mockReturnValue(new Promise(() => {}));
    await press("Back to People");
    await press("Home");
    expect(modShowPlace.mock.calls).toEqual([["session-1", HOME]]);
  });

  it("takes the keyboard along to the map, unless the person has it somewhere else by then", async () => {
    render(app([MAP]));
    await press("Home");
    await connect();
    expect(document.activeElement).toBe(await frame());
    const elsewhere = screen.getByText("Back to People");
    elsewhere.focus();
    await press("Now");
    expect(modShowPlace).toHaveBeenCalledTimes(2);
    expect(document.activeElement).toBe(elsewhere);
  });

  it("leaves the keyboard alone when the tab is opened any other way", async () => {
    render(app([MAP]));
    await press("The map's tab");
    await connect();
    expect(document.activeElement).toBe(document.body);
  });

  it("is the newest one alone", async () => {
    render(app([MAP]));
    await press("Home");
    await press("Now");
    await connect();
    expect(modShowPlace.mock.calls).toEqual([["session-1", NOW]]);
  });

  it("waits behind the notice about mods", async () => {
    disclaimer.mockResolvedValue({ accepted: false, problem: null });
    render(app([MAP]));
    await press("Home");
    await settle();
    expect(document.querySelector("iframe")).toBeNull();
    disclaimer.mockResolvedValue({ accepted: true, problem: null });
    await press("I understand");
    await connect();
    expect(modShowPlace.mock.calls).toEqual([["session-1", HOME]]);
  });

  const update = () =>
    act(async () => hears!({ name: "session.closed", seq: 1, payload: { reason: "replaced" } }));

  it("goes to the frame that takes the place of one an update ended", async () => {
    render(app([MAP]));
    await press("Home");
    await frame();
    await update();
    await connect();
    expect(modShowPlace.mock.calls).toEqual([["session-2", HOME]]);
  });

  it("isn't said again to the next frame, nor to that one before it can hear", async () => {
    render(app([MAP]));
    await press("Home");
    await connect();
    expect(modShowPlace).toHaveBeenCalledTimes(1);
    await update();
    await connect();
    expect(modShowPlace).toHaveBeenCalledTimes(1);
    await update();
    await frame();
    await press("Now");
    expect(modShowPlace).toHaveBeenCalledTimes(1);
    await connect();
    expect(modShowPlace.mock.calls).toEqual([
      ["session-1", HOME],
      ["session-3", NOW],
    ]);
  });

  it("isn't told to another mod's frame that is still there", async () => {
    render(app([mod({ navTab: "Another" }), MAP]));
    await press("Another mod's tab");
    await connect();
    suspended.mockReturnValue(new Promise(() => {}));
    await press("Home");
    await settle();
    expect(document.querySelectorAll("iframe")).toHaveLength(2);
    expect(modShowPlace).not.toHaveBeenCalled();
  });

  it("isn't told to a frame whose session is over", async () => {
    render(app([MAP]));
    await press("The map's tab");
    await connect();
    await act(async () => hears!({ name: "mod.paused", seq: 1, payload: {} }));
    await press("Home");
    expect(modShowPlace).not.toHaveBeenCalled();
  });

  const paused = { ...MAP, state: standing("paused-by-you"), showsPlaces: false };
  const back = { ...MAP, state: RUNNING };
  it.each([
    ["the tab is left", () => press("Back to People"), () => press("The map's tab")],
    ["the mod is paused", app([paused]), app([back])],
    ["it may no longer know where people are", app([{ ...MAP, showsPlaces: false }]), app([MAP])],
    ["the mod is removed", app([]), app([MAP])],
    ["the vault is changed", app([], { loaded: false }), app([MAP])],
    ["the vault or PM is locked", app([MAP], { open: false }), app([MAP])],
  ])("is dropped when %s", async (_why, goes, returns) => {
    const { rerender } = render(app([MAP]));
    await press("Home");
    await frame();
    for (const step of [goes, returns]) {
      if (typeof step === "function") await step();
      else await act(async () => rerender(step));
    }
    await press("The map's tab");
    await connect();
    expect(modShowPlace).not.toHaveBeenCalled();
  });

  it("isn't offered where there is no map to open", async () => {
    const { rerender } = render(app([MAP]));
    expect(screen.getByText("Home")).toBeTruthy();
    for (const none of [
      app([]),
      app([mod()]),
      app([paused]),
      app([MAP], { open: false }),
      app([{ ...MAP, showsPlaces: false }]),
    ]) {
      await act(async () => rerender(none));
      expect(screen.queryByText("Home")).toBeNull();
    }
  });
});
