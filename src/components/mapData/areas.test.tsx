// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Areas in the "Map data" window: nothing is downloaded but by a press on a button that has been there
// for a moment, who hears it and what a folder gives away are said beside the choices, one that is pressed
// for while another comes in waits its turn, a part that ended goes on only by another press, and deleting
// asks once.

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { MapAreaInfo, MapAreaSize, MapDataInfo } from "../../lib/types";
import type { AreaRequest } from "../mods/modPageHooks";

const ipc = vi.hoisted(() => ({
  getMapData: vi.fn(),
  setMapStreaming: vi.fn(),
  clearMapData: vi.fn(),
  sizeMapArea: vi.fn(),
  chooseMapFolder: vi.fn(),
  useOwnMapFolder: vi.fn(),
  openMapFolder: vi.fn(),
  downloadMapArea: vi.fn(),
  downloadNextMapPart: vi.fn(),
  stopMapDownload: vi.fn(),
  keepMapAreaHere: vi.fn(),
  deleteMapArea: vi.fn(),
}));
vi.mock("../../lib/ipc", () => ipc);
// The primitives reach for `useTheme`; the real provider pulls in IPC.
vi.mock("../../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({ system: "daybook", mode: "dark", accent: "ink", depth: "standard" }),
}));

import { PROMPT_GUARD_MS } from "../mods/ModPermissionPrompt";
import { LOOK_EVERY_MS, MapDataWindow } from "./MapDataWindow";

const MB = 1024 * 1024;
const asked: AreaRequest = { bounds: [4.5, 52.2, 5.1, 52.4], name: "Amsterdam" };
const sizes: MapAreaSize[] = [
  { maxZoom: 14, squares: 666, bytes: 40 * MB, parts: 1, tooLarge: false },
  { maxZoom: 13, squares: 190, bytes: 12 * MB, parts: 1, tooLarge: false },
];
const area: MapAreaInfo = {
  id: "a1",
  name: "Amsterdam",
  bounds: asked.bounds,
  maxZoom: 14,
  state: "ready",
  place: "here",
  bytes: 48 * MB,
  squares: 666,
  of: 666,
  end: "ready",
  at: new Date(2026, 11, 19, 10).toISOString(),
  folder: null,
};
const going: MapAreaInfo = { ...area, state: "downloading", squares: 60, bytes: 4 * MB, end: null };
const partly: MapAreaInfo = { ...area, state: "partial", squares: 300, end: "limit" };
/** All of it came, and not to the folder it was for. */
const waiting: MapAreaInfo = { ...area, state: "partial", end: "folder", folder: "/media/maps" };

/** Pressed for while Amsterdam comes in. */
const inLine: MapAreaInfo = {
  ...area,
  id: "a2",
  name: "Haarlem",
  state: "waiting",
  squares: 0,
  bytes: 0,
  end: null,
};

let now: MapDataInfo;
const onClose = vi.fn();
const wait = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const press = (what: HTMLElement) => act(async () => void fireEvent.click(what));
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const said = () => screen.getByRole("dialog", { name: "Map data" }).textContent;

/** The window, its buttons not yet to be pressed. */
async function appear(areas: MapAreaInfo[], request?: AreaRequest) {
  now = { ...now, areas };
  render(<MapDataWindow area={request} onClose={onClose} />);
  await wait(0);
}
async function open(areas: MapAreaInfo[], request?: AreaRequest) {
  await appear(areas, request);
  await wait(PROMPT_GUARD_MS);
}
/** What PM answers from now on. */
const stands = (...areas: MapAreaInfo[]) => (now = { ...now, areas });

beforeEach(() => {
  vi.useFakeTimers();
  now = {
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
    listsToGet: ["towns", "world", "GB", "NL", "CA"],
    folder: "/home/pm/map/areas",
    folderIsOwn: true,
  };
  ipc.getMapData.mockImplementation(async () => now);
  ipc.sizeMapArea.mockImplementation(async () => sizes);
  ipc.downloadMapArea.mockImplementation(async () => stands(going));
  ipc.downloadNextMapPart.mockImplementation(async () => stands(going));
  ipc.stopMapDownload.mockImplementation(async () => stands({ ...partly, end: "stopped" }));
  ipc.deleteMapArea.mockImplementation(async () => stands());
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("Download this area", () => {
  it("shows the area it was opened on, what it comes to and who would hear, and begins nothing", async () => {
    await open([], asked);
    const text = said();
    expect(text).toContain("About 41 by 22 km, around 52.30° N, 4.80° E.");
    expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("Amsterdam");
    expect(text).toContain("About 40 MB.");
    expect(text).toContain(
      "PM asks OpenFreeMap for every square of this area. OpenFreeMap, and Cloudflare, which carries its " +
        "traffic, can see your internet address and which area you ask for. With streaming off, looking " +
        "at it afterwards asks nobody. With streaming on, PM still asks for what the area doesn't have.",
    );
    expect(text).toContain(
      "Anyone who can open a folder you choose can read the areas there, and see which places interested you.",
    );
    await wait(60_000);
    expect(ipc.downloadMapArea).not.toHaveBeenCalled();
    expect(ipc.setMapStreaming).not.toHaveBeenCalled();
    expect(text).not.toContain("somebody's home tells");
  });

  it("says at the top what it is for and that Download starts it, and under Download what goes on", async () => {
    await open([area], asked);
    const is =
      "This keeps the part of the map you were looking at on this computer, so you can look at it without the internet.";
    const starts = " Nothing is downloaded until you press Download.";
    const goesOn =
      "After you press Download, you can close this window. The download goes on while PM is open.";
    const text = said() ?? "";
    expect(screen.getByRole("heading", { name: "Download this area" })).toBeTruthy();
    expect(text).toContain(`Download this area${is}${starts}About 41 by 22 km`);
    expect(text.indexOf(goesOn)).toBeGreaterThan(text.indexOf("PM asks OpenFreeMap for every"));
    // The areas below don't say again what one is, until the form is gone.
    expect(text).not.toContain("An area is the map itself");
    await press(button("Download"));
    expect(said()).not.toContain(is);
    expect(said()).toContain("An area is the map itself");
    cleanup();
    ipc.sizeMapArea.mockResolvedValue(sizes.map((size) => ({ ...size, tooLarge: true })));
    await open([], asked);
    // Nothing of this area can be kept, so only what a download is for is said.
    expect(said()).toContain(
      "A download keeps a part of the map on this computer, so you can look at it without the internet.",
    );
    expect(said()).not.toContain(is);
    expect(said()).not.toContain(starts);
  });

  it("says what an area round a home gives away, to whom PM holds streets back for people", async () => {
    const ofPeople: AreaRequest = { ...asked, name: null, showsPeople: true };
    const words =
      "An area drawn closely round somebody's home tells OpenFreeMap roughly where that is. A whole town doesn't.";
    await open([], ofPeople);
    expect(said()).toContain(words);
    expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("");
    cleanup();
    now = { ...now, townLevel: false };
    await open([], ofPeople);
    expect(said()).not.toContain(words);
  });

  it("takes no press until the button has been there for a moment", async () => {
    let answer: (is: MapAreaSize[]) => void = () => {};
    ipc.sizeMapArea.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    await appear([], asked);
    // However long the window was open without it: the wait is the button's own.
    await wait(PROMPT_GUARD_MS * 4);
    expect(screen.queryByRole("button", { name: "Download" })).toBeNull();
    expect(screen.queryByRole("switch")).toBeNull();
    await act(async () => answer(sizes));
    await press(button("Download"));
    await wait(PROMPT_GUARD_MS - 1);
    await press(button("Download"));
    expect(ipc.downloadMapArea).not.toHaveBeenCalled();
    await wait(1);
    await press(button("Download"));
    expect(ipc.downloadMapArea).toHaveBeenCalledTimes(1);
  });

  it("downloads what was chosen, once, and leaves the way to stop it under the finger", async () => {
    await open([], asked);
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Canals" } });
    fireEvent.click(screen.getByRole("radio", { name: /^Streets(?! and)/ }));
    await press(button("Download"));
    expect(ipc.downloadMapArea.mock.calls).toEqual([["Canals", asked.bounds, 13]]);
    expect(ipc.setMapStreaming).not.toHaveBeenCalled();
    // The form went with the press: another area is another request.
    expect(screen.queryByRole("button", { name: "Download" })).toBeNull();
    expect(document.activeElement).toBe(button("Stop downloading Amsterdam"));
  });

  it("offers only what fits in one download, and says so when neither does", async () => {
    ipc.sizeMapArea.mockResolvedValue([{ ...sizes[0], tooLarge: true }, sizes[1]]);
    await open([], asked);
    const near = screen.getByRole("radio", { name: /Streets and buildings/ }) as HTMLInputElement;
    expect(near.disabled).toBe(true);
    await press(button("Download"));
    expect(ipc.downloadMapArea.mock.calls[0][2]).toBe(13);
    cleanup();
    ipc.sizeMapArea.mockResolvedValue(sizes.map((size) => ({ ...size, tooLarge: true })));
    await open([], asked);
    expect(said()).toContain("That's too large for one download.");
    expect(screen.queryByRole("button", { name: "Download" })).toBeNull();
  });

  it("shows which folder it goes to, and leaves the choice of it to one place for all areas", async () => {
    await open([], asked);
    expect(screen.getByTestId("map-area-folder").textContent).toContain("PM's own folder");
    await press(button("Download"));
    expect(ipc.downloadMapArea).toHaveBeenLastCalledWith("Amsterdam", asked.bounds, 14);
    cleanup();
    now = { ...now, folder: "/media/maps", folderIsOwn: false };
    await open([], asked);
    expect(screen.getByTestId("map-area-folder").textContent).toBe("/media/maps");
  });

  it("keeps the form, and says why, when the download couldn't begin", async () => {
    ipc.downloadMapArea.mockRejectedValue("There isn't enough room in that folder.");
    await open([], asked);
    await press(button("Download"));
    expect(screen.getByRole("alert").textContent).toContain("isn't enough room");
    expect(button("Download")).toBeTruthy();
  });

  it("can be pressed while another comes in, and says that this one waits its turn", async () => {
    ipc.downloadMapArea.mockImplementation(async () => stands(inLine, going));
    await open([going], { ...asked, name: "Haarlem" });
    expect(said()).toContain("PM downloads one area at a time, so this one waits its turn.");
    const get = button("Download");
    expect(get.getAttribute("aria-disabled")).toBeNull();
    await press(get);
    expect(ipc.downloadMapArea).toHaveBeenCalledTimes(1);
    expect(said()).toContain("Waiting for its turn: PM downloads one area at a time.");
    // What stands under the finger now takes that one back.
    expect(document.activeElement).toBe(button("Cancel Haarlem"));
  });
});

describe("Map areas", () => {
  it("says what an area is good for without the internet, and how to get one, with and without any", async () => {
    const is =
      "An area is the map itself, of one place. Once it's here you can look at it without the internet, as close as you chose.";
    await open([]);
    expect(said()).toContain(
      `None yet. ${is} To get one, go close to the place on the map and press Download there.`,
    );
    cleanup();
    await open([area]);
    expect(said()).toContain(
      `${is} To get another, go close to the place on the map and press Download there.`,
    );
  });

  it("lets one that waits be taken back, and says when one ended while the next begins", async () => {
    const third = { ...inLine, id: "a3", name: "Leiden" };
    ipc.stopMapDownload.mockImplementation(async () => stands(inLine, going));
    await open([third, inLine, going]);
    const back = button("Cancel Leiden");
    back.focus();
    await press(back);
    expect(ipc.stopMapDownload.mock.calls).toEqual([["a3"]]);
    // Nothing of it was here, so its row went, and the keyboard is still among the areas.
    expect(said()).not.toContain("Leiden");
    const heading = screen.getByRole("heading", { name: "Map areas" });
    expect(document.activeElement).toBe(heading.closest("section"));
    stands({ ...inLine, state: "downloading", squares: 1 }, area);
    await wait(LOOK_EVERY_MS);
    expect(screen.getByTestId("map-area-ended").textContent).toBe(
      "Amsterdam: 48 MB, downloaded 19-12-2026.",
    );
    ipc.stopMapDownload.mockImplementation(async () => stands(area));
    await press(button("Stop downloading Haarlem"));
    expect(ipc.stopMapDownload).toHaveBeenLastCalledWith("a2");
  });

  it("follows one that waits for a download that is no longer shown, and says each that ended", async () => {
    await open([inLine]);
    stands(
      { ...inLine, state: "downloading", squares: 1 },
      { ...inLine, id: "a3", name: "Leiden" },
    );
    await wait(LOOK_EVERY_MS);
    expect(button("Stop downloading Haarlem")).toBeTruthy();
    // Both ended between two looks.
    stands({ ...area, id: "a2", name: "Haarlem" }, { ...partly, id: "a3", name: "Leiden" });
    await wait(LOOK_EVERY_MS);
    const ended = screen.getByTestId("map-area-ended").textContent;
    expect(ended).toContain("Haarlem: 48 MB, downloaded 19-12-2026.");
    expect(ended).toContain("Leiden: Partly here");
  });

  it("holds up nothing on the other rows while one comes in", async () => {
    const whole = { ...area, id: "a4", name: "Utrecht" };
    const elsewhere = { ...waiting, id: "a5", name: "Delft" };
    ipc.downloadNextMapPart.mockImplementation(async () => now);
    ipc.keepMapAreaHere.mockImplementation(async () => now);
    await open([{ ...partly, id: "a3", name: "Leiden" }, elsewhere, whole, going]);
    for (const name of [
      "Download the next part: Leiden",
      "Put it in the folder: Delft",
      "Keep Delft in PM's own folder",
      "Delete Utrecht",
      "Delete Amsterdam",
    ]) {
      expect(button(name).getAttribute("aria-disabled"), name).toBeNull();
    }
    await press(button("Download the next part: Leiden"));
    await press(button("Keep Delft in PM's own folder"));
    expect(ipc.downloadNextMapPart.mock.calls).toEqual([["a3"]]);
    expect(ipc.keepMapAreaHere.mock.calls).toEqual([["a5", "here"]]);
  });

  it("follows a download, says when it ended, and looks no more after that", async () => {
    await open([going]);
    expect(screen.getByRole("progressbar").getAttribute("aria-valuetext")).toBe(
      "60 of 666 squares",
    );
    stands({ ...going, squares: 400 });
    await wait(LOOK_EVERY_MS);
    expect(said()).toContain("400 of 666 squares");
    expect(said()).toContain(
      "This goes on when you close the window. Stop ends it, and so does closing PM.",
    );
    // The switch says nothing of it that isn't so.
    expect(said()).toContain("An area is being downloaded now");
    expect(screen.getByTestId("map-area-ended").textContent).toBe("");
    button("Stop downloading Amsterdam").focus();
    stands(area);
    await wait(LOOK_EVERY_MS);
    expect(said()).not.toContain("An area is being downloaded now");
    // Stop went, and the keyboard is on that row's Delete.
    expect(document.activeElement).toBe(button("Delete Amsterdam"));
    expect(screen.getByTestId("map-area-ended").textContent).toBe(
      "Amsterdam: 48 MB, downloaded 19-12-2026.",
    );
    expect(screen.queryByRole("progressbar")).toBeNull();
    const looked = ipc.getMapData.mock.calls.length;
    await wait(LOOK_EVERY_MS * 10);
    expect(ipc.getMapData).toHaveBeenCalledTimes(looked);
  });

  it("doesn't get back one that was deleted while a look was under way", async () => {
    const other = { ...area, id: "a2", name: "Haarlem" };
    ipc.deleteMapArea.mockImplementation(async () => stands(going));
    await open([going, other]);
    let late: (is: MapDataInfo) => void = () => {};
    const before = now;
    ipc.getMapData.mockReturnValueOnce(new Promise((resolve) => (late = resolve)));
    await wait(LOOK_EVERY_MS - PROMPT_GUARD_MS);
    await press(button("Delete Haarlem"));
    await press(button("Delete"));
    expect(said()).not.toContain("Haarlem");
    await act(async () => late(before));
    expect(said()).not.toContain("Haarlem");
    // And the window still looks.
    stands(area);
    await wait(LOOK_EVERY_MS);
    expect(said()).toContain("downloaded 19-12-2026");
  });

  it("goes on with a part only by a press, and not by one that was meant for Stop", async () => {
    await open([going]);
    button("Stop downloading Amsterdam").focus();
    stands(partly);
    await wait(LOOK_EVERY_MS - PROMPT_GUARD_MS);
    // It ended by itself: the same button is now the next part's, and the finger was on its way.
    const next = button("Download the next part: Amsterdam");
    expect(document.activeElement).toBe(next);
    await press(next);
    expect(ipc.downloadNextMapPart).not.toHaveBeenCalled();
    await wait(60_000);
    expect(ipc.downloadNextMapPart).not.toHaveBeenCalled();
    await press(next);
    expect(ipc.downloadNextMapPart.mock.calls).toEqual([["a1"]]);
    // And the second half of a double-click there doesn't stop what the first half began.
    fireEvent.click(button("Stop downloading Amsterdam"), { detail: 2 });
    expect(ipc.stopMapDownload).not.toHaveBeenCalled();
    await press(button("Stop downloading Amsterdam"));
    expect(ipc.stopMapDownload.mock.calls).toEqual([["a1"]]);
  });

  it("holds the next part's button too when the window has just opened", async () => {
    await appear([partly]);
    await press(button(/Download the next part/));
    expect(ipc.downloadNextMapPart).not.toHaveBeenCalled();
    await wait(PROMPT_GUARD_MS);
    await press(button(/Download the next part/));
    expect(ipc.downloadNextMapPart).toHaveBeenCalledTimes(1);
  });

  it("offers a whole one nothing but to be deleted, and asks once before that", async () => {
    await open([area]);
    expect(screen.queryByRole("button", { name: /next part|Stop/ })).toBeNull();
    await press(button("Delete Amsterdam"));
    let question = screen.getByRole("dialog", { name: "Delete “Amsterdam”?" });
    expect(question.textContent).toContain("This frees 48 MB.");
    await press(within(question).getByRole("button", { name: "Cancel" }));
    expect(ipc.deleteMapArea).not.toHaveBeenCalled();
    await press(button("Delete Amsterdam"));
    question = screen.getByRole("dialog", { name: "Delete “Amsterdam”?" });
    await press(within(question).getByRole("button", { name: "Delete" }));
    expect(ipc.deleteMapArea.mock.calls).toEqual([["a1", "here"]]);
    expect(screen.queryByRole("dialog", { name: "Delete “Amsterdam”?" })).toBeNull();
    expect(said()).toContain("None yet.");
    // Its button went with it, and the keyboard is still in the window.
    expect(screen.getByRole("dialog", { name: "Map data" }).contains(document.activeElement)).toBe(
      true,
    );
  });

  it("says why one couldn't be deleted, and keeps it on the list", async () => {
    ipc.deleteMapArea.mockRejectedValue("PM couldn't delete that area.");
    await open([area]);
    await press(button("Delete Amsterdam"));
    const question = screen.getByRole("dialog", { name: "Delete “Amsterdam”?" });
    await press(within(question).getByRole("button", { name: "Delete" }));
    expect(screen.getByRole("alert").textContent).toContain("couldn't delete that area");
    expect(button("Delete Amsterdam")).toBeTruthy();
  });

  it("shows where one is kept elsewhere, and that one isn't found", async () => {
    await open([
      { ...area, folder: "/media/maps" },
      { ...area, id: "a2", name: "Haarlem", state: "missing", place: "away" },
    ]);
    expect(said()).toContain("Folder: /media/maps");
    expect(said()).toContain("PM can't find it where it was kept.");
    expect(said()).toContain("They work with streaming off too.");
    expect(said()).toContain(
      "A mod that shows the map sees which areas you have and what they are called, but not where you keep them.",
    );
  });

  it("looks again before it words the question, and sends what the question said", async () => {
    const kept = { ...area, folder: "/media/maps" };
    const missing = { ...kept, state: "missing", place: "away" } as const;
    await open([kept]);
    // The drive went since the window looked.
    stands(missing);
    await press(button("Delete Amsterdam"));
    const question = () => screen.getByRole("dialog", { name: "Delete “Amsterdam”?" });
    expect(question().textContent).toContain("It was in /media/maps.");
    expect(question().textContent).toContain("it isn't encrypted");
    // It is back while the question is open: PM refuses, and the row is shown as it is.
    stands(kept);
    await act(async () => void fireEvent.focus(window));
    expect(question().textContent, "what was asked stands").toContain("only takes it off the list");
    ipc.deleteMapArea.mockRejectedValue("PM can reach that area's file again.");
    await press(within(question()).getByRole("button", { name: "Delete" }));
    expect(ipc.deleteMapArea.mock.calls).toEqual([["a1", "away"]]);
    expect(screen.queryByRole("dialog", { name: "Delete “Amsterdam”?" })).toBeNull();
    expect(screen.getByRole("alert").textContent).toContain("can reach that area's file again");
    expect(said()).toContain("48 MB, downloaded 19-12-2026.");
    await press(button("Delete Amsterdam"));
    expect(question().textContent).toContain("PM deletes its file (48 MB) from /media/maps");
  });

  it("looks again when the person comes back to the window", async () => {
    await open([area]);
    stands({ ...area, state: "missing", place: "away" });
    expect(said()).not.toContain("PM can't find it");
    await act(async () => void fireEvent.focus(window));
    expect(said()).toContain("PM can't find it where it was kept.");
  });

  it("puts one that is all here in its folder by a press that says so, or keeps it in PM's own", async () => {
    await open([waiting]);
    expect(said()).toContain("All of it is here, in PM's own folder for now, 48 MB.");
    expect(screen.queryByRole("button", { name: /next part/ })).toBeNull();
    await press(button("Put it in the folder: Amsterdam"));
    expect(ipc.downloadNextMapPart.mock.calls).toEqual([["a1"]]);
    cleanup();
    ipc.keepMapAreaHere.mockImplementation(async () => stands(area));
    await open([waiting]);
    const keep = button("Keep Amsterdam in PM's own folder");
    keep.focus();
    await press(keep);
    expect(ipc.keepMapAreaHere.mock.calls).toEqual([["a1", "here"]]);
    expect(said()).toContain("48 MB, downloaded 19-12-2026.");
    expect(document.activeElement).toBe(button("Delete Amsterdam"));
  });

  it("offers PM's own folder for any that isn't whole and was to go elsewhere", async () => {
    await open([partly]);
    expect(screen.queryByRole("button", { name: /own folder/ })).toBeNull();
    cleanup();
    ipc.keepMapAreaHere.mockImplementation(async () => stands(partly));
    await open([{ ...partly, folder: "/media/maps", place: "away" }]);
    await press(button("Keep Amsterdam in PM's own folder"));
    // With what the row said of that folder, since PM forgets it after.
    expect(ipc.keepMapAreaHere.mock.calls).toEqual([["a1", "away"]]);
    cleanup();
    await open([{ ...going, folder: "/media/maps" }]);
    expect(screen.queryByRole("button", { name: /own folder/ })).toBeNull();
  });

  it("doesn't call it a download when PM only puts one in its place", async () => {
    await open([{ ...going, squares: 666, folder: "/media/maps" }]);
    expect(said()).toContain("All of it is here. PM is putting it in its place.");
    expect(said()).not.toContain("An area is being downloaded now");
  });

  it("looks again by itself while a folder doesn't answer", async () => {
    await open([{ ...area, state: "missing", place: "unreadable", folder: "/media/maps" }]);
    stands({ ...area, folder: "/media/maps" });
    await wait(LOOK_EVERY_MS);
    expect(said()).toContain("48 MB, downloaded 19-12-2026.");
    const looked = ipc.getMapData.mock.calls.length;
    await wait(LOOK_EVERY_MS * 10);
    expect(ipc.getMapData).toHaveBeenCalledTimes(looked);
  });

  it("says that areas may be left that PM's list didn't tell it of, with and without others", async () => {
    const words =
      'files that end in ".mbtiles" may still be in folders you chose. They aren\'t encrypted.';
    await open([area]);
    expect(said()).not.toContain(words);
    for (const areas of [[], [area]]) {
      cleanup();
      now = { ...now, listUnread: true };
      await open(areas);
      expect(said()).toContain(words);
      expect(said()).not.toContain("None yet");
    }
  });
});

describe("Where areas are kept", () => {
  const folder = () => screen.getByTestId("map-folder");

  it("is PM's own folder until the person chooses one, which then stays for every area", async () => {
    await open([]);
    expect(folder().textContent).toBe("In PM's own folder on this computer/home/pm/map/areas");
    expect(said()).toContain("It isn't in your vault, so your backups don't grow with it");
    expect(screen.queryByRole("button", { name: "Use PM's own folder" })).toBeNull();
    // Closing the system's window chooses nothing.
    ipc.chooseMapFolder.mockResolvedValue(null);
    await press(button("Choose another folder…"));
    expect(folder().textContent).toContain("PM's own folder");
    ipc.chooseMapFolder.mockImplementation(
      async () => (now = { ...now, folder: "/media/maps", folderIsOwn: false }),
    );
    await press(button("Choose another folder…"));
    expect(folder().textContent).toBe("In the folder you chose/media/maps");
    expect(said()).toContain("The ones you had stay where they are.");
    // Said to a screen reader, both ways, and the keyboard is on the button beside the one that went.
    const status = folder();
    expect(status.getAttribute("role")).toBe("status");
    ipc.useOwnMapFolder.mockImplementation(
      async () => (now = { ...now, folder: "/home/pm/map/areas", folderIsOwn: true }),
    );
    const undo = button("Use PM's own folder");
    undo.focus();
    await press(undo);
    expect(folder()).toBe(status);
    expect(status.textContent).toContain("PM's own folder");
    expect(document.activeElement).toBe(button("Choose another folder…"));
  });

  it("opens it, and says why when it can't or when a folder can't be used", async () => {
    await open([]);
    ipc.openMapFolder.mockResolvedValue(undefined);
    await press(button("Open folder"));
    expect(ipc.openMapFolder).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alert")).toBeNull();
    ipc.openMapFolder.mockRejectedValue("That folder isn't there now.");
    await press(button("Open folder"));
    expect(screen.getByRole("alert").textContent).toContain("isn't there now");
    ipc.chooseMapFolder.mockRejectedValue("That's inside your vault.");
    await press(button("Choose another folder…"));
    expect(screen.getByRole("alert").textContent).toContain("inside your vault");
    expect(folder().textContent).toContain("PM's own folder");
  });
});
