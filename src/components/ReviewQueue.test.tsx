// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What Documents' "To review" view promises: about a document that arrives while it is busy, about its
// fields, and about filing and its Undo, there and on the rows of the tab's other views.
//
// Three separate defects lived in the tab it was before, and each of them is invisible in the markup:
//
//   1. `load()` merged live arrivals into the QUEUE but seeded the edits, the restored proposals and
//      the "still needs a suggestion" set from the PRE-MERGE query result. A document landing in the
//      few ms of the await was therefore rendered with no seeded edit, had the proposal that same
//      function had just cached painted away, and was left out of the backstop that would have asked
//      for one.
//
//   2. The live-arrival path had the same hole with no race at all: with suggestions off (the
//      default) an arriving row was never seeded by anything. An unseeded row is one keystroke from
//      a blank window — `updateEdit` spreads `undefined`, so the edit loses its tags and TagEditor
//      throws on `tags.map` inside a frameless window with no title bar left to close it.
//
//   3. Approve-all read the view's OWN `proposing` flag, which a background run never sets, and tore
//      the whole queue down wholesale. Scoping it without changing the teardown would have taken
//      held-back rows off the screen while leaving them unreviewed in the store.
//
// Each id space below is per-test on purpose: the view's hand-edit cache is module-level and outlives
// a `cleanup()`, so shared ids would let one case seed another.

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const aiProviderStatus = vi.hoisted(() => vi.fn());
const cachedProposals = vi.hoisted(() => vi.fn());
const commitReview = vi.hoisted(() => vi.fn());
const entriesWaiting = vi.hoisted(() => vi.fn());
const listProjects = vi.hoisted(() => vi.fn());
const proposeMetadata = vi.hoisted(() => vi.fn());
const listDocuments = vi.hoisted(() => vi.fn());
const undoReview = vi.hoisted(() => vi.fn());

vi.mock("../lib/ipc", () => {
  const known: Record<string, unknown> = {
    aiProviderStatus,
    cachedProposals,
    commitReview,
    undoReview,
    entriesWaiting,
    listDocuments,
    listDocumentDrafts: async () => ({ store: "here", drafts: [] }),
    listProjects,
    proposeMetadata,
    sidecarStatus: vi.fn(async () => ({ state: "ready" })),
    duplicateSnapshot: vi.fn(async () => null),
    getPref: vi.fn(async () => null),
    vaultStatus: vi.fn(async () => null),
  };
  return new Proxy(known, {
    has: () => true,
    get(target, prop: string) {
      if (prop === "then") return undefined;
      if (!(prop in target)) {
        target[prop] = /^on[A-Z]/.test(prop) ? vi.fn(async () => () => {}) : vi.fn(async () => []);
      }
      return target[prop];
    },
  });
});
vi.mock("@tauri-apps/plugin-dialog", () => ({ open: vi.fn() }));
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({ onDragDropEvent: async () => () => {} }),
}));

// The reader is mounted once at app scope; the row's title button only needs somewhere to send a
// click, and the real provider drags in the whole DocumentReader.
const openReader = vi.hoisted(() => vi.fn());
vi.mock("../lib/reader", () => ({
  useReader: () => ({ openReader, current: null }),
}));

// The same stub the other component tests use: <Button>/<Input> reach for `useTheme`, and the real
// ThemeProvider pulls in IPC.
// The kit's own components read the theme from the kit's context, so `useTheme` is stubbed there (core's
// `../theme` re-exports it); `useDepth` is core's index's own name for the depth.
vi.mock("../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({ system: "daybook", mode: "dark", accent: "ink", depth: "standard" }),
}));
vi.mock("../theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useDepth: () => ({ depth: "standard", atLeast: () => true, showMeta: true, showPower: false }),
}));

import { DocumentsView } from "./DocumentsView";
import { ContextMenuHost } from "./ui/ContextMenuHost";
import { closeContextMenu } from "../lib/contextMenu";
import { pushLanding, resetDocumentFeed } from "../lib/documentFeed";
import { announceWritten } from "../lib/documentWrites";
import {
  proposalCache,
  publishProposal,
  resetArrivalProposals,
  withProposalRun,
} from "../lib/reviewProposals";
import { REVIEW_AI_KEY } from "../lib/reviewPrefs";
import { CapabilityProvider } from "../lib/capabilities";
import { writeNavPlacement } from "../lib/nav";
import type { Document, FiledDocument, MetadataProposal, ReviewDecision } from "../lib/types";

function doc(id: number, over: Partial<Document> = {}): Document {
  return {
    id,
    title: `Document ${id}`,
    source_path: null,
    ext: "md",
    byte_size: 100,
    chunk_count: 1,
    created_at: null,
    ingested_at: "2026-07-30T09:00:00Z",
    project: "Unsorted",
    linked_projects: [],
    tags: [],
    importance: null,
    reviewed: false,
    last_activity: null,
    source_type: "vault",
    source_state: "ok",
    external_ref: null,
    source_id: null,
    source_parent_folder_id: null,
    source_parent_folder_name: null,
    source_folder_path: null,
    source_author: null,
    source_last_modified_by: null,
    source_created_at: null,
    source_size_bytes: null,
    source_modified_at: null,
    pm_refreshed_at: null,
    ...over,
  };
}

function proposal(over: Partial<MetadataProposal> = {}): MetadataProposal {
  return {
    project: "Spring fair 2026",
    tags: ["logistics"],
    importance: "high",
    reasoning: "Mentions the choir's flight booking.",
    ...over,
  };
}

/** A promise whose settling this test controls — the load window, held open. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

/** The arrival feed coalesces on a 250 ms trailing timer; this is how a landing reaches the view. */
async function deliverLandings() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 320));
  });
}

const onReviewed = vi.fn();

/** Documents at its "To review" view, or at the one it was left at. */
function mount(view = "review", showReview = view === "review" ? 1 : 0) {
  localStorage.setItem("pm.documents.view", view);
  return render(
    <CapabilityProvider>
      <DocumentsView reviewCount={1} showReview={showReview} onReviewed={onReviewed} />
      <ContextMenuHost />
    </CapabilityProvider>,
  );
}

const settle = () => act(async () => {});

/** What the backend says it did with these decisions. */
const filedAs = (decisions: ReviewDecision[]): FiledDocument[] =>
  decisions.map((d) => ({
    document_id: d.document_id,
    before: { project: "Unsorted", linked_projects: [], tags: [], importance: null },
    after: { project: d.project, linked_projects: [], tags: d.tags, importance: d.importance },
  }));

/** The decisions of the nth `commitReview` call. */
function committed(call = 0): ReviewDecision[] {
  return commitReview.mock.calls[call][0] as ReviewDecision[];
}

beforeEach(() => {
  vi.clearAllMocks();
  resetArrivalProposals();
  resetDocumentFeed();
  proposalCache.clear();
  localStorage.clear();
  listDocuments.mockResolvedValue([]);
  listProjects.mockResolvedValue([]);
  cachedProposals.mockResolvedValue([]);
  entriesWaiting.mockResolvedValue({ entries: [], names: [], projects: [] });
  commitReview.mockImplementation(async (decisions: ReviewDecision[]) => filedAs(decisions));
  undoReview.mockImplementation(async (filed: FiledDocument[]) => filed.map((f) => f.document_id));
  proposeMetadata.mockResolvedValue(undefined);
  aiProviderStatus.mockResolvedValue({
    has_cloud_key: true,
    background_has_cloud_key: true,
    local_configured: false,
  });
});

afterEach(() => {
  act(() => closeContextMenu());
  cleanup();
  resetArrivalProposals();
  resetDocumentFeed();
  proposalCache.clear();
  localStorage.clear();
});

describe("a document that lands during the load window", () => {
  it("is seeded from the proposal this load just cached, not from its own blank values", async () => {
    // The exact shape of the defect: the queue is merged (so the row renders) while the seed loop
    // read the query result (so the row rendered blank, on "Awaiting a suggestion…", with the model's
    // answer sitting one map away in the cache).
    const query = deferred<Document[]>();
    listDocuments.mockReturnValue(query.promise);
    proposalCache.set(12, proposal({ project: "Choir travel" }));

    mount();
    await settle();
    pushLanding(doc(12, { title: "Landed mid-load", project: "Unsorted" }));
    await act(async () => {
      query.resolve([doc(11, { title: "Already queued" })]);
    });

    expect(screen.getByText("Landed mid-load")).toBeTruthy();
    expect(screen.getByDisplayValue("Choir travel")).toBeTruthy();
    // Its reasoning replaces the placeholder, so the row reads as answered rather than pending.
    expect(screen.queryByText("Awaiting a suggestion…")).toBeNull();
  });

  it("keeps its cached proposal instead of pruning it as no longer in the queue", async () => {
    // The #603 half, already correct — pinned so a refactor that re-unifies the two lists cannot
    // quietly unify them onto the query result.
    const query = deferred<Document[]>();
    listDocuments.mockReturnValue(query.promise);
    const kept = proposal({ project: "Choir travel" });
    proposalCache.set(22, kept);

    mount();
    await settle();
    pushLanding(doc(22));
    await act(async () => {
      query.resolve([doc(21)]);
    });

    expect(proposalCache.get(22)).toBe(kept);
  });

  it("joins the set the model is asked about when it has no proposal yet", async () => {
    // The load-path `missing` set is the BACKSTOP for whatever the live arrival path dropped — a
    // document that landed before a model was linked, or a drain that gave up. Reading the
    // pre-merge list put the one document most likely to need the backstop outside it.
    localStorage.setItem(REVIEW_AI_KEY, "true");
    const query = deferred<Document[]>();
    listDocuments.mockReturnValue(query.promise);

    mount();
    await settle();
    pushLanding(doc(32, { title: "Landed mid-load" }));
    await act(async () => {
      query.resolve([doc(31)]);
    });

    expect(proposeMetadata).toHaveBeenCalledTimes(1);
    // Sorted: the order is `mergeLandings`' business (arrivals lead), not this test's.
    const asked = [...(proposeMetadata.mock.calls[0][1] as number[])].sort();
    expect(asked).toEqual([31, 32]);
  });
});

describe("a model on this computer for one role only", () => {
  /** Review with suggestions on, one file waiting, and no cloud key at all. */
  async function mountWithLocal(chat: boolean, background: boolean) {
    localStorage.setItem(REVIEW_AI_KEY, "true");
    listDocuments.mockResolvedValue([doc(41)]);
    aiProviderStatus.mockResolvedValue({
      has_cloud_key: false,
      background_has_cloud_key: false,
      local_configured: chat,
      background_local_configured: background,
    });
    await act(async () => {
      mount();
    });
  }

  it("asks for suggestions when only Background has one", async () => {
    await mountWithLocal(false, true);
    expect(proposeMetadata).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/no AI model is set up/)).toBeNull();
  });

  it("says background work has no model when only Chat has one", async () => {
    await mountWithLocal(true, false);
    expect(proposeMetadata).not.toHaveBeenCalled();
    expect(screen.getByText(/no AI model is set up for background work yet/)).toBeTruthy();
  });
});

describe("a document whose text the editor saves while it waits here", () => {
  const save = (id: number) => act(async () => announceWritten(doc(id, { title: `Doc ${id}, 2` })));

  it("loses the suggestion made from its old text, and keeps what was typed by hand", async () => {
    proposalCache.set(92, proposal({ project: "Also suggested" }));
    listDocuments.mockResolvedValue([doc(91), doc(92)]);
    mount();
    await settle();
    // One that arrives while the tab is open fills the row's own values in as well.
    act(() => publishProposal(91, proposal({ project: "Suggested" })));
    expect(screen.getByDisplayValue("Suggested")).toBeTruthy();
    fireEvent.change(screen.getByDisplayValue("Also suggested"), {
      target: { value: "Typed by hand" },
    });
    await save(91);
    await save(92);
    expect(screen.getByText("Doc 91, 2")).toBeTruthy();
    expect(screen.queryByDisplayValue("Suggested")).toBeNull();
    expect(screen.getByDisplayValue("Unsorted")).toBeTruthy();
    expect(screen.getByDisplayValue("Typed by hand")).toBeTruthy();
    expect([...proposalCache.keys()]).toEqual([]);
  });

  it("lets the next suggestion fill in a row that was changed and put back", async () => {
    proposalCache.set(94, proposal({ project: "Suggested" }));
    listDocuments.mockResolvedValue([doc(94)]);
    mount();
    await settle();
    const project = screen.getByDisplayValue("Suggested");
    fireEvent.change(project, { target: { value: "Other" } });
    fireEvent.change(project, { target: { value: "Suggested" } });
    await save(94);
    expect(screen.getByDisplayValue("Unsorted")).toBeTruthy();
    act(() => publishProposal(94, proposal({ project: "From the new text" })));
    expect(screen.getByDisplayValue("From the new text")).toBeTruthy();
  });

  it("is asked about once more, and one the run before has answered for isn't", async () => {
    localStorage.setItem(REVIEW_AI_KEY, "true");
    listDocuments.mockResolvedValue([doc(95), doc(96)]);
    let release!: () => void;
    const run = withProposalRun(() => new Promise<void>((r) => (release = r)));
    mount();
    await settle();
    // The backend drops an answer about text that was edited meanwhile: 95's never comes.
    await save(95);
    act(() => publishProposal(96, proposal()));
    await act(async () => {
      release();
      await run;
    });
    expect(proposeMetadata.mock.calls.map(([, ids]) => ids as number[])).toEqual([[95]]);
  });

  it("loses it with this tab shut, too", async () => {
    proposalCache.set(93, proposal({ project: "Suggested" }));
    listDocuments.mockResolvedValue([doc(93)]);
    mount();
    await settle();
    cleanup();
    await save(93);
    mount();
    await settle();
    expect(screen.queryByDisplayValue("Suggested")).toBeNull();
  });
});

describe("a document that lands while the view is open", () => {
  it("survives being edited — an unseeded row blanks the whole window on the first keystroke", async () => {
    // With suggestions off (the default) nothing else ever seeds an arrival, so this needs no race.
    // Pre-fix, `updateEdit` spread an undefined base into `{project}` with no tags, and the next
    // render reached `tags.map` on undefined inside TagEditor — fatal, in a frameless window.
    mount();
    await settle();

    pushLanding(doc(42, { title: "Landed live", project: "Field notes", tags: ["travel"] }));
    await deliverLandings();

    const project = screen.getByDisplayValue("Field notes");
    fireEvent.change(project, { target: { value: "Choir travel" } });

    expect(screen.getByDisplayValue("Choir travel")).toBeTruthy();
    expect(screen.getByText("travel")).toBeTruthy();
  });

  it("does not lose a hand-edit when the same document is announced twice", async () => {
    mount();
    await settle();

    pushLanding(doc(52, { title: "Landed live", project: "Field notes" }));
    await deliverLandings();
    fireEvent.change(screen.getByDisplayValue("Field notes"), {
      target: { value: "Choir travel" },
    });

    pushLanding(doc(52, { title: "Landed live", project: "Field notes" }));
    await deliverLandings();

    expect(screen.getByDisplayValue("Choir travel")).toBeTruthy();
  });
});

describe("Approve all during a run this view did not start", () => {
  it("files what is ready and leaves the rest in the queue", async () => {
    // A background run (arrival batches, the post-sync sweep) never touches the view's own
    // `proposing`, so Approve used to be fully live during one. Scoping it is only half the fix: the
    // wholesale teardown would have swept the held-back row off the screen while the store still
    // had it as unreviewed — invisible, and unfilable without a reload.
    cachedProposals.mockResolvedValue([{ document_id: 61, proposal: proposal() }]);
    listDocuments.mockResolvedValue([doc(61, { title: "Has a suggestion" })]);

    let release!: () => void;
    const run = withProposalRun(() => new Promise<void>((r) => (release = r)));
    try {
      mount();
      await settle();
      pushLanding(doc(62, { title: "Still waiting" }));
      await deliverLandings();

      const approve = screen.getByText("Approve 1 ready").closest("button")!;
      expect(approve.title).toBe("1 still waiting on a suggestion");
      await act(async () => {
        fireEvent.click(approve);
      });

      expect(commitReview).toHaveBeenCalledTimes(1);
      expect(committed().map((d) => d.document_id)).toEqual([61]);
      // The held-back row is still on screen AND still in the queue count.
      expect(screen.getByText("Still waiting")).toBeTruthy();
      expect(screen.getByText("To review (1)")).toBeTruthy();
    } finally {
      release();
      await run;
    }
  });

  it("holds back that row's own Approve button, and says why", async () => {
    listDocuments.mockResolvedValue([doc(71, { title: "Still waiting" })]);
    let release!: () => void;
    const run = withProposalRun(() => new Promise<void>((r) => (release = r)));
    try {
      mount();
      await settle();

      const row = screen.getByText("Still waiting").closest("li")!;
      const approve = row.querySelector<HTMLButtonElement>('[data-help="review-approve-one"]')!;
      expect(approve.disabled).toBe(true);
      // A disabled control has no other affordance, so the reason has to be the tooltip.
      expect(approve.title).toBe("Waiting for this file's suggestion");
    } finally {
      release();
      await run;
    }
  });
});

describe("what a committed decision claims about its baseline", () => {
  it("says there was no proposal when nothing was ever proposed", async () => {
    // `proposed_*` mirror the document's own values when no proposal exists, so a backend that
    // logged the difference logged a correction the user never made — on the default path, with
    // suggestions off. The flag is what lets it tell the two apart.
    listDocuments.mockResolvedValue([doc(81, { title: "Filed by hand" })]);
    mount();
    await settle();

    fireEvent.change(screen.getByDisplayValue("Unsorted"), { target: { value: "Placements" } });
    await act(async () => {
      fireEvent.click(screen.getByText("Approve all").closest("button")!);
    });

    expect(committed()[0].had_proposal).toBe(false);
    expect(committed()[0].project).toBe("Placements");
  });

  it("says there was one when the row shows a proposal", async () => {
    listDocuments.mockResolvedValue([doc(91, { title: "Suggested" })]);
    cachedProposals.mockResolvedValue([{ document_id: 91, proposal: proposal() }]);
    mount();
    await settle();

    await act(async () => {
      fireEvent.click(screen.getByText("Approve all").closest("button")!);
    });

    expect(committed()[0].had_proposal).toBe(true);
    expect(committed()[0].proposed_project).toBe("Spring fair 2026");
  });
});

describe("a line's right-click menu", () => {
  const rightClick = (el: Element) => fireEvent.contextMenu(el, { clientX: 5, clientY: 5 });

  it("opens the document through the row's own reader, and files it through Approve", async () => {
    listDocuments.mockResolvedValue([
      doc(81, { title: "Flight booking", project: "Spring fair 2026" }),
    ]);
    mount();
    await settle();
    const title = screen.getByRole("button", { name: "Flight booking" });

    rightClick(title);
    expect(screen.getByRole("menu", { name: "Review Flight booking" })).toBeTruthy();
    fireEvent.click(screen.getByRole("menuitem", { name: "Open" }));
    expect(openReader).toHaveBeenCalledWith(expect.objectContaining({ id: 81 }));

    rightClick(title);
    fireEvent.click(screen.getByRole("menuitem", { name: "Approve" }));
    await settle();
    expect(committed()).toHaveLength(1);
    expect(committed()[0].document_id).toBe(81);
  });

  it("never offers Delete, and leaves Approve out while the row's suggestion is awaited", async () => {
    listDocuments.mockResolvedValue([doc(82, { title: "Still waiting" })]);
    let release!: () => void;
    const run = withProposalRun(() => new Promise<void>((r) => (release = r)));
    try {
      mount();
      await settle();
      rightClick(screen.getByRole("button", { name: "Still waiting" }));
      expect(screen.getByRole("menuitem", { name: "Open" })).toBeTruthy();
      expect(screen.queryByRole("menuitem", { name: "Approve" })).toBeNull();
      expect(screen.queryByRole("menuitem", { name: /delete/i })).toBeNull();
    } finally {
      release();
      await run;
    }
  });

  it("offers the folder action only where the row does", async () => {
    listDocuments.mockResolvedValue([
      doc(83, {
        title: "A",
        project: "Spring fair 2026",
        source_parent_folder_id: "f",
        source_parent_folder_name: "Trip",
      }),
      doc(84, { title: "B", source_parent_folder_id: "f", source_parent_folder_name: "Trip" }),
    ]);
    mount();
    await settle();
    rightClick(screen.getByRole("button", { name: "A" }));
    expect(
      screen.getByRole("menuitem", { name: "Approve it and 1 more from its folder…" }),
    ).toBeTruthy();
    act(() => closeContextMenu());
    rightClick(screen.getByRole("button", { name: "B" }));
    expect(screen.queryByRole("menuitem", { name: /more from its folder/ })).toBeNull();
  });

  it("opens from the keyboard on the row's title button", async () => {
    listDocuments.mockResolvedValue([doc(85, { title: "Keyed" })]);
    mount();
    await settle();
    const title = screen.getByRole("button", { name: "Keyed" });
    title.focus();
    fireEvent.keyDown(title, { key: "ContextMenu" });
    expect(screen.getByRole("menu", { name: "Review Keyed" })).toBeTruthy();
  });
});

describe("what waits from watched documents", () => {
  it("is there and counted when no document waits", async () => {
    entriesWaiting.mockResolvedValue({
      entries: [],
      names: [{ name: "Poster", lines: ["check the proof."] }],
      projects: ["Spring fair 2026"],
    });
    mount();
    await screen.findByText("Which project is “Poster”?");
    screen.getByText("To review (1)");
    expect(screen.queryByText("Every document is sorted.")).toBeNull();
  });
});

describe("Undo", () => {
  const approveAll = async () => {
    await act(async () => void fireEvent.click(screen.getByText(/^Approve all/)));
  };

  it("puts the files back with their suggestion and what was typed", async () => {
    proposalCache.set(101, proposal());
    listDocuments.mockResolvedValue([doc(101, { title: "Budget" })]);
    mount();
    await settle();
    fireEvent.change(screen.getByLabelText("Project for Budget"), {
      target: { value: "Choir travel" },
    });
    await approveAll();
    expect(screen.getByText("Filed “Budget” in Choir travel.")).toBeTruthy();
    expect(screen.getByText("Every document is sorted.")).toBeTruthy();
    expect(onReviewed).toHaveBeenCalledTimes(1);

    await act(async () => void fireEvent.click(screen.getByRole("button", { name: /^Undo/ })));
    expect(undoReview).toHaveBeenCalledWith(await commitReview.mock.results[0].value);
    expect(screen.getByDisplayValue("Choir travel")).toBeTruthy();
    expect(proposalCache.get(101)).toEqual(proposal());
    expect(onReviewed).toHaveBeenCalledTimes(2);
  });

  it("says which files it left alone because they were changed since", async () => {
    undoReview.mockResolvedValue([102]);
    listDocuments.mockResolvedValue([
      doc(102, { title: "Budget" }),
      doc(103, { title: "Programme" }),
    ]);
    mount();
    await settle();
    await approveAll();
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: /^Undo/ })));
    expect(screen.getByText("Budget")).toBeTruthy();
    expect(screen.queryByText("Programme")).toBeNull();
    expect(screen.getByText(/One file was changed since, so PM left it as it is/)).toBeTruthy();
  });
});

describe("the rest of a file's folder", () => {
  it("is ticked first, then filed in one project, each with its own tags and importance", async () => {
    const inTrip = { source_parent_folder_id: "f", source_parent_folder_name: "Trip" };
    proposalCache.set(111, proposal({ project: "Choir travel" }));
    listDocuments.mockResolvedValue([
      doc(111, { title: "Flights", ...inTrip }),
      doc(112, { title: "Hotel", tags: ["stay"], ...inTrip }),
      doc(113, { title: "Holiday photos", ...inTrip }),
    ]);
    mount();
    await settle();
    fireEvent.click(screen.getByText("Approve this and 2 more from Trip for Choir travel…"));
    expect(commitReview).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("checkbox", { name: /Holiday photos/ }));
    await act(async () => void fireEvent.click(screen.getByText(/^Approve 2 files/)));
    expect(committed().map((d) => [d.document_id, d.project, d.tags.join()] as const)).toEqual([
      [111, "Choir travel", "logistics"],
      [112, "Choir travel", "stay"],
    ]);
    expect(screen.getByText("Holiday photos")).toBeTruthy();
  });
});

describe("a file that waits, in the other views", () => {
  const rowOf = (title: string) => screen.getByText(title).closest("tr")!;

  it("shows where it would go, and is approved there", async () => {
    proposalCache.set(121, proposal());
    listDocuments.mockResolvedValue([
      doc(121, { title: "Budget" }),
      doc(122, { title: "Nothing suggested" }),
    ]);
    mount("all");
    await settle();
    expect(rowOf("Budget").textContent).toContain("Spring fair 2026?");
    // With no project to file it in, there is nothing to say yes to.
    expect(screen.queryByRole("button", { name: "Approve Nothing suggested" })).toBeNull();
    await act(
      async () => void fireEvent.click(screen.getByRole("button", { name: "Approve Budget" })),
    );
    expect(committed()).toEqual([
      expect.objectContaining({
        document_id: 121,
        project: "Spring fair 2026",
        importance: "high",
      }),
    ]);
    expect(rowOf("Budget").textContent).not.toContain("?");
    expect(screen.queryByRole("button", { name: "Approve Budget" })).toBeNull();
    expect(openReader).not.toHaveBeenCalled();
  });

  it("can be changed first, and keeps the change under To review", async () => {
    proposalCache.set(123, proposal());
    listDocuments.mockResolvedValue([doc(123, { title: "Budget" })]);
    mount("all");
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Change" }));
    expect(screen.getByText(/Mentions the choir's flight booking/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Project for Budget"), {
      target: { value: "Choir travel" },
    });
    expect(rowOf("Budget").textContent).toContain("Choir travel?");
    fireEvent.click(screen.getByText("To review (1)"));
    expect(screen.getByDisplayValue("Choir travel")).toBeTruthy();
  });

  it("is only read there while Teach is hidden", async () => {
    writeNavPlacement({ hidden: ["teach"], pinned: [] });
    proposalCache.set(124, proposal());
    listDocuments.mockResolvedValue([doc(124, { title: "Budget" })]);
    mount("all");
    await settle();
    expect(rowOf("Budget").textContent).toContain("Spring fair 2026?");
    expect(screen.queryByRole("button", { name: "Change" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Approve Budget" })).toBeNull();
  });

  it("is never paid for there: only To review asks for a missing suggestion", async () => {
    localStorage.setItem(REVIEW_AI_KEY, "true");
    listDocuments.mockResolvedValue([doc(125, { title: "Budget" })]);
    mount("all");
    await settle();
    expect(proposeMetadata).not.toHaveBeenCalled();
    await act(async () => void fireEvent.click(screen.getByText("To review (1)")));
    expect(proposeMetadata).toHaveBeenCalledTimes(1);
  });
});

describe("the view the tab opens on", () => {
  const open = async (reviewCount: number) => {
    localStorage.setItem("pm.documents.view", "review");
    listDocuments.mockResolvedValue([doc(131, { reviewed: true, project: "Choir travel" })]);
    render(
      <CapabilityProvider>
        <DocumentsView reviewCount={reviewCount} />
      </CapabilityProvider>,
    );
    await settle();
  };

  it("is All files when it was left at To review and nothing waits any more", async () => {
    await open(0);
    expect(screen.queryByText("Every document is sorted.")).toBeNull();
    expect(screen.getByText("Document 131")).toBeTruthy();
  });

  it("is To review while something waits", async () => {
    await open(2);
    expect(screen.queryByText("Document 131")).toBeNull();
  });
});
