// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { EntriesInProject, EntriesWaiting, EntryFiling } from "../lib/types";

const changed = new Set<() => void>();
const ipc = vi.hoisted(() => ({
  fileEntries: vi.fn(),
  workNameIs: vi.fn(),
  entriesWaiting: vi.fn(),
  entriesInProject: vi.fn(),
}));
vi.mock("../lib/ipc", () => ({
  ...ipc,
  onWatchChanged: async (f: () => void) => {
    changed.add(f);
    return () => changed.delete(f);
  },
}));
const openReaderById = vi.hoisted(() => vi.fn());
vi.mock("../lib/reader", () => ({ useReader: () => ({ openReaderById }) }));

import { useEntriesInProject, useEntriesWaiting } from "../lib/entryFiling";
import { EntriesToFile } from "./EntriesToFile";
import { ProjectEntriesPanel } from "./ProjectEntries";

function entry(id: number, over: Partial<EntryFiling> = {}): EntryFiling {
  return {
    id,
    title: `Entry ${id}`,
    day: null,
    link: null,
    kind: "",
    says: "",
    why: "",
    check: "",
    source: "",
    found_at: "2026-12-30T07:00:00Z",
    place: "Things worth a look",
    document: 12,
    project: null,
    reason: "",
    by_person: false,
    at: "2026-12-30T07:01:00Z",
    ...over,
  };
}

const WAITING: EntriesWaiting = {
  entries: [
    entry(1, {
      title: "A **folding** sail",
      link: "https://example.org/sail",
      project: "Boat",
      reason: "It is about sails.",
    }),
    entry(2),
  ],
  names: [{ name: "Poster", lines: ["check the proof.", "pick colours."] }],
  projects: ["Boat", "Garden"],
};
const HERE: EntriesInProject = {
  entries: [entry(1, { project: "Boat" }), ...[2, 3, 4, 5].map((id) => entry(id))],
  work: [
    {
      app: "Claude",
      document: 7,
      updated: null,
      lines: [
        { name: "Boat", part: "working", text: "sews the sail.", since: null },
        { name: "Boat", part: "waiting", text: "choose the colour.", since: "2026-12-28" },
      ],
    },
  ],
  projects: ["Boat", "Garden"],
};

afterEach(() => {
  cleanup();
  changed.clear();
  vi.resetAllMocks();
});

const rowOf = (title: string) => screen.getByText(title).closest("li")!;
const button = (row: HTMLElement, name: string) =>
  within(row).getByRole<HTMLButtonElement>("button", { name });

describe("EntriesToFile", () => {
  it("files an entry where PM suggests, as plain text with the site its link goes to", () => {
    ipc.fileEntries.mockResolvedValue(undefined);
    render(<EntriesToFile waiting={WAITING} />);
    const row = rowOf("A **folding** sail");
    within(row).getByText("PM suggests Boat: It is about sails.");
    within(row).getByRole("link", { name: "Open example.org" });
    fireEvent.click(button(row, "File"));
    expect(ipc.fileEntries).toHaveBeenCalledWith([{ entry: 1, project: "Boat" }]);
  });

  it("waits for a project where PM has none, and leaves an entry out", async () => {
    ipc.fileEntries.mockResolvedValue(undefined);
    render(<EntriesToFile waiting={WAITING} />);
    const row = rowOf("Entry 2");
    expect(button(row, "File").disabled).toBe(true);
    fireEvent.click(button(row, "Leave out"));
    expect(ipc.fileEntries).toHaveBeenCalledWith([{ entry: 2, project: null }]);
    await waitFor(() => expect(button(row, "Leave out").disabled).toBe(false));
    fireEvent.change(within(row).getByLabelText("Project for Entry 2"), {
      target: { value: "Garden" },
    });
    // Both have a project now, and the user's choice goes along.
    fireEvent.click(screen.getByRole("button", { name: "File all" }));
    expect(ipc.fileEntries).toHaveBeenLastCalledWith([
      { entry: 1, project: "Boat" },
      { entry: 2, project: "Garden" },
    ]);
  });

  it("doesn't offer a suggested project that is gone, and shows why filing failed", async () => {
    ipc.fileEntries.mockRejectedValue("There is no project with that name.");
    render(<EntriesToFile waiting={{ ...WAITING, projects: ["Garden"] }} />);
    const row = rowOf("A **folding** sail");
    expect(button(row, "File").disabled).toBe(true);
    fireEvent.click(button(row, "Leave out"));
    await screen.findByText("There is no project with that name.");
  });

  it("asks once which project a name in the work log is", async () => {
    ipc.workNameIs.mockResolvedValue(undefined);
    render(<EntriesToFile waiting={WAITING} />);
    const row = screen.getByText("Which project is “Poster”?").closest("li")!;
    within(row).getByText("check the proof.");
    expect(button(row, "Save").disabled).toBe(true);
    fireEvent.change(within(row).getByLabelText("Project for Poster"), {
      target: { value: "Garden" },
    });
    fireEvent.click(button(row, "Save"));
    expect(ipc.workNameIs).toHaveBeenCalledWith("Poster", "Garden");
    await waitFor(() => expect(button(row, "Save").disabled).toBe(false));
    fireEvent.click(button(row, "None of them"));
    expect(ipc.workNameIs).toHaveBeenLastCalledWith("Poster", null);
  });
});

describe("ProjectEntriesPanel", () => {
  it("moves an entry, takes it out, and opens its document", async () => {
    ipc.fileEntries.mockResolvedValue(undefined);
    render(<ProjectEntriesPanel project="Boat" now={HERE} />);
    const select = screen.getByLabelText<HTMLSelectElement>("Project of Entry 1");
    expect(select.value).toBe("Boat");
    fireEvent.change(select, { target: { value: "Garden" } });
    expect(ipc.fileEntries).toHaveBeenCalledWith([{ entry: 1, project: "Garden" }]);
    await waitFor(() => expect(select.disabled).toBe(false));
    fireEvent.change(select, { target: { value: "" } });
    expect(ipc.fileEntries).toHaveBeenLastCalledWith([{ entry: 1, project: null }]);
    await waitFor(() => expect(select.disabled).toBe(false));
    fireEvent.click(button(rowOf("Entry 1"), "Things worth a look"));
    expect(openReaderById).toHaveBeenCalledWith(12);
    expect(screen.queryByText("Entry 5")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show all 5" }));
    screen.getByText("Entry 5");
  });

  it("shows the work log's lines with what waits on the user first", () => {
    render(<ProjectEntriesPanel project="Boat" now={{ ...HERE, entries: [] }} />);
    screen.getByRole("heading", { name: "Work in Claude" });
    const parts = screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent);
    expect(parts).toEqual(["Waiting on you", "Working now"]);
    expect(screen.queryByText("From documents you watch")).toBeNull();
  });

  it("gives each app's log a part of its own", () => {
    const log = HERE.work[0];
    const work = [log, { ...log, app: "Gemini", document: 8, lines: log.lines.slice(0, 1) }];
    render(<ProjectEntriesPanel project="Boat" now={{ ...HERE, entries: [], work }} />);
    screen.getByRole("heading", { name: "Work in Claude" });
    screen.getByRole("heading", { name: "Work in Gemini" });
    expect(screen.getAllByText("sews the sail.")).toHaveLength(2);
  });
});

describe("what is read", () => {
  function Probe({ project }: { project: string }) {
    const waiting = useEntriesWaiting();
    const here = useEntriesInProject(project);
    return (
      <p>
        {waiting ? waiting.entries.length : "none"} {here ? here.entries.length : "none"}
      </p>
    );
  }

  it("is nothing while nothing waits, and is read again at a change", async () => {
    ipc.entriesWaiting.mockResolvedValue({ entries: [], names: [], projects: ["Boat"] });
    ipc.entriesInProject.mockResolvedValue({ entries: [], work: [], projects: ["Boat"] });
    render(<Probe project="Boat" />);
    await waitFor(() => expect(changed.size).toBe(2));
    screen.getByText("none none");
    ipc.entriesWaiting.mockResolvedValue(WAITING);
    ipc.entriesInProject.mockResolvedValue(HERE);
    act(() => changed.forEach((f) => f()));
    await screen.findByText("2 5");
  });

  it("never shows one project's entries on another's page", async () => {
    ipc.entriesWaiting.mockRejectedValue("locked");
    ipc.entriesInProject.mockResolvedValueOnce(HERE).mockReturnValueOnce(new Promise(() => {}));
    const { rerender } = render(<Probe project="Boat" />);
    await screen.findByText("none 5");
    rerender(<Probe project="Garden" />);
    screen.getByText("none none");
  });
});
