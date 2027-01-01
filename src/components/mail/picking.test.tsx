// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Several mails at once, and conversations in one row, over a stubbed backend: made-up people and mail only.

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MailAccount, MailExpected, MailRow } from "../../lib/types";

const ipc = vi.hoisted(() => ({
  assistantState: vi.fn(async () => ({ on: false, contacts: false, small: "ask" })),
  mailOverview: vi.fn(),
  listMail: vi.fn(),
  openMail: vi.fn(),
  mailPage: vi.fn(async (): Promise<unknown> => null),
  mailLookalikes: vi.fn(async (): Promise<Record<string, string>> => ({})),
  mailWebPicture: vi.fn(),
  showPicturesFrom: vi.fn(),
  markMailOpened: vi.fn(async () => {}),
  putMailTag: vi.fn(async () => {}),
  makeMailTag: vi.fn(),
  syncMailNow: vi.fn(),
  syncMailIfDue: vi.fn(),
  setPref: vi.fn(),
  fileMail: vi.fn(),
  binMail: vi.fn(),
  undoMailFiling: vi.fn(),
  makeMailFolder: vi.fn(),
  expectedMailFolders: vi.fn(),
  mailDrafts: vi.fn(async () => []),
  mailReadyToFile: vi.fn(),
  mailTidyMoves: vi.fn(async () => []),
  mailLists: vi.fn(async () => ({
    you: 0,
    others: 0,
    newsletters: 0,
    tags: [{ id: 5, name: "Boat", mails: 0, unread: 0 }],
    coming: false,
  })),
  linkGoogleMail: vi.fn(),
}));
vi.mock("../../lib/ipc", () => ({
  ...ipc,
  onMailChanged: vi.fn(async () => () => {}),
  getPref: vi.fn(async () => null),
  announceStoredPref: vi.fn(async () => {}),
  onStoredPref: vi.fn(async () => () => {}),
}));

import { __resetStoredPrefs, hydrateStoredPrefs } from "../../lib/storedPrefs";
import { ThemeProvider } from "../../theme";
import { MailView } from "./MailView";

const SAM = "sam@icloud.com";
const WORK = "studio@me.com";
const TRIPS = 2;
const BILLS = 3;
const account = (address: string, first: number): MailAccount => ({
  source_id: `mail:${address}`,
  provider: "icloud",
  owner: address,
  address,
  folders: [
    { id: first, name: "Inbox", role: "inbox", unread: 0 },
    { id: first + 1, name: "Trips", role: "other", unread: 0 },
    { id: first + 2, name: "Bills", role: "other", unread: 0 },
    { id: first + 3, name: "Sent", role: "sent", unread: 0 },
  ],
  last_synced_at: "2026-12-29T09:00:00Z",
  needs_reconnect: false,
  can_file: true,
  can_mark: true,
  can_send: false,
  can_rule: false,
  assistant: null,
  live: { reading: false, more: false, offline: false, error: null },
});
const row = (id: number, over: Partial<MailRow> = {}): MailRow => ({
  id,
  source_id: `mail:${SAM}`,
  folder: "Inbox",
  from: { name: "Tom Reyes", address: "tom@pier4.example" },
  to: [],
  subject: `Subject ${id}`,
  snippet: "",
  labels: [],
  tags: [],
  received_at: "2026-12-29T08:00:00Z",
  unread: false,
  flagged: false,
  answered: false,
  files: 0,
  ...over,
});
const guess = { folder: TRIPS, like: "sender", own: true } as const;
const trips: MailExpected = { guess, likely: [TRIPS] };

// jsdom has no layout, so nothing to observe.
vi.stubGlobal(
  "ResizeObserver",
  class {
    observe() {}
    disconnect() {}
  },
);

/** The mailbox behind the stubs: a filed mail is gone from the inbox at the next read. */
let inbox: MailRow[] = [];

async function show() {
  render(
    <ThemeProvider>
      <MailView onLinkAccount={() => {}} />
    </ThemeProvider>,
  );
  await act(async () => {});
}
const press = async (name: string | RegExp, within_: ReturnType<typeof within> = screen) => {
  fireEvent.click(within_.getByRole("button", { name }));
  await act(async () => {});
};
const list = () => within(screen.getByRole("list", { name: "Messages" }));
const pane = () => within(screen.getByRole("region", { name: "Message" }));
const openRow = async (n: number) => {
  await act(async () => fireEvent.click(list().getByText(`Subject ${n}`)));
};

beforeEach(async () => {
  vi.clearAllMocks();
  __resetStoredPrefs();
  await hydrateStoredPrefs();
  inbox = [row(1), row(2), row(3, { unread: true })];
  ipc.setPref.mockResolvedValue(undefined);
  ipc.syncMailIfDue.mockResolvedValue(undefined);
  ipc.mailOverview.mockResolvedValue([account(SAM, 1), account(WORK, 11)]);
  ipc.listMail.mockImplementation(async () => ({ rows: inbox, next: null }));
  ipc.openMail.mockImplementation(async (id: number) => ({
    mail: {
      row: { ...row(id), unread: false },
      to: [],
      cc: [],
      files: [],
      text: "Hello.",
      links: [],
      cut: false,
    },
    no_text: null,
  }));
  ipc.expectedMailFolders.mockResolvedValue({ 1: trips, 2: { guess: null, likely: [] }, 3: trips });
  ipc.mailReadyToFile.mockResolvedValue([]);
  ipc.fileMail.mockImplementation(async (mails: { id: number }[]) => {
    const moved = mails.map((m) => m.id);
    inbox = inbox.filter((r) => !moved.includes(r.id));
    return { press: 70, moved, missing: 0, stopped: null };
  });
});
afterEach(cleanup);

const pick = async (n: number, keys: object = {}) => {
  fireEvent.click(list().getByRole("checkbox", { name: `Select Subject ${n}` }), keys);
  await act(async () => {});
};
const bar = () => within(screen.getByRole("group", { name: "Selected mail" }));
const choose = async (name: string) => {
  await act(async () => fireEvent.click(screen.getByRole("option", { name })));
};
const undoKey = async () => {
  fireEvent.keyDown(window, { key: "z", code: "KeyZ", ctrlKey: true });
  await act(async () => {});
};

describe("several mails", () => {
  it("are picked by their circles and moved with one press, which Undo takes back whole", async () => {
    await show();
    expect(screen.queryByRole("group", { name: "Selected mail" })).toBeNull();
    await pick(1);
    await pick(2);
    // Picking isn't opening.
    expect(ipc.openMail).not.toHaveBeenCalled();
    expect(bar().getByText("2 selected")).toBeTruthy();
    await press("Move to a folder", bar());
    await choose("Bills");
    expect(ipc.fileMail).toHaveBeenCalledWith([
      { id: 1, folder: BILLS },
      { id: 2, folder: BILLS },
    ]);
    expect(list().queryByText("Subject 1")).toBeNull();
    expect(screen.queryByRole("group", { name: "Selected mail" })).toBeNull();
    expect(screen.getByText("Moved 2 mails to Bills.")).toBeTruthy();
    ipc.undoMailFiling.mockResolvedValue({ press: null, moved: [1, 2], missing: 0, stopped: null });
    await press("Undo");
    expect(ipc.undoMailFiling.mock.calls).toEqual([[70]]);
  });

  it("are picked from one to another with Shift, with Ctrl on the mail, and all at once", async () => {
    await show();
    await pick(1);
    await pick(3, { shiftKey: true });
    expect(bar().getByText("3 selected")).toBeTruthy();
    // All there are, so nothing more to offer.
    expect(bar().queryByRole("button", { name: "All" })).toBeNull();
    fireEvent.click(list().getByText("Subject 2"), { ctrlKey: true });
    expect(bar().getByText("2 selected")).toBeTruthy();
    expect(ipc.openMail).not.toHaveBeenCalled();
    await press("All", bar());
    expect(bar().getByText("3 selected")).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("group", { name: "Selected mail" })).toBeNull();
    expect(list().getAllByRole("checkbox", { checked: false })).toHaveLength(3);
  });

  it("are marked read in PM, and those that were unread are again with Ctrl+Z", async () => {
    await show();
    await pick(1);
    await pick(3);
    await press("Mark read", bar());
    expect(ipc.markMailOpened).toHaveBeenCalledWith([3], true);
    expect(ipc.fileMail).not.toHaveBeenCalled();
    expect(screen.getByText("Marked 1 read.")).toBeTruthy();
    await undoKey();
    expect(ipc.markMailOpened).toHaveBeenLastCalledWith([3], false);
    expect(screen.queryByText("Marked 1 read.")).toBeNull();
  });

  it("are marked unread, and where PM may not tell the mailbox it says so", async () => {
    ipc.mailOverview.mockResolvedValue([{ ...account(SAM, 1), can_mark: false }]);
    await show();
    await pick(1);
    await press("Mark unread", bar());
    expect(ipc.markMailOpened).toHaveBeenCalledWith([1], false);
    expect(
      screen.getByText("Marked 1 unread, some only in PM: it may not change that mailbox."),
    ).toBeTruthy();
  });

  it("get a tag together, and lose it only when all had it", async () => {
    inbox = [row(1, { tags: [{ id: 5, name: "Boat" }] }), row(2)];
    await show();
    await pick(1);
    await pick(2);
    await press("Tags", bar());
    await choose("Boat");
    expect(ipc.putMailTag).toHaveBeenLastCalledWith([2], 5, true);
    await choose("Boat");
    expect(ipc.putMailTag).toHaveBeenLastCalledWith([1, 2], 5, false);
    // They stay picked for the next tag, and Undo is there too: only what each press changed.
    expect(bar().getByRole("button", { name: "Undo" }).title).toBe(
      "Took Boat off 2 mails. Undo (Ctrl+Z)",
    );
    await press("Undo", bar());
    expect(ipc.putMailTag).toHaveBeenLastCalledWith([1, 2], 5, true);
    await undoKey();
    expect(ipc.putMailTag).toHaveBeenLastCalledWith([2], 5, false);
    expect(bar().queryByRole("button", { name: "Undo" })).toBeNull();
  });

  it("of two accounts are archived, each into its own, but moved only one account at a time", async () => {
    const withArchive = (address: string, first: number): MailAccount => {
      const a = account(address, first);
      return {
        ...a,
        folders: [...a.folders, { id: first + 4, name: "Archive", role: "archive", unread: 0 }],
      };
    };
    ipc.mailOverview.mockResolvedValue([withArchive(SAM, 1), withArchive(WORK, 11)]);
    inbox = [row(1), row(2, { source_id: `mail:${WORK}` })];
    await show();
    await pick(1);
    const move = () => bar().getByRole<HTMLButtonElement>("button", { name: "Move to a folder" });
    expect(move().disabled).toBe(false);
    await pick(2);
    expect(move().disabled).toBe(true);
    await press("Archive", bar());
    expect(ipc.fileMail).toHaveBeenCalledWith([
      { id: 1, folder: 5 },
      { id: 2, folder: 15 },
    ]);
    expect(screen.getByText("Archived 2 mails.")).toBeTruthy();
  });

  it("are deleted with one press, of several accounts and with what was sent", async () => {
    inbox = [row(1), row(2, { source_id: `mail:${WORK}`, folder: "Sent" }), row(3)];
    ipc.binMail.mockResolvedValue({ press: 80, moved: [1, 2], missing: 0, stopped: null });
    await show();
    await pick(1);
    await pick(2);
    expect(bar().getByRole<HTMLButtonElement>("button", { name: "Archive" }).disabled).toBe(true);
    await press("Delete", bar());
    expect(ipc.binMail).toHaveBeenCalledWith([1, 2]);
    expect(screen.getByText("Moved 2 mails to the bin.")).toBeTruthy();
    await undoKey();
    expect(ipc.undoMailFiling).toHaveBeenCalledWith(80);
  });

  it("stay where they are in an account PM may not file in", async () => {
    ipc.mailOverview.mockResolvedValue([{ ...account(SAM, 1), can_file: false }]);
    await show();
    await pick(1);
    for (const name of ["Archive", "Delete", "Move to a folder"])
      expect(bar().getByRole<HTMLButtonElement>("button", { name }).disabled).toBe(true);
    expect(bar().getByRole("button", { name: "Tags" })).toBeTruthy();
  });

  it("go on to the next that stays when the open one is among them", async () => {
    await show();
    await openRow(1);
    await pick(1);
    await pick(2);
    await press("Move to a folder", bar());
    await choose("Trips");
    expect(ipc.openMail).toHaveBeenLastCalledWith(3);
  });
});

describe("the note of a press", () => {
  it("names a nested folder by its end, and whole when pointed at", async () => {
    const nested = account(SAM, 1);
    nested.folders[1].name = "Work/2026/Trips";
    ipc.mailOverview.mockResolvedValue([nested]);
    await show();
    await press("Move Subject 1 to Work/2026/Trips");
    const note = screen.getByText("Moved to Trips.");
    expect(note.getAttribute("title")).toBe("Moved to Work/2026/Trips.");
    // Over the list, not in the mail that is read.
    expect(screen.getByRole("region", { name: "Mail" }).contains(note)).toBe(true);
  });
});

describe("conversations in one row", () => {
  const talk = [row(4), row(6, { folder: "Sent" }), row(1)];
  beforeEach(() => {
    inbox = [row(1, { unread: true, rest: [row(5, { unread: true }), row(4)] }), row(2)];
  });
  const stack = async () => {
    await show();
    await press("Stack conversations");
  };

  it("are asked for with a button, which PM remembers", async () => {
    inbox = [row(1)];
    await show();
    expect(ipc.listMail).toHaveBeenLastCalledWith(expect.objectContaining({ stacked: false }));
    await press("Stack conversations");
    expect(ipc.listMail).toHaveBeenLastCalledWith(expect.objectContaining({ stacked: true }));
    expect(ipc.setPref).toHaveBeenCalledWith("mail_ui", JSON.stringify({ stacked: true }));
    await press("Stack conversations");
    expect(ipc.listMail).toHaveBeenLastCalledWith(expect.objectContaining({ stacked: false }));
  });

  it("are read as one and moved as one", async () => {
    await stack();
    await openRow(1);
    expect(ipc.openMail).toHaveBeenCalledWith(1);
    expect(ipc.markMailOpened).toHaveBeenCalledWith([5], true);
    await press("Move 3 to Trips", pane());
    expect(ipc.fileMail).toHaveBeenCalledWith([
      { id: 1, folder: TRIPS },
      { id: 5, folder: TRIPS },
      { id: 4, folder: TRIPS },
    ]);
    expect(pane().getByRole("heading", { name: "Subject 2" })).toBeTruthy();
  });

  it("open into their mails, each of which is dealt with alone", async () => {
    await stack();
    expect(list().queryByText("Subject 4")).toBeNull();
    await press("The 3 mails of Subject 1", list());
    expect(list().getByText("Subject 4")).toBeTruthy();
    await openRow(1);
    // The others are there to be seen, so they stay unread.
    expect(ipc.markMailOpened).not.toHaveBeenCalled();
    await pick(4);
    expect(bar().getByText("1 selected")).toBeTruthy();
    await press("The 3 mails of Subject 1", list());
    await pick(1);
    expect(bar().getByText("3 selected")).toBeTruthy();
  });

  it("are gone through from the mail that is open, with what was sent", async () => {
    ipc.openMail.mockImplementation(async (id: number) => ({
      mail: {
        row: row(id),
        to: [],
        cc: [],
        files: [],
        text: "Hello.",
        links: [],
        cut: false,
      },
      talk,
      no_text: null,
    }));
    await stack();
    await openRow(1);
    const line = () => within(screen.getByRole("group", { name: "Conversation" }));
    expect(line().getByText("Mail 3 of 3 in this conversation")).toBeTruthy();
    await press("Newer", line());
    expect(ipc.openMail).toHaveBeenCalledTimes(1);
    await press("Older", line());
    expect(ipc.openMail).toHaveBeenLastCalledWith(6);
    expect(line().getByText("Mail 2 of 3 in this conversation")).toBeTruthy();
  });
});

describe("an unread mail", () => {
  const rowOf = (n: number) =>
    list().getByText(`Subject ${n}`).closest<HTMLElement>(".pm-mail-row")!;

  // The look's sheet lays another ground under each of these (src/styles/shell.css), which
  // scripts/design-tokens.test.mjs measures.
  it("says so on its row until it is opened, and the open and the picked row say theirs", async () => {
    await show();
    expect("unread" in rowOf(3).dataset).toBe(true);
    expect("unread" in rowOf(1).dataset).toBe(false);
    expect(list().getByText("Subject 3").className).toContain("pm-mail-unread");
    expect(list().getByText("Subject 1").className).not.toContain("pm-mail-unread");
    await pick(1);
    expect("picked" in rowOf(1).dataset).toBe(true);
    await pick(1);
    await openRow(3);
    expect("active" in rowOf(3).dataset).toBe(true);
    expect("unread" in rowOf(3).dataset).toBe(false);
  });
});
