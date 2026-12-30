// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Watch, WatchedEntry, Watching } from "../../lib/types";

const changed = new Set<() => void>();
const ipc = vi.hoisted(() => ({
  watchList: vi.fn(),
  watchDocument: vi.fn(),
  watchFolder: vi.fn(),
  stopWatching: vi.fn(),
  readWatched: vi.fn(),
  watchedEntries: vi.fn(),
  setWatchSorting: vi.fn(),
}));
vi.mock("../../lib/ipc", () => ({
  ...ipc,
  onAssistantChanged: async () => () => {},
  onWatchChanged: async (f: () => void) => {
    changed.add(f);
    return () => changed.delete(f);
  },
}));

import { WatchDialog } from "../WatchDialog";
import { AssistantWatching } from "./AssistantWatching";

const LIST: Watch = {
  id: 3,
  kind: "document",
  name: "Things worth a look",
  document: 12,
  folder: null,
  documents: 1,
  unread: 0,
  entries: 2,
  fresh: 1,
  read_at: "2026-12-30T07:00:00Z",
  error: null,
  sorting: "off",
};
const ENTRY: WatchedEntry = {
  id: 1,
  title: "A **quieter** fan",
  day: "2026-12-29",
  link: "https://example.org/fan?x=1",
  kind: "idea",
  says: "A slower fan moves the same air.",
  why: "the shed is loud",
  check: "read once",
  source: "a talk",
  found_at: null,
  document: "Things worth a look",
};
const now = (over: Partial<Watching> = {}): Watching => ({ on: true, watches: [LIST], ...over });

beforeEach(() => {
  ipc.watchList.mockResolvedValue(now());
  ipc.watchedEntries.mockResolvedValue([
    { ...ENTRY, id: 2, title: "Paint", link: null, found_at: new Date().toISOString() },
    ENTRY,
  ]);
});
afterEach(() => {
  cleanup();
  changed.clear();
  vi.resetAllMocks();
});

describe("Watching", () => {
  it("lists what is watched and shows its entries as plain text, with the site a link goes to", async () => {
    render(<AssistantWatching />);
    await screen.findByText("Things worth a look");
    screen.getByText(/2 entries · 1 new this week/);
    fireEvent.click(screen.getByRole("button", { name: "Show entries" }));
    const old = (await screen.findByText("A **quieter** fan")).closest("li")!;
    within(old).getByText("Check: read once");
    within(old).getByText("Source: a talk");
    expect(within(old).queryByText("New")).toBeNull();
    const link = within(old).getByRole("link", { name: "Open example.org" });
    expect(link.getAttribute("href")).toBe("https://example.org/fan?x=1");
    within(screen.getByText("Paint").closest("li")!).getByText("New");
  });

  it("says that stopping deletes the entries before it does", async () => {
    ipc.stopWatching.mockResolvedValue(now({ watches: [] }));
    render(<AssistantWatching />);
    fireEvent.click(await screen.findByRole("button", { name: "Stop…" }));
    screen.getByText(/PM deletes the entries it kept/);
    expect(ipc.stopWatching).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Stop and delete entries" }));
    expect(ipc.stopWatching).toHaveBeenCalledWith(3);
    ipc.watchList.mockResolvedValue(now({ watches: [] }));
    changed.forEach((f) => f());
    await screen.findByText(/Nothing yet/);
  });

  it("stays while the assistant is off as long as something is kept", async () => {
    ipc.watchList.mockResolvedValue(now({ on: false }));
    const { unmount } = render(<AssistantWatching />);
    await screen.findByText("PM reads these again once the assistant is on.");
    unmount();
    ipc.watchList.mockResolvedValue({ on: false, watches: [] });
    const { container } = render(<AssistantWatching />);
    await waitFor(() => expect(ipc.watchList).toHaveBeenCalledTimes(2));
    expect(container.textContent).toBe("");
  });

  it("changes what happens to new entries, and says why it couldn't", async () => {
    ipc.setWatchSorting.mockResolvedValueOnce(undefined).mockRejectedValueOnce("PM is locked.");
    render(<AssistantWatching />);
    const choice = await screen.findByLabelText<HTMLSelectElement>("New entries");
    expect(choice.value).toBe("off");
    fireEvent.change(choice, { target: { value: "itself" } });
    expect(ipc.setWatchSorting).toHaveBeenCalledWith(3, "itself");
    fireEvent.change(choice, { target: { value: "ask" } });
    await screen.findByText("PM is locked.");
  });

  it("shows why the last read failed", async () => {
    ipc.watchList.mockResolvedValue(now({ watches: [{ ...LIST, error: "No network." }] }));
    ipc.readWatched.mockRejectedValue("PM is locked.");
    render(<AssistantWatching />);
    await screen.findByText(/couldn't read it the last time. No network./);
    fireEvent.click(screen.getByRole("button", { name: "Read now" }));
    await screen.findByText("PM is locked.");
  });
});

describe("WatchDialog", () => {
  it("says what is kept before the yes, and that the assistant is off", async () => {
    ipc.watchFolder.mockResolvedValue(now());
    const onClose = vi.fn();
    render(
      <WatchDialog
        ask={{ begin: "folder", folder: "f1", name: "Ideas" }}
        on={false}
        onClose={onClose}
      />,
    );
    screen.getByText(/keeps the entries on this computer, encrypted/);
    screen.getByText(/The assistant is off on this computer/);
    fireEvent.click(screen.getByRole("button", { name: "Watch" }));
    expect(ipc.watchFolder).toHaveBeenCalledWith("f1", "ask");
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it("sends the choice about new entries along, and names the model only when one is asked", async () => {
    ipc.watchDocument.mockResolvedValue(now());
    render(
      <WatchDialog ask={{ begin: "document", document: 4, name: "Ideas" }} on onClose={() => {}} />,
    );
    screen.getByText(/Your background AI model reads each new entry/);
    fireEvent.click(screen.getByLabelText(/Don't file them/));
    expect(screen.queryByText(/Your background AI model reads each new entry/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Watch" }));
    await waitFor(() => expect(ipc.watchDocument).toHaveBeenCalledWith(4, "off"));
  });

  it("stays open with the reason when PM can't", async () => {
    ipc.watchDocument.mockRejectedValue("PM can't watch this kind of document.");
    const onClose = vi.fn();
    render(
      <WatchDialog ask={{ begin: "document", document: 5, name: "List" }} on onClose={onClose} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Watch" }));
    await screen.findByText("PM can't watch this kind of document.");
    expect(onClose).not.toHaveBeenCalled();
  });
});
