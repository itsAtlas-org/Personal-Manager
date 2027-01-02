// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the reader says of a document that is edited here and in Google Drive, and what can be done there.

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  Document,
  DocumentVersions,
  EarlierVersion,
  EditClash,
  LinkedTo,
} from "../../lib/types";

const ipc = vi.hoisted(() => ({
  allowConnectedEditing: vi.fn(),
  followOriginal: vi.fn(),
  deleteDocumentVersion: vi.fn(),
  documentVersions: vi.fn(),
  endDocumentLink: vi.fn(),
  keepDocumentVersion: vi.fn(),
  onDocumentEdit: vi.fn(),
  sendDocumentEdit: vi.fn(),
  viewDocumentVersion: vi.fn(),
}));
vi.mock("../../lib/ipc", () => ipc);

import { allowEditing, editorShown } from "../../lib/docEditor/shown";
import { DocumentEdits, useDocumentEdits } from "./DocumentEdits";

const doc = { id: 7, title: "Plan" } as Document;
const NOTHING: DocumentVersions = { home: "google_drive", edit: null, versions: [] };
const clash = (base: string, here: string, there: string): EditClash => ({
  base,
  here,
  there,
  taken: "there",
});
const edit = (over: Partial<NonNullable<DocumentVersions["edit"]>> = {}): DocumentVersions => ({
  home: "google_drive",
  edit: { state: "waiting", why: null, typed_at: "2026-12-31T10:00:00Z", clashes: [], ...over },
  versions: [],
});
const version = (over: Partial<EarlierVersion> = {}): EarlierVersion => ({
  id: "v1",
  what: "lost",
  side: "here",
  made_at: "2026-12-31T10:00:00Z",
  clashes: [],
  ...over,
});

let moved = 0;
function Strip() {
  const held = useDocumentEdits(doc.id, true, 0);
  moved = held.moved;
  return <DocumentEdits doc={doc} held={held} />;
}
async function show(of: DocumentVersions) {
  ipc.documentVersions.mockResolvedValue(of);
  let out!: ReturnType<typeof render>;
  await act(async () => void (out = render(<Strip />)));
  return out.container;
}
const press = (name: string | RegExp, within_: HTMLElement = document.body) =>
  act(async () => void fireEvent.click(within(within_).getByRole("button", { name })));

beforeEach(() => {
  ipc.onDocumentEdit.mockResolvedValue(() => {});
  ipc.sendDocumentEdit.mockResolvedValue(NOTHING);
  ipc.deleteDocumentVersion.mockResolvedValue(NOTHING);
});
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

describe("a document that stays in step with one in Google Drive", () => {
  const linked = (over: Partial<LinkedTo> = {}): DocumentVersions => ({
    ...NOTHING,
    linked: {
      kind: "google_doc",
      looked_at: "2027-01-01T10:00:00Z",
      why: null,
      asks: false,
      only_here: { pictures: 0, lines: 0 },
      ...over,
    },
  });

  it("says with which, and what only PM has", async () => {
    const page = await show(linked({ only_here: { pictures: 2, lines: 0 } }));
    expect(page.textContent).toContain("Stays in step with the Google Doc in Google Drive.");
    expect(page.textContent).toContain("Only in PM: 2 pictures.");
  });

  it("says why PM can't reach it", async () => {
    const page = await show(linked({ why: "gone" }));
    expect(page.textContent).toContain("isn’t there any more");
    expect(page.textContent).not.toContain("Stays in step");
  });

  it("is on its own once the account was disconnected, and asks for the yes again when it is back", async () => {
    const page = await show(linked({ why: "disconnected" }));
    expect(page.textContent).toContain("This one is on its own: the Google account");
    expect(screen.queryByRole("button", { name: "Let PM change it again…" })).toBeNull();
    cleanup();
    await show(linked({ why: "not_allowed", asks: true }));
    await press("Let PM change it again…");
    expect(editorShown()).toMatchObject({ state: "asking", title: "Plan", home: "google_drive" });
    expect(ipc.allowConnectedEditing).not.toHaveBeenCalled();
    await act(() => allowEditing());
    expect(ipc.allowConnectedEditing).toHaveBeenCalledWith(7);
    expect(ipc.followOriginal).toHaveBeenCalledWith(7);
    expect(editorShown().state).toBe("closed");
  });

  it("is ended only after a question", async () => {
    await show(linked());
    await press("End the link…");
    expect(ipc.endDocumentLink).not.toHaveBeenCalled();
    ipc.documentVersions.mockResolvedValue(NOTHING);
    await press("End the link", screen.getByRole("dialog"));
    expect(ipc.endDocumentLink).toHaveBeenCalledWith(7);
    expect(screen.queryByText(/Stays in step/)).toBeNull();
  });
});

describe("an edit that isn't in Google Drive yet", () => {
  it("says nothing of a document without one", async () => {
    expect((await show(NOTHING)).textContent).toBe("");
  });

  it("can be sent now, and is gone from here then", async () => {
    const page = await show(edit());
    expect(page.textContent).toContain("isn’t in Google Drive yet: PM sends it as soon as it can");
    await press("Send now");
    expect(ipc.sendDocumentEdit).toHaveBeenCalledWith(7, null);
    expect(page.textContent).toBe("");
  });

  it("is only thrown away after a question", async () => {
    await show(edit());
    await press("Throw my edit away…");
    expect(ipc.deleteDocumentVersion).not.toHaveBeenCalled();
    await press("Throw it away", screen.getByRole("dialog"));
    expect(ipc.deleteDocumentVersion).toHaveBeenCalledWith(7, null);
  });

  it("is said of the place the document lives in", async () => {
    const waits = await show({ ...edit(), home: "one_drive" });
    expect(waits.textContent).toContain("isn’t in OneDrive yet: PM sends it");
    cleanup();
    const open = await show({ ...edit({ why: "in_use" }), home: "one_drive" });
    expect(open.textContent).toContain("another app has the document open there");
    cleanup();
    const out = await show({ ...edit({ state: "stuck", why: "signed_out" }), home: "one_drive" });
    expect(out.textContent).toContain("Microsoft wants you to sign in again");
  });

  it("can become a document of its own when Google Drive doesn't take it", async () => {
    ipc.keepDocumentVersion.mockResolvedValue({
      status: "saved",
      document: { id: 9, title: "Plan (edited in PM)" },
    });
    const page = await show(edit({ state: "stuck", why: "gone" }));
    expect(page.textContent).toContain("the document isn’t there any more");
    expect(screen.queryByRole("button", { name: "Send now" })).toBeNull();
    await press("Make it a document of its own");
    expect(ipc.keepDocumentVersion).toHaveBeenCalledWith(7, null, "Plan (edited in PM)");
    expect(page.textContent).toContain("“Plan (edited in PM)” is a document of its own in PM now.");
  });

  it("says why when something didn't work, and keeps the edit", async () => {
    ipc.sendDocumentEdit.mockRejectedValue("No answer.");
    const page = await show(edit({ state: "stuck", why: "signed_out" }));
    await press("Send now");
    expect(screen.getByRole("alert").textContent).toBe("No answer.");
    expect(page.textContent).toContain("sign in again");
  });
});

describe("the question whose change stays", () => {
  const clashes = [
    clash("Dig on Monday", "Dig on Tuesday", "Dig on Friday"),
    clash("Water", "", "Water it"),
  ];

  it("is asked for each place, and sent with what was seen", async () => {
    await show(edit({ state: "asks", clashes }));
    await press("Choose…");
    const ask = screen.getByRole("dialog");
    expect(ask.textContent).toContain("It was: Dig on Monday");
    const save = within(ask).getByRole("button", { name: "Save" }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.click(within(ask).getByRole("radio", { name: /Yours.*Dig on Tuesday/ }));
    expect(save.disabled).toBe(true);
    expect(within(ask).getByRole("radio", { name: /Yours.*Deleted/ })).toBeTruthy();
    fireEvent.click(within(ask).getByRole("radio", { name: /In Google Drive.*Water it/ }));
    await press("Save", ask);
    expect(ipc.sendDocumentEdit).toHaveBeenCalledWith(7, { clashes, sides: ["here", "there"] });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("can be answered for all places at once", async () => {
    await show(edit({ state: "asks", clashes }));
    await press("Choose…");
    await press("Mine everywhere");
    await press("Save");
    expect(ipc.sendDocumentEdit).toHaveBeenCalledWith(7, { clashes, sides: ["here", "here"] });
  });
});

describe("earlier versions", () => {
  it("are listed, looked at, made a document of and deleted", async () => {
    ipc.viewDocumentVersion.mockResolvedValue({ view: null, text: "Dig on Tuesday" });
    ipc.keepDocumentVersion.mockResolvedValue({
      status: "saved",
      document: { id: 9, title: "Plan (then)" },
    });
    const page = await show({
      home: "google_drive",
      edit: null,
      versions: [version(), version({ id: "v2", what: "before", side: "there" })],
    });
    expect(page.textContent).toContain("1 version that isn’t in it any more is kept");
    await press("Earlier versions");
    const list = screen.getByRole("dialog");
    const [lost, before] = within(list).getAllByRole("listitem");
    expect(lost.textContent).toContain("Yours, where Google Drive’s stands now");
    expect(before.textContent).toContain("Before an edit of yours");
    await press("Look", lost);
    expect(ipc.viewDocumentVersion).toHaveBeenCalledWith("v1");
    expect(lost.textContent).toContain("Dig on Tuesday");
    await press("Make it a document of its own", lost);
    expect(ipc.keepDocumentVersion).toHaveBeenCalledWith(
      7,
      "v1",
      expect.stringMatching(/^Plan \(/),
    );
    await press("Delete…", before);
    expect(ipc.deleteDocumentVersion).not.toHaveBeenCalled();
    await press("Delete it");
    expect(ipc.deleteDocumentVersion).toHaveBeenCalledWith(7, "v2");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("are looked up again when PM sent an edit by itself", async () => {
    let tell!: (id: number) => void;
    ipc.onDocumentEdit.mockImplementation(async (heard: typeof tell) => {
      tell = heard;
      return () => {};
    });
    const page = await show(edit());
    ipc.documentVersions.mockResolvedValue(NOTHING);
    await act(async () => tell(8));
    expect(moved).toBe(0);
    await act(async () => tell(7));
    expect(moved).toBe(1);
    expect(page.textContent).toBe("");
  });
});
