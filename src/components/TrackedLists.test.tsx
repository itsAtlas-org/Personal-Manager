// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Document, Milestone, TrackedList, TrackedPart } from "../lib/types";

const ipc = vi.hoisted(() => ({
  trackedLook: vi.fn(),
  trackedSave: vi.fn(),
  trackedIn: vi.fn(),
  trackedOffers: vi.fn(),
  trackedRead: vi.fn(),
  trackedStop: vi.fn(),
  trackedSettle: vi.fn(),
  listProjects: vi.fn(),
}));
vi.mock("../lib/ipc", async (original) => ({
  ...(await original<typeof import("../lib/ipc")>()),
  ...ipc,
  onTrackedChanged: async () => () => {},
  onTasksChanged: async () => () => {},
}));
const openReaderById = vi.hoisted(() => vi.fn());
vi.mock("../lib/reader", () => ({
  useReader: () => ({ openReaderById, openReader: vi.fn(), current: null }),
}));

import { rowsByMilestone, trackItem } from "../lib/tracking";
import type { ReviewQueue as Queue } from "../lib/useReviewQueue";
import { ThemeProvider } from "../theme";
import { MilestoneList } from "./MilestoneList";
import { ReviewQueue } from "./ReviewQueue";
import { TrackDialog } from "./TrackDialog";
import { TrackedLists } from "./TrackedLists";

const column = (name: string, over: Partial<TrackedPart["columns"][number]> = {}) => ({
  name,
  examples: [],
  filled: 3,
  dates: 0,
  values: [],
  ...over,
});
const JOBS: TrackedPart = {
  part: "Jobs",
  rows: 3,
  cut: false,
  columns: [
    column("Company", { examples: ["Acme", "Globex"] }),
    column("Stage", {
      values: [
        { value: "Applied", rows: 1, progress: "in_progress" },
        { value: "Ghosted", rows: 1, progress: "in_progress" },
        { value: "", rows: 1, progress: "not_started" },
      ],
    }),
    column("Apply by", { dates: 2 }),
  ],
  guess: { title: "Company", status: "Stage", date: "Apply by", project: null, statuses: {} },
  tracked: null,
};
const NOTES: TrackedPart = {
  part: "Notes",
  rows: 1,
  cut: false,
  columns: [column("Text")],
  guess: { title: "Text", status: null, date: null, project: null, statuses: {} },
  tracked: null,
};
const LIST: TrackedList = {
  id: 5,
  name: "Applications",
  part: "Jobs",
  project: "Career",
  document: 9,
  read_at: "2027-01-01T10:00:00Z",
  error: null,
  rows: [
    { milestone: 1, gone: false, status: null, due: null },
    { milestone: 2, gone: true, status: null, due: null },
  ],
};
const ASK = { document: 9, name: "Applications", project: "Career" };

beforeEach(() => {
  for (const call of Object.values(ipc)) call.mockReset().mockResolvedValue(undefined);
  ipc.trackedLook.mockResolvedValue([NOTES, JOBS]);
  ipc.trackedSave.mockResolvedValue({ made: 2, changed: 0, gone: 0 });
  ipc.listProjects.mockResolvedValue(["Career", "Boat", "Unsorted"]);
});
afterEach(cleanup);

const select = (name: string) => screen.getByLabelText(name) as HTMLSelectElement;

describe("TrackDialog", () => {
  it("opens on the tab that looks like a list, and tracks nothing before the press", async () => {
    render(<TrackDialog ask={ASK} onClose={() => {}} />);
    await waitFor(() => expect(select("Tab").value).toBe("Jobs"));
    expect(select("Name of each milestone").value).toBe("Company");
    expect(select("Status").value).toBe("Stage");
    expect(select("Deadline").value).toBe("Apply by");
    expect(ipc.trackedSave).not.toHaveBeenCalled();

    // PM doesn't know this one, so the person says what it means.
    fireEvent.change(select("What Ghosted means"), { target: { value: "done" } });
    screen.getByText("2 of 3 rows aren't done. The done ones are left out.");
    fireEvent.click(screen.getByRole("button", { name: "Track" }));
    await screen.findByText("2 rows are milestones in Career now.");
    expect(ipc.trackedSave).toHaveBeenCalledWith(9, "Jobs", "Career", {
      title: "Company",
      status: "Stage",
      date: "Apply by",
      project: null,
      statuses: { Applied: "in_progress", Ghosted: "done", "": "not_started" },
    });
  });

  it("offers a column for dates only if dates are in it", async () => {
    render(<TrackDialog ask={ASK} onClose={() => {}} />);
    await waitFor(() => expect(select("Tab").value).toBe("Jobs"));
    const names = [...select("Deadline").options].map((o) => o.text);
    expect(names).toEqual(["None", "Apply by"]);
    expect([...select("Status").options].map((o) => o.text)).toEqual(["None", "Stage"]);
  });

  it("needs a real project", async () => {
    render(<TrackDialog ask={{ ...ASK, project: null }} onClose={() => {}} />);
    await waitFor(() => expect(select("Tab").value).toBe("Jobs"));
    const track = screen.getByRole("button", { name: "Track" }) as HTMLButtonElement;
    expect(track.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Project"), { target: { value: "Unsorted" } });
    expect(track.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Project"), { target: { value: "Boat" } });
    expect(track.disabled).toBe(false);
  });

  it("shows the choices of a list PM tracks, to change them", async () => {
    const mapping = { ...JOBS.guess!, date: null, statuses: { Ghosted: "done" as const } };
    ipc.trackedLook.mockResolvedValue([
      NOTES,
      { ...JOBS, tracked: { id: 5, project: "Boat", mapping } },
    ]);
    render(<TrackDialog ask={{ ...ASK, part: "Jobs" }} onClose={() => {}} />);
    await screen.findByText("Change how it is tracked");
    expect((screen.getByLabelText("Project") as HTMLInputElement).value).toBe("Boat");
    expect(select("Deadline").value).toBe("");
    expect(select("What Ghosted means").value).toBe("done");
  });

  it("says why it can't, and stays open", async () => {
    ipc.trackedSave.mockRejectedValue("301 rows of this list aren't done.");
    render(<TrackDialog ask={ASK} onClose={() => {}} />);
    await waitFor(() => expect(select("Tab").value).toBe("Jobs"));
    fireEvent.click(screen.getByRole("button", { name: "Track" }));
    await screen.findByText("301 rows of this list aren't done.");
    screen.getByRole("button", { name: "Track" });
  });
});

describe("TrackedLists", () => {
  const show = (list: Partial<TrackedList> = {}, onChanged = vi.fn()) => {
    render(<TrackedLists project="Career" lists={[{ ...LIST, ...list }]} onChanged={onChanged} />);
    return onChanged;
  };

  it("asks about the rows that went, and removes nothing at the first press", async () => {
    const changed = show();
    screen.getByText("1 row isn't in the list any more.");
    fireEvent.click(screen.getByRole("button", { name: "Remove…" }));
    expect(ipc.trackedSettle).not.toHaveBeenCalled();
    const dialog = screen.getByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(ipc.trackedSettle).toHaveBeenCalledWith(5, false));
    await waitFor(() => expect(changed).toHaveBeenCalled());
  });

  it("keeps the milestones when it stops, unless told otherwise", async () => {
    show();
    fireEvent.click(screen.getByRole("button", { name: "Stop…" }));
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Stop" }));
    await waitFor(() => expect(ipc.trackedStop).toHaveBeenCalledWith(5, true));
  });

  it("reads it again at a press, and says what went wrong the last time", async () => {
    show({ error: "No network." });
    screen.getByText("No network.");
    fireEvent.click(screen.getByRole("button", { name: "Read now" }));
    await waitFor(() => expect(ipc.trackedRead).toHaveBeenCalledWith(5));
  });

  it("offers nothing to read once the spreadsheet has left PM", () => {
    show({ document: null });
    expect(screen.queryByRole("button", { name: "Read now" })).toBeNull();
    screen.getByRole("button", { name: "Stop…" });
  });
});

describe("the milestones of a list", () => {
  const milestone = (id: number, label: string) =>
    ({
      id,
      project_name: "Career",
      label,
      due_date: "2027-02-01",
      state: "unmet",
      status: "in_progress",
      sort_order: id,
    }) as Milestone;

  it("say where the list says something else, and when a row went", () => {
    const rows = rowsByMilestone([
      {
        ...LIST,
        rows: [
          { milestone: 1, gone: false, status: "almost_done", due: "2027-02-20" },
          { milestone: 2, gone: true, status: null, due: null },
          { milestone: 3, gone: false, status: null, due: null },
        ],
      },
    ]);
    render(
      <MilestoneList
        project="Career"
        milestones={[milestone(1, "Acme"), milestone(2, "Globex"), milestone(3, "Hooli")]}
        tracked={rows}
        onChanged={() => {}}
      />,
    );
    expect(screen.getAllByText(/^In the list: Almost done, 20-02/)).toHaveLength(1);
    expect(screen.getAllByText("Not in the list any more")).toHaveLength(1);
  });
});

describe("trackItem", () => {
  const doc = (over: Partial<Document>) =>
    ({
      id: 9,
      title: "Applications",
      project: "Unsorted",
      source_type: "index_only",
      source_state: "ok",
      external_ref: "https://docs.google.com/spreadsheets/d/x/edit",
      ...over,
    }) as Document;

  it("is there for a spreadsheet PM reads where it lives, and for nothing else", () => {
    const ask = vi.fn();
    const item = trackItem(doc({}), ask);
    if (!item || !("onSelect" in item)) throw new Error("no item");
    item.onSelect?.();
    expect(ask).toHaveBeenCalledWith({ document: 9, name: "Applications", project: null });
    const onDisk = { external_ref: "/home/sam/Jobs.xlsx", title: "Jobs.xlsx" };
    expect(trackItem(doc(onDisk), ask)).not.toBeNull();
    expect(trackItem(doc({ source_type: "spreadsheet" }), ask)).toBeNull();
    expect(trackItem(doc({ source_state: "source_missing" }), ask)).toBeNull();
    const text = { external_ref: "https://docs.google.com/document/d/x/edit" };
    expect(trackItem(doc(text), ask)).toBeNull();
  });
});

describe("the offer in Review", () => {
  const waits = (id: number, title: string) =>
    ({
      id,
      title,
      project: "Unsorted",
      linked_projects: [],
      tags: [],
      importance: null,
      source_type: "index_only",
      source_state: "ok",
      external_ref: "/home/sam/" + title,
      source_id: `local:k:${id}`,
      ingested_at: "2027-01-01T10:00:00Z",
    }) as unknown as Document;

  it("stands on a sheet that looks like a list, with the project the line has", async () => {
    ipc.trackedOffers.mockResolvedValue([9]);
    const docs = [waits(9, "Jobs.xlsx"), waits(10, "Spent.csv"), waits(11, "Letter.docx")];
    const queue = {
      waiting: docs,
      main: docs,
      low: [],
      approvable: docs,
      filing: new Set(),
      busy: false,
      aiEnabled: false,
      aiError: null,
      valueOf: () => ({ project: "Career", tags: [], importance: null }),
      siblingsOf: () => [],
      proposalOf: () => undefined,
      awaiting: () => false,
    } as unknown as Queue;
    const onTrack = vi.fn();
    render(
      <ThemeProvider>
        <ReviewQueue
          queue={queue}
          watched={null}
          onTrack={onTrack}
          projectList="projects"
          onOpenSettings={() => {}}
        />
      </ThemeProvider>,
    );
    fireEvent.click(await screen.findByText(/^Its rows have a status or a deadline/));
    // Only the spreadsheets are asked about.
    expect(ipc.trackedOffers).toHaveBeenCalledWith([9, 10]);
    expect(onTrack).toHaveBeenCalledWith({ document: 9, name: "Jobs.xlsx", project: "Career" });
  });
});
