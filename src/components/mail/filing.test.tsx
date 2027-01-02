// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Filing in the Mail tab over a stubbed backend: made-up people and mail only.

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MailAccount, MailExpected, MailReady, MailRow } from "../../lib/types";

const ipc = vi.hoisted(() => ({
  assistantState: vi.fn(async () => ({ on: false, contacts: false, small: "ask" })),
  mailOverview: vi.fn(),
  listMail: vi.fn(),
  openMail: vi.fn(),
  mailPage: vi.fn(async (): Promise<unknown> => null),
  mailLookalikes: vi.fn(async (): Promise<Record<string, string>> => ({})),
  mailWebPicture: vi.fn(),
  showPicturesFrom: vi.fn(),
  markMailOpened: vi.fn(),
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
  mailLists: vi.fn(async () => ({ you: 0, others: 0, newsletters: 0, tags: [], coming: false })),
  linkGoogleMail: vi.fn(),
  linkOutlookMail: vi.fn(),
}));
vi.mock("../../lib/ipc", () => ({
  ...ipc,
  onMailChanged: vi.fn(async () => () => {}),
  getPref: vi.fn(async () => null),
  announceStoredPref: vi.fn(async () => {}),
  onStoredPref: vi.fn(async () => () => {}),
}));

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
const readyMail = (id: number, over: Partial<MailReady> = {}): MailReady => ({
  id,
  source_id: `mail:${SAM}`,
  from: { name: "Tom Reyes", address: "tom@pier4.example" },
  subject: `Subject ${id}`,
  received_at: "2026-12-29T08:00:00Z",
  guess,
  ...over,
});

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

beforeEach(() => {
  vi.clearAllMocks();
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

describe("one mail", () => {
  it("goes with one press to the folder PM expects, and the next one opens", async () => {
    await show();
    await openRow(1);
    const button = pane().getByRole("button", { name: "Move to Trips" });
    expect(button.getAttribute("title")).toBe("You put mail from this sender there before.");
    await press("Move to Trips");
    expect(ipc.fileMail).toHaveBeenCalledWith([{ id: 1, folder: TRIPS }]);
    expect(list().queryByText("Subject 1")).toBeNull();
    expect(pane().getByRole("heading", { name: "Subject 2" })).toBeTruthy();
    expect(screen.getByText("Moved to Trips.")).toBeTruthy();
  });

  it("comes back with Undo", async () => {
    await show();
    await openRow(1);
    await press("Move to Trips");
    ipc.undoMailFiling.mockImplementation(async () => {
      inbox = [row(1), ...inbox];
      return { press: null, moved: [1], missing: 0, stopped: null };
    });
    await press("Undo");
    expect(ipc.undoMailFiling).toHaveBeenCalledWith(70);
    expect(list().getByText("Subject 1")).toBeTruthy();
    expect(screen.getByText("Put back.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  });

  it("is filed from the list once it was read, without opening it", async () => {
    await show();
    // The unread one has a folder too, but reading it comes first.
    expect(list().getAllByRole("button", { name: /^Move Subject/ })).toHaveLength(1);
    await press("Move Subject 1 to Trips");
    expect(ipc.fileMail).toHaveBeenCalledWith([{ id: 1, folder: TRIPS }]);
    expect(ipc.openMail).not.toHaveBeenCalled();
  });

  it("stays in the list, with why, when the server doesn't take it", async () => {
    ipc.fileMail.mockResolvedValue({
      press: null,
      moved: [],
      missing: 0,
      stopped: "PM couldn't reach iCloud Mail.",
    });
    await show();
    await press("Move Subject 1 to Trips");
    expect(list().getByText("Subject 1")).toBeTruthy();
    expect(screen.getByText("PM couldn't reach iCloud Mail.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  });

  it("has no filing buttons where it was sent", async () => {
    inbox = [row(1, { folder: "Sent" })];
    ipc.openMail.mockResolvedValue({
      mail: {
        row: row(1, { folder: "Sent" }),
        to: [],
        cc: [],
        files: [],
        text: "Hi",
        links: [],
        cut: false,
      },
      no_text: null,
    });
    await show();
    await openRow(1);
    expect(pane().queryByRole("button", { name: /Move|folder/ })).toBeNull();
  });
});

describe("Delete", () => {
  beforeEach(() => {
    ipc.binMail.mockImplementation(async (ids: number[]) => {
      inbox = inbox.filter((r) => !ids.includes(r.id));
      return { press: 80, moved: ids, missing: 0, stopped: null };
    });
  });

  it("puts a mail in the bin of its account, opens the next, and Undo takes it out", async () => {
    await show();
    await openRow(1);
    await press("Delete", pane());
    expect(ipc.binMail).toHaveBeenCalledWith([1]);
    expect(ipc.fileMail).not.toHaveBeenCalled();
    expect(pane().getByRole("heading", { name: "Subject 2" })).toBeTruthy();
    expect(screen.getByText("Moved to the bin.")).toBeTruthy();
    ipc.undoMailFiling.mockImplementation(async () => {
      inbox = [row(1), ...inbox];
      return { press: null, moved: [1], missing: 0, stopped: null };
    });
    await press("Undo");
    expect(ipc.undoMailFiling).toHaveBeenCalledWith(80);
    expect(list().getByText("Subject 1")).toBeTruthy();
  });

  it("leaves the mail in the list, with why, when it isn't done", async () => {
    ipc.binMail.mockRejectedValue("PM can't find this account's bin.");
    await show();
    await openRow(1);
    await press("Delete", pane());
    expect(list().getByText("Subject 1")).toBeTruthy();
    expect(screen.getByText("PM can't find this account's bin.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  });

  const at = async (role: "sent" | "junk" | "trash" | "drafts", can_file = true) => {
    const a = account(SAM, 1);
    a.folders.push({ id: 9, name: "There", role, unread: 0 });
    ipc.mailOverview.mockResolvedValue([{ ...a, can_file }]);
    const open = await ipc.openMail(1);
    open.mail.row.folder = "There";
    ipc.openMail.mockResolvedValue(open);
    await show();
    await openRow(1);
    return pane().queryByRole("button", { name: "Delete" });
  };

  it("is there for what was sent, though that is not filed", async () => {
    expect(await at("sent")).toBeTruthy();
    expect(pane().queryByRole("button", { name: /Move|folder/ })).toBeNull();
  });

  it.each(["junk", "trash", "drafts"] as const)("isn't there in %s", async (role) => {
    expect(await at(role)).toBeNull();
  });

  it("isn't there in an account PM can't move mail in", async () => {
    expect(await at("sent", false)).toBeNull();
  });
});

describe("Ctrl+Z", () => {
  const undoKey = async (on: Element | Window = window) => {
    fireEvent.keyDown(on, { key: "z", code: "KeyZ", ctrlKey: true });
    await act(async () => {});
  };

  it("takes back one press after the other, the newest first", async () => {
    let press_ = 70;
    ipc.fileMail.mockImplementation(async (mails: { id: number }[]) => {
      inbox = inbox.filter((r) => r.id !== mails[0].id);
      return { press: press_++, moved: [mails[0].id], missing: 0, stopped: null };
    });
    ipc.undoMailFiling.mockResolvedValue({ press: null, moved: [1], missing: 0, stopped: null });
    await show();
    await undoKey();
    expect(ipc.undoMailFiling).not.toHaveBeenCalled();
    await openRow(1);
    await press("Move to Trips");
    await openRow(3);
    await press("Move to Trips");
    // In a field it is the field's own.
    await undoKey(screen.getByRole("searchbox", { name: "Search all mail" }));
    expect(ipc.undoMailFiling).not.toHaveBeenCalled();
    await undoKey();
    await undoKey();
    await undoKey();
    expect(ipc.undoMailFiling.mock.calls).toEqual([[71], [70]]);
  });

  it("can try again what the server didn't take back", async () => {
    await show();
    await openRow(1);
    await press("Move to Trips");
    ipc.undoMailFiling.mockRejectedValueOnce("PM couldn't reach iCloud Mail.");
    await undoKey();
    expect(screen.getByText("PM couldn't reach iCloud Mail.")).toBeTruthy();
    ipc.undoMailFiling.mockResolvedValue({ press: null, moved: [1], missing: 0, stopped: null });
    await undoKey();
    expect(ipc.undoMailFiling.mock.calls).toEqual([[70], [70]]);
    expect(screen.getByText("Put back.")).toBeTruthy();
  });
});

describe("the archive and the inbox", () => {
  const ARCHIVE = 5;
  const INBOX = 1;
  const opens = (over: Partial<MailRow>) => {
    inbox = [row(1, over)];
    ipc.openMail.mockResolvedValue({
      mail: { row: row(1, over), to: [], cc: [], files: [], text: "Hi", links: [], cut: false },
      no_text: null,
    });
  };
  const withArchive = (over: Partial<MailAccount>, archive: MailAccount["folders"][number]) => {
    const a = account(SAM, INBOX);
    ipc.mailOverview.mockResolvedValue([{ ...a, ...over, folders: [...a.folders, archive] }]);
  };
  const gmail = () =>
    withArchive({ provider: "gmail" }, { id: ARCHIVE, name: "All mail", role: "all", unread: 0 });

  it("archives with one press, in iCloud's folder and in Gmail's All mail", async () => {
    withArchive({}, { id: ARCHIVE, name: "Archive", role: "archive", unread: 0 });
    await show();
    await openRow(1);
    expect(pane().queryByRole("button", { name: "Move to inbox" })).toBeNull();
    await press("Archive", pane());
    expect(ipc.fileMail).toHaveBeenCalledWith([{ id: 1, folder: ARCHIVE }]);
    expect(screen.getByText("Archived.")).toBeTruthy();
    cleanup();

    gmail();
    await show();
    await press(/Trips/, within(screen.getByRole("complementary")));
    await openRow(2);
    await press("Archive", pane());
    // Out of the inbox only: it keeps the label that is open.
    expect(ipc.fileMail).toHaveBeenLastCalledWith([{ id: 2, folder: ARCHIVE, from: undefined }]);
  });

  it("has no button where the mailbox has no archive", async () => {
    await show();
    await openRow(1);
    expect(pane().queryByRole("button", { name: "Archive" })).toBeNull();
  });

  it("goes back to the inbox, out of the label it was put in", async () => {
    gmail();
    opens({ folder: "Bills", labels: ["Bills"] });
    await show();
    // No label is open: it leaves the only one it has.
    await openRow(1);
    expect(pane().queryByRole("button", { name: "Archive" })).toBeNull();
    await press("Move to inbox", pane());
    expect(ipc.fileMail).toHaveBeenLastCalledWith([{ id: 1, folder: INBOX, from: BILLS }]);
    cleanup();

    // With several, PM can't know which was the mistake, and only the inbox comes back.
    opens({ folder: "Bills", labels: ["Bills", "Trips"] });
    await show();
    await openRow(1);
    await press("Move to a folder", pane());
    const names = screen.getAllByRole("option").map((o) => o.textContent);
    expect(names).toEqual(["Trips", "Inbox"]);
    fireEvent.click(screen.getByRole("option", { name: "Inbox" }));
    await act(async () => {});
    expect(ipc.fileMail).toHaveBeenLastCalledWith([{ id: 1, folder: INBOX, from: undefined }]);
  });
});

describe("a nested folder", () => {
  it("shows the end of its name, and all of it in the list and when pointed at", async () => {
    const deep = "Clients/North/2026/Harbour works";
    const a = account(SAM, 1);
    a.folders[1] = { ...a.folders[1], name: deep };
    ipc.mailOverview.mockResolvedValue([a]);
    await show();
    await openRow(1);
    const button = pane().getByRole("button", { name: `Move to ${deep}` });
    expect(button.textContent).toBe("Move to Harbour works");
    expect(button.getAttribute("title")).toBe(
      `${deep}. You put mail from this sender there before.`,
    );
    expect(list().getAllByRole("button", { name: /^Move Subject/ })[0].textContent).toBe(
      "To Harbour works",
    );
    await press("Other folder");
    const option = screen.getByRole("option", { name: deep });
    expect(within(option).getByText("Harbour works")).toBeTruthy();
    expect(within(option).getByText("Clients / North / 2026")).toBeTruthy();
  });
});

describe("another folder", () => {
  const field = () => screen.getByRole("combobox", { name: "Find or name a folder" });
  const names = () => screen.getAllByRole("option").map((o) => o.textContent);

  it("is found by a few letters and taken with Enter, of the mail's own account only", async () => {
    await show();
    await openRow(1);
    await press("Other folder");
    // The likely one first; neither the inbox, nor Sent, nor the other account's.
    expect(names()).toEqual(["Trips", "Bills"]);
    fireEvent.change(field(), { target: { value: "bi" } });
    expect(names()).toEqual(["Bills", "New folder bi"]);
    await act(async () => fireEvent.keyDown(field(), { key: "Enter" }));
    expect(ipc.fileMail).toHaveBeenCalledWith([{ id: 1, folder: BILLS }]);
  });

  it("is made when no folder has the name", async () => {
    ipc.makeMailFolder.mockResolvedValue(44);
    await show();
    await openRow(2);
    await press("Move to a folder");
    fireEvent.change(field(), { target: { value: " House " } });
    await act(async () =>
      fireEvent.click(screen.getByRole("option", { name: "New folder House" })),
    );
    expect(ipc.makeMailFolder).toHaveBeenCalledWith(`mail:${SAM}`, "House");
    expect(ipc.fileMail).toHaveBeenCalledWith([{ id: 2, folder: 44 }]);
    expect(screen.getByText("Moved to House.")).toBeTruthy();
  });

  it("says why it can't be made, and moves nothing", async () => {
    ipc.makeMailFolder.mockRejectedValue("That name is too long for a folder.");
    await show();
    await openRow(2);
    await press("Move to a folder");
    fireEvent.change(field(), { target: { value: "House" } });
    await act(async () => fireEvent.keyDown(field(), { key: "Enter" }));
    expect(screen.getByRole("alert").textContent).toContain("too long");
    expect(ipc.fileMail).not.toHaveBeenCalled();
  });
});

describe("everything that was read", () => {
  it("is sorted with one press, less what was unticked and where it was changed", async () => {
    ipc.mailReadyToFile.mockResolvedValue([
      readyMail(1),
      readyMail(2),
      readyMail(4),
      readyMail(5, { source_id: `mail:${WORK}`, guess: { ...guess, folder: 13 } }),
    ]);
    await show();
    await press("Sort 4 read");
    const group = within(pane().getByRole("region", { name: "Trips" }));
    fireEvent.click(group.getByRole("checkbox", { name: "Move Subject 2" }));
    await press("Change the folder of Subject 4");
    await act(async () => fireEvent.click(screen.getByRole("option", { name: "Bills" })));
    expect(pane().getAllByRole("region", { name: "Bills" })).toHaveLength(2);
    expect(ipc.fileMail).not.toHaveBeenCalled();
    await press("Move 3");
    const sent = ipc.fileMail.mock.calls[0][0] as { id: number; folder: number }[];
    expect([...sent].sort((a, b) => a.id - b.id)).toEqual([
      { id: 1, folder: TRIPS },
      { id: 4, folder: BILLS },
      { id: 5, folder: 13 },
    ]);
    expect(screen.getByText("Moved 3 mails.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Undo" })).toBeTruthy();
  });

  it("isn't offered when nothing is ready", async () => {
    await show();
    expect(screen.queryByRole("button", { name: /^Sort/ })).toBeNull();
  });

  it("offers no folder in an account PM can't move mail in", async () => {
    ipc.mailOverview.mockResolvedValue([{ ...account(SAM, 1), can_file: false }]);
    ipc.expectedMailFolders.mockResolvedValue({});
    await show();
    await openRow(1);
    expect(pane().getByText("Hello.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /folder|^Move|filing/ })).toBeNull();
  });
});

describe("Filing in Outlook", () => {
  it("offers to turn it on, asks Microsoft, and says when Microsoft didn't allow it", async () => {
    const outlook = { ...account(SAM, 1), provider: "outlook" as const, can_file: false };
    ipc.mailOverview.mockResolvedValue([outlook]);
    ipc.expectedMailFolders.mockResolvedValue({});
    ipc.linkOutlookMail.mockRejectedValueOnce("Microsoft didn't give PM permission.");
    await show();
    await openRow(1);
    expect(pane().getByText(/Outlook’s own bin.*Microsoft asks you/)).toBeTruthy();
    await press("Turn on filing", pane());
    expect(ipc.linkOutlookMail).toHaveBeenCalledWith({ reconnect: SAM, filing: true });
    expect(ipc.linkGoogleMail).not.toHaveBeenCalled();
    expect(pane().getByText("Microsoft didn't give PM permission.")).toBeTruthy();
  });

  it("isn't offered in an account PM is signed out of", async () => {
    const outlook = { ...account(SAM, 1), provider: "outlook" as const, can_file: false };
    ipc.mailOverview.mockResolvedValue([{ ...outlook, needs_reconnect: true }]);
    ipc.expectedMailFolders.mockResolvedValue({});
    await show();
    await openRow(1);
    expect(pane().queryByRole("button", { name: "Turn on filing" })).toBeNull();
  });
});

describe("Filing in Gmail", () => {
  const gmail = { ...account(SAM, 1), provider: "gmail" as const };

  it("offers to turn it on, asks Google, and says when Google didn't allow it", async () => {
    ipc.mailOverview.mockResolvedValue([{ ...gmail, can_file: false }]);
    ipc.expectedMailFolders.mockResolvedValue({});
    ipc.linkGoogleMail.mockRejectedValueOnce("Google didn't give PM permission.");
    await show();
    await openRow(1);
    expect(screen.queryByRole("button", { name: /folder|^Move/ })).toBeNull();
    await press("Turn on filing", pane());
    expect(ipc.linkGoogleMail).toHaveBeenCalledWith({ reconnect: SAM, filing: true });
    expect(pane().getByText("Google didn't give PM permission.")).toBeTruthy();
    // Once it is on, PM's copy says so.
    ipc.mailOverview.mockResolvedValue([gmail]);
    ipc.linkGoogleMail.mockResolvedValueOnce(SAM);
    await press("Turn on filing", pane());
    expect(ipc.fileMail).not.toHaveBeenCalled();
  });

  it("takes a mail out of the label that is open", async () => {
    ipc.mailOverview.mockResolvedValue([gmail]);
    ipc.expectedMailFolders.mockResolvedValue({ 1: trips, 2: trips, 3: trips });
    await show();
    await openRow(1);
    await press("Move to Trips", pane());
    expect(ipc.fileMail).toHaveBeenLastCalledWith([{ id: 1, folder: TRIPS, from: undefined }]);
    const boxes = within(screen.getByRole("complementary"));
    await press(/Bills/, boxes);
    await openRow(2);
    await press("Move to Trips", pane());
    expect(ipc.fileMail).toHaveBeenLastCalledWith([{ id: 2, folder: TRIPS, from: BILLS }]);
    // Moved to the label that is open, it leaves the inbox.
    await press(/Trips/, boxes);
    await openRow(3);
    await press("Move to Trips", pane());
    expect(ipc.fileMail).toHaveBeenLastCalledWith([{ id: 3, folder: TRIPS, from: undefined }]);
  });
});
