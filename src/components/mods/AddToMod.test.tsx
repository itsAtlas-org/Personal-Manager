// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// "Add to Finances" from the press to the mod's frame (#1405). What holds a press until the frame is there,
// and what drops it, is ShowOnMap.test.tsx's: both go through heldPress.ts. This is what is its own.

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { takersOf, useAddToMod } from "../../lib/addToMod";
import { ModRowsContext } from "../../lib/modRows";
import type { ModInfo } from "../../lib/modsTypes";
import type { View } from "../../lib/nav";
import type { CalendarEvent } from "../../lib/types";
import { ModTabHost } from "./ModTabHost";
import { mod } from "./modFixtures";

const modHandEvents = vi.fn();
vi.mock("../../lib/ipc", () => ({
  modsHeartbeat: () => Promise.resolve(),
  modFrameOpen: () => Promise.resolve({ entryUrl: "pmmod://localhost/list", session: "session-1" }),
  modFrameClose: () => Promise.resolve(),
  modCall: () => Promise.resolve({ kind: "value", value: null }),
  modEventsAck: () => Promise.resolve(),
  modThemeChanged: () => Promise.resolve(),
  modShowPlace: () => Promise.reject(new Error("not a place")),
  modHandEvents: (...args: unknown[]) => modHandEvents(...args),
  modsDisclaimerState: () => Promise.resolve({ accepted: true, problem: null }),
  acceptModsDisclaimer: () => Promise.resolve(),
  suspendModFrames: () => Promise.resolve(),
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

const LIST: ModInfo = mod({
  id: "atlas.a-list",
  name: "A list",
  tier: "first",
  navTab: "My list",
  takesEvents: true,
});
const event = (over: Partial<CalendarEvent> = {}): CalendarEvent => ({
  id: "row-3",
  calendar_id: "gcal:me:bills",
  summary: "Film box",
  description: null,
  location: null,
  start: "2026-12-15",
  end: null,
  all_day: true,
  html_link: null,
  uid: "film@google.com",
  recurring: true,
  ...over,
});

function Calendar({ open }: { open: boolean }) {
  const [view, setView] = useState<View>("calendar");
  const { offer, held, taken } = useAddToMod({ view, open, onOpen: setView });
  return (
    <>
      <p data-testid="view">{view}</p>
      {offer.mods.map(({ id, name }) => (
        <button key={id} onClick={() => offer.add(id, event())}>
          Add to {name}
        </button>
      ))}
      <ModTabHost
        view={view}
        onOpenMods={() => {}}
        onOpenSettings={() => {}}
        held={held}
        onHeldTaken={taken}
      />
    </>
  );
}
const app = (rows: ModInfo[], open = true) => (
  <ModRowsContext.Provider
    value={{ rows, loaded: true, problem: null, refresh: () => Promise.resolve() }}
  >
    <Calendar open={open} />
  </ModRowsContext.Provider>
);

async function pressAndConnect() {
  await act(async () => fireEvent.click(screen.getByText("Add to My list")));
  const source = await waitFor(() => {
    const found = document.querySelector("iframe");
    if (!found) throw new Error("no frame yet");
    return found.contentWindow!;
  });
  expect(modHandEvents).not.toHaveBeenCalled();
  vi.spyOn(source, "postMessage").mockImplementation(() => {});
  await act(async () => {
    const data = { pm: "connect", version: 1 };
    window.dispatchEvent(new MessageEvent("message", { data, origin: "null", source }));
  });
}

beforeEach(() => {
  modHandEvents.mockReset().mockResolvedValue(true);
});
afterEach(cleanup);

describe("Add to a mod", () => {
  it("opens the mod's tab and hands it that one event, once its frame can hear it", async () => {
    render(app([mod(), LIST]));
    await pressAndConnect();
    expect(screen.getByTestId("view").textContent).toBe("mod:atlas.a-list");
    expect(modHandEvents.mock.calls).toEqual([["session-1", "gcal:me:bills", ["row-3"]]]);
    expect(screen.queryByText(/couldn't add that event/)).toBeNull();
  });

  it.each([
    ["nothing was handed over", () => Promise.resolve(false)],
    ["the call fails", () => Promise.reject(new Error("no"))],
  ])("says so when %s", async (_why, answer) => {
    modHandEvents.mockImplementation(answer);
    render(app([LIST]));
    await pressAndConnect();
    expect(screen.getByText(/couldn't add that event/)).toBeTruthy();
    await act(async () => fireEvent.click(screen.getByText("Dismiss")));
    expect(screen.queryByText(/couldn't add that event/)).toBeNull();
  });

  it("is offered only for a mod that takes events, and not while PM is locked", async () => {
    const { rerender } = render(app([mod(), { ...LIST, takesEvents: false }]));
    expect(screen.queryByText(/^Add to/)).toBeNull();
    await act(async () => rerender(app([LIST], false)));
    expect(screen.queryByText(/^Add to/)).toBeNull();
  });

  it("is for a repeating event that isn't in that mod's list yet", () => {
    const offer = { mods: [{ id: "atlas.a-list", name: "My list" }], add: () => {} };
    expect(takersOf(event(), offer, undefined)).toEqual(offer.mods);
    expect(takersOf(event(), offer, "mod:acme.other")).toEqual(offer.mods);
    expect(takersOf(event(), offer, "mod:atlas.a-list")).toEqual([]);
    expect(takersOf(event(), undefined, undefined)).toEqual([]);
    expect(takersOf(event({ recurring: false }), offer, undefined)).toEqual([]);
    expect(takersOf(event({ event_type: "birthday" }), offer, undefined)).toEqual([]);
  });
});
