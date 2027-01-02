// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// @vitest-environment jsdom
//
// "Your places" in Teach: PM says what it found before a place can be kept, the town is what it keeps unless the
// exact spot was asked for, and a place goes only after a question. Every place here is invented.

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { FoundPlace, OwnPlace } from "../lib/types";

const ipc = vi.hoisted(() => ({
  getOwnPlaces: vi.fn(),
  findOwnPlace: vi.fn(),
  saveOwnPlace: vi.fn(),
  joinOwnPlaces: vi.fn(),
  deleteOwnPlace: vi.fn(),
}));
vi.mock("../lib/ipc", () => ipc);
vi.mock("../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({ system: "daybook", mode: "dark", modePref: "system", accent: "ink" }),
}));
vi.mock("./mapData/MapDataWindow", () => ({
  MapDataWindow: ({ country, onClose }: { country: string; onClose: () => void }) => (
    <button onClick={onClose}>{`lists of ${country}`}</button>
  ),
}));

import { ModRowsContext } from "../lib/modRows";
import type { ModInfo } from "../lib/modsTypes";
import { LOOK_AFTER_MS, TeachPlaces } from "./TeachPlaces";

const place = (over: Partial<OwnPlace> = {}): OwnPlace => ({
  ...{ id: 1, name: "Gull Steps", kind: "home", town: "Larkhaven", exact: "spot" },
  ...{ source: "you", confirmed: true },
  ...over,
});
const HOME = place();
const MILL = place({ id: 2, name: "The mill", kind: "work", town: "Fernwick", exact: "postcode" });
const AUNT = place({ id: 3, name: "Aunt Rowan's", kind: "other", exact: "town" });

beforeEach(() => {
  vi.useFakeTimers();
  ipc.getOwnPlaces.mockResolvedValue([HOME, MILL, AUNT]);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.resetAllMocks();
});

/** Let what is under way end, and PM look at what was typed. */
const settle = () => act(() => vi.advanceTimersByTimeAsync(LOOK_AFTER_MS + 1));
const open = async () => {
  render(<TeachPlaces />);
  await settle();
};
const press = async (name: string | RegExp, within_: HTMLElement = document.body) => {
  fireEvent.click(within(within_).getByRole("button", { name }));
  await settle();
};
const type = async (label: string, value: string) => {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
  await settle();
};
const addButton = () => screen.getByRole<HTMLButtonElement>("button", { name: "Add place" });

it("lists each with what it is and how exactly PM knows it, and no position", async () => {
  await open();
  const rows = screen.getAllByRole("listitem").map(({ textContent }) => textContent);
  expect(rows[0]).toContain("Gull StepsHomeLarkhavenThe exact spot");
  expect(rows[1]).toContain("The millWorkFernwickThe area of its postcode");
  expect(rows[2]).toContain("Aunt Rowan'sAnother placeLarkhavenThe town only");
});

it("says which mod offered one, as long as that is installed", async () => {
  const by = (source: string, id: number) => place({ id, source });
  ipc.getOwnPlaces.mockResolvedValue([by("atlas.travel", 1), by("atlas.gone", 2), HOME]);
  const rows = [{ id: "atlas.travel", name: "Travel" }] as ModInfo[];
  render(
    <ModRowsContext.Provider
      value={{ rows, loaded: true, problem: null, refresh: () => Promise.resolve() }}
    >
      <TeachPlaces />
    </ModRowsContext.Provider>,
  );
  await settle();
  const said = screen.getAllByRole("listitem").map(({ textContent }) => textContent);
  expect(said.map((row) => row?.includes("From "))).toEqual([true, false, false]);
  expect(said[0]).toContain("The exact spotFrom Travel");
});

it("in a vault somebody else shares it says whose list it is, and nothing can be added", async () => {
  ipc.getOwnPlaces.mockResolvedValue(null);
  await open();
  expect(
    screen.getByText(/^In a shared vault, PM keeps the places of whoever set it up/),
  ).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Add a place" })).toBeNull();
  expect(screen.queryByText(/^None yet\./)).toBeNull();
});

it("a place is added once PM has found it, to the spot for a home and the town for any other", async () => {
  ipc.getOwnPlaces.mockResolvedValue([]);
  ipc.findOwnPlace.mockImplementation(async (_: string, spot: boolean): Promise<FoundPlace> => ({
    what: "here",
    town: "Larkhaven",
    exact: spot ? "postcode" : "town",
  }));
  ipc.saveOwnPlace.mockResolvedValue([AUNT]);
  await open();
  expect(screen.getByText(/None yet/)).toBeTruthy();
  await press("Add a place");
  await type("Name", "Aunt Rowan's");
  expect(addButton().disabled).toBe(true);
  await type("Where it is", "LH1 2AB");
  expect(ipc.findOwnPlace).toHaveBeenLastCalledWith("LH1 2AB", true);
  expect(screen.getByRole("status").textContent).toBe(
    "Found in Larkhaven. PM knows the area of its postcode.",
  );
  await type("What it is", "other");
  expect(ipc.findOwnPlace).toHaveBeenLastCalledWith("LH1 2AB", false);
  expect(screen.getByRole("status").textContent).toContain("PM knows the town only.");
  fireEvent.click(addButton());
  await settle();
  expect(ipc.saveOwnPlace).toHaveBeenCalledWith(null, "Aunt Rowan's", "other", "LH1 2AB", false);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getAllByRole("listitem")).toHaveLength(1);
});

it("says why a place can't be found, and looks again once the lists are there", async () => {
  ipc.findOwnPlace.mockResolvedValueOnce({ what: "needs", country: "GB" });
  await open();
  await press("Add a place");
  await type("Name", "Home");
  await type("Where it is", "LH1 2AB");
  await press("Get the lists");
  ipc.findOwnPlace.mockResolvedValueOnce({ what: "unknown" });
  await press("lists of GB");
  expect(screen.getByRole("status").textContent).toContain("PM can't tell where that is.");
  expect(addButton().disabled).toBe(true);
  // What was typed is still there.
  expect(screen.getByLabelText<HTMLInputElement>("Name").value).toBe("Home");
});

it("an answer to what was typed before isn't taken for this one", async () => {
  let late: (found: FoundPlace) => void = () => {};
  ipc.findOwnPlace.mockReturnValueOnce(new Promise((done) => (late = done)));
  ipc.findOwnPlace.mockResolvedValueOnce({ what: "unknown" });
  await open();
  await press("Add a place");
  await type("Where it is", "Larkhaven");
  await type("Where it is", "Larkhavenn");
  await act(async () => late({ what: "here", town: "Larkhaven", exact: "town" }));
  expect(screen.getByRole("status").textContent).toContain("PM can't tell where that is.");
});

it("a new name leaves where it is alone", async () => {
  ipc.saveOwnPlace.mockResolvedValue([HOME]);
  await open();
  await press("Edit Gull Steps");
  await type("Name", "The old house");
  await press("Save");
  expect(ipc.saveOwnPlace).toHaveBeenCalledWith(1, "The old house", "home", null, true);
  expect(ipc.findOwnPlace).not.toHaveBeenCalled();
});

it("two are joined into the one that was chosen", async () => {
  ipc.joinOwnPlaces.mockResolvedValue([HOME, MILL]);
  await open();
  await press("Join Aunt Rowan's with another place");
  const dialog = screen.getByRole("dialog");
  expect(within(dialog).getByRole<HTMLButtonElement>("button", { name: "Join" }).disabled).toBe(
    true,
  );
  await type("Keep this place", "1");
  await press("Join", dialog);
  expect(ipc.joinOwnPlaces).toHaveBeenCalledWith(1, 3);
  expect(screen.getAllByRole("listitem")).toHaveLength(2);
});

it("one goes only after a question, and stays when PM can't delete it", async () => {
  ipc.deleteOwnPlace.mockRejectedValue("PM couldn't save that.");
  await open();
  await press("Delete The mill");
  expect(ipc.deleteOwnPlace).not.toHaveBeenCalled();
  await press("Delete", screen.getByRole("dialog"));
  expect(ipc.deleteOwnPlace).toHaveBeenCalledWith(2);
  expect(screen.getByText("PM couldn't save that.")).toBeTruthy();
  expect(screen.getAllByRole("listitem")).toHaveLength(3);
});
