// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Settings › Connectors › Notion over a stubbed backend: made-up pages only.

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NotionProgress, NotionRoot, NotionStatus } from "../lib/types";

const ipc = vi.hoisted(() => ({
  notionStatus: vi.fn(),
  notionPages: vi.fn(),
  connectNotion: vi.fn(),
  disconnectNotion: vi.fn(),
  lookAtNotion: vi.fn(),
  bringFromNotion: vi.fn(),
  stopNotion: vi.fn(),
  chooseNotionFolder: vi.fn(),
  sidecarStatus: vi.fn(async () => ({ state: "ready" })),
  ensureSidecar: vi.fn(),
}));
const told = vi.hoisted(() => ({ changed: () => {} }));
vi.mock("../lib/ipc", () => ({
  ...ipc,
  onNotionChanged: vi.fn(async (f: () => void) => {
    told.changed = f;
    return () => {};
  }),
}));

import { NotionConnection } from "./NotionConnection";

const NOTHING: NotionProgress = {
  done: 0,
  known: 0,
  now: null,
  added: 0,
  updated: 0,
  same: 0,
  inside: 0,
  deleted: 0,
  pictures: 0,
  files: 0,
  kept: [],
  failed: [],
  failed_in_all: 0,
  missed: {},
  missed_in: [],
};
const status = (over: Partial<NotionStatus> = {}): NotionStatus => ({
  connected: true,
  workspace: "Mia’s workspace",
  doing: "nothing",
  found: 0,
  progress: NOTHING,
  trouble: null,
  listed: false,
  last: null,
  held: 0,
  held_at: null,
  folder: "/home/mia/Documents/Notion files",
  ...over,
});
const root = (id: string, title: string, over: Partial<NotionRoot> = {}): NotionRoot => ({
  id,
  title,
  database: false,
  pages: 1,
  fresh: 1,
  changed: 0,
  deleted: 0,
  ...over,
});

const text = () => document.body.textContent ?? "";
const press = async (name: string | RegExp) => {
  fireEvent.click(screen.getByRole("button", { name }));
  await act(async () => {});
};
const show = async (over: Partial<NotionStatus> = {}, roots: NotionRoot[] = []) => {
  ipc.notionStatus.mockResolvedValue(status(over));
  ipc.notionPages.mockResolvedValue(roots);
  render(<NotionConnection />);
  await act(async () => {});
};

beforeEach(() => {
  vi.clearAllMocks();
  for (const f of [
    ipc.connectNotion,
    ipc.disconnectNotion,
    ipc.lookAtNotion,
    ipc.bringFromNotion,
    ipc.stopNotion,
  ])
    f.mockResolvedValue(undefined);
  ipc.chooseNotionFolder.mockResolvedValue(true);
});
afterEach(cleanup);

describe("Notion in Settings", () => {
  it("takes a key, empties the field at once, and looks", async () => {
    await show({ connected: false, workspace: null });
    const field = screen.getByLabelText<HTMLInputElement>("Key from Notion");
    expect(field.type).toBe("password");
    fireEvent.change(field, { target: { value: "made-up" } });
    ipc.connectNotion.mockRejectedValueOnce("Notion doesn't accept this key.");
    await press("Connect");
    expect(field.value).toBe("");
    expect(text()).toContain("Notion doesn't accept this key.");
    expect(ipc.lookAtNotion).not.toHaveBeenCalled();

    fireEvent.change(field, { target: { value: "made-up-2" } });
    await press("Connect");
    expect(ipc.connectNotion).toHaveBeenLastCalledWith("made-up-2");
    expect(ipc.lookAtNotion).toHaveBeenCalledTimes(1);
  });

  it("brings everything that is still ticked", async () => {
    await show({ listed: true }, [
      root("a", "Trip", { pages: 12, fresh: 12 }),
      root("b", "Recipes"),
      root("c", ""),
    ]);
    expect(screen.getAllByRole("checkbox")).toHaveLength(3);
    fireEvent.click(screen.getByRole("checkbox", { name: /^Recipes/ }));
    await press("Bring 13 pages into PM");
    expect(ipc.bringFromNotion).toHaveBeenCalledWith(["a", "c"], false);
  });

  it("sets up the document engine first where there is none", async () => {
    let ready = () => {};
    ipc.sidecarStatus.mockResolvedValueOnce({ state: "not_installed" });
    ipc.ensureSidecar.mockReturnValueOnce(new Promise<void>((done) => (ready = done)));
    await show({ listed: true }, [root("a", "Trip")]);
    await press(/^Bring/);
    expect(text()).toContain("Setting up the document engine");
    expect(ipc.bringFromNotion).not.toHaveBeenCalled();
    await act(async () => ready());
    expect(text()).not.toContain("Setting up the document engine");
    expect(ipc.bringFromNotion).toHaveBeenCalledWith(["a"], false);
  });

  it("asks about deleted pages only when there are some", async () => {
    await show({ listed: true }, [root("a", "Trip", { fresh: 0, deleted: 1 })]);
    fireEvent.click(screen.getByRole("checkbox", { name: /^Also bring back 1 page/ }));
    await press("Bring 1 page into PM");
    expect(ipc.bringFromNotion).toHaveBeenCalledWith(["a"], true);
  });

  it("finds a page in a long list, and ticks only what is shown", async () => {
    const many = Array.from({ length: 12 }, (_, n) => root(`r${n}`, `Page ${n}`));
    await show({ listed: true }, many);
    fireEvent.change(screen.getByLabelText("Find a page"), { target: { value: "page 1" } });
    expect(screen.getAllByRole("checkbox")).toHaveLength(3);
    await press("Untick all");
    fireEvent.change(screen.getByLabelText("Find a page"), { target: { value: "" } });
    await press("Bring 9 pages into PM");
    expect(ipc.bringFromNotion.mock.calls[0][0]).not.toContain("r11");
  });

  it("shows how far it is, hears of news, and stops", async () => {
    await show({ doing: "bringing", progress: { ...NOTHING, done: 3, known: 10, now: "Map" } });
    expect(text()).toContain("Bringing your pages over: 3 of 10");
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("30");
    await press("Stop");
    expect(ipc.stopNotion).toHaveBeenCalled();
    ipc.notionStatus.mockResolvedValue(status({ listed: true }));
    await act(async () => told.changed());
    expect(screen.queryByRole("progressbar")).toBeNull();
  });

  it("names what didn't come", async () => {
    await show({
      last: {
        ended: "failed",
        at: "2026-05-01T10:00:00Z",
        why: "PM can't reach Notion.",
        progress: {
          ...NOTHING,
          added: 4,
          failed: [{ title: "Diary", doc: null, why: "Notion can't find that." }],
          failed_in_all: 3,
          missed: { file: 1 },
          missed_in: [{ title: "Trip", doc: null, why: null }],
          kept: [{ title: "Map", doc: null, why: null }],
        },
      },
    });
    for (const said of [
      "It ended early: ",
      "4 new documents",
      "PM can't reach Notion.",
      "Nothing comes twice.",
      "3 pages couldn’t be brought",
      "Diary",
      "And 2 more.",
      "1 file PM couldn’t fetch",
      "1 page changed in Notion, but you changed it in PM too",
    ])
      expect(text()).toContain(said);
  });

  it("says that the documents stay before it disconnects", async () => {
    await show({ held: 7 });
    await press("Disconnect Notion");
    expect(screen.getByRole("dialog").textContent).toContain(
      "The 7 pages you brought over are your own documents and stay.",
    );
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Disconnect" }));
    await act(async () => {});
    expect(ipc.disconnectNotion).toHaveBeenCalled();
  });
});
