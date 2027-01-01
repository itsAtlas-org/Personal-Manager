// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The Mail tab over a stubbed backend: made-up people and mail only.

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MailAccount, MailDraft, MailDraftEdit, MailRow, OpenedMail } from "../../lib/types";

const ipc = vi.hoisted(() => ({
  assistantState: vi.fn(),
  mailForWords: vi.fn(),
  helpWriteMail: vi.fn(),
  stopMailWriting: vi.fn(async () => {}),
  letAssistantReadMail: vi.fn(async () => {}),
  mailOverview: vi.fn(),
  mailLists: vi.fn(),
  putMailWaiting: vi.fn(async () => {}),
  makeMailTag: vi.fn(async (name: string) => ({ id: 9, name })),
  putMailTag: vi.fn(async () => {}),
  renameMailTag: vi.fn(async () => {}),
  deleteMailTag: vi.fn(async () => {}),
  listMail: vi.fn(),
  openMail: vi.fn(),
  mailPage: vi.fn(async (): Promise<unknown> => null),
  mailWebPicture: vi.fn(),
  showPicturesFrom: vi.fn(),
  markMailOpened: vi.fn(),
  saveMailFile: vi.fn(),
  syncMailNow: vi.fn(),
  syncMailIfDue: vi.fn(),
  setPref: vi.fn(),
  expectedMailFolders: vi.fn(async () => ({})),
  mailDrafts: vi.fn(async (): Promise<unknown[]> => []),
  startMailDraft: vi.fn(),
  saveMailDraft: vi.fn(async () => ({})),
  discardMailDraft: vi.fn(async () => {}),
  peopleGuestMatches: vi.fn(async () => []),
  mailPeople: vi.fn(async () => []),
  mailLookalikes: vi.fn(async (): Promise<Record<string, string>> => ({})),
  mailReadyToFile: vi.fn(async () => []),
  mailTidyMoves: vi.fn(),
  mailTidyPiles: vi.fn(async () => ({ piles: [], rest: 0 })),
  mailTidyMails: vi.fn(async () => []),
  moveMailPile: vi.fn(),
  leaveMailPile: vi.fn(),
  sayToMailMove: vi.fn(),
}));
const mail = vi.hoisted(() => ({ changed: () => {} }));
vi.mock("../../lib/ipc", () => ({
  ...ipc,
  onMailChanged: vi.fn(async (then: () => void) => {
    // Both the list and the drafts listen.
    const others = mail.changed;
    mail.changed = () => (others(), then());
    return () => {};
  }),
  getPref: vi.fn(async () => null),
  announceStoredPref: vi.fn(async () => {}),
  onStoredPref: vi.fn(async () => () => {}),
}));

import { ContextMenuHost } from "../ui/ContextMenuHost";
import { __resetStoredPrefs, hydrateStoredPrefs } from "../../lib/storedPrefs";
import { ThemeProvider } from "../../theme";
import { MailView } from "./MailView";

const SAM = "sam@icloud.com";
const WORK = "studio@me.com";
const live = { reading: false, more: false, offline: false, error: null };
const account = (address: string, first: number): MailAccount => ({
  source_id: `mail:${address}`,
  provider: "icloud",
  owner: address,
  address,
  folders: [
    { id: first, name: "Inbox", role: "inbox", unread: first === 1 ? 2 : 1 },
    { id: first + 1, name: "Travel", role: "other", unread: 0 },
  ],
  last_synced_at: "2026-12-29T09:00:00Z",
  needs_reconnect: false,
  can_file: true,
  can_mark: true,
  can_send: false,
  can_rule: false,
  assistant: null,
  live,
});
const row = (id: number, over: Partial<MailRow> = {}): MailRow => ({
  id,
  source_id: `mail:${SAM}`,
  folder: "Inbox",
  labels: [],
  tags: [],
  from: { name: "Tom Reyes", address: "tom@pier4.example" },
  to: [],
  subject: `Subject ${id}`,
  snippet: "The room is yours.",
  received_at: "2026-12-29T08:00:00Z",
  unread: true,
  flagged: false,
  answered: false,
  files: 0,
  ...over,
});
const opened = (r: MailRow, over: Partial<OpenedMail["mail"]> = {}): OpenedMail => ({
  mail: {
    row: { ...r, unread: false },
    to: [{ name: "", address: SAM }],
    cc: [],
    files: [],
    text: "Hello Sam.",
    links: [],
    cut: false,
    ...over,
  },
  no_text: null,
});

const onLinkAccount = vi.fn();
const onAsked = vi.fn();
const onShown = vi.fn();
async function show(
  ask: string | null = null,
  mailId: number | "new" | "you" | "others" | null = null,
) {
  const view = render(
    <ThemeProvider>
      <MailView
        ask={ask}
        onAsked={onAsked}
        show={mailId}
        onShown={onShown}
        onLinkAccount={onLinkAccount}
      />
      <ContextMenuHost />
    </ThemeProvider>,
  );
  await act(async () => {});
  return view;
}
const press = async (name: string | RegExp, role = "button") => {
  fireEvent.click(screen.getByRole(role, { name }));
  await act(async () => {});
};
const boxes = () => within(screen.getByRole("navigation", { name: "Inboxes and folders" }));
const list = () => within(screen.getByRole("list", { name: "Messages" }));

beforeEach(async () => {
  mail.changed = () => {};
  vi.clearAllMocks();
  __resetStoredPrefs();
  await hydrateStoredPrefs();
  ipc.setPref.mockResolvedValue(undefined);
  ipc.mailDrafts.mockResolvedValue([]);
  ipc.mailTidyMoves.mockResolvedValue([]);
  ipc.assistantState.mockResolvedValue({ on: false, contacts: true, small: "ask" });
  ipc.mailLists.mockResolvedValue({ you: 1, others: 2, newsletters: 3, tags: [], coming: false });
  ipc.syncMailIfDue.mockResolvedValue(undefined);
  ipc.syncMailNow.mockResolvedValue(undefined);
  ipc.markMailOpened.mockResolvedValue(undefined);
  ipc.mailOverview.mockResolvedValue([account(SAM, 1), account(WORK, 11)]);
  ipc.listMail.mockResolvedValue({
    rows: [row(1), row(2, { source_id: `mail:${WORK}`, unread: false })],
    next: null,
  });
  ipc.openMail.mockImplementation(async (id: number) => opened(row(id)));
});
afterEach(cleanup);

describe("the inboxes", () => {
  it("open on all of them, each mail saying which inbox it came to", async () => {
    await show();
    expect(ipc.listMail).toHaveBeenCalledWith(
      expect.objectContaining({ scope: { kind: "inboxes" }, words: "" }),
    );
    const all = boxes().getByRole("button", { name: /All inboxes/ });
    expect(all.getAttribute("aria-current")).toBe("true");
    expect(all.textContent).toContain("3");
    expect(list().getByRole("button", { name: /Subject 1/ }).textContent).toContain(SAM);
    expect(list().getByRole("button", { name: /Subject 2/ }).textContent).toContain(WORK);
  });

  it("fold away beside All inboxes, and stay so", async () => {
    const view = await show();
    await press("Separate inboxes");
    expect(boxes().queryByRole("button", { name: new RegExp(`^${SAM}`) })).toBeNull();
    // Only the inboxes: the folders have their own part.
    expect(boxes().getAllByRole("button", { name: "Travel" })).toHaveLength(2);
    expect(boxes().getByRole("button", { name: /All inboxes/ })).toBeTruthy();
    expect(ipc.setPref).toHaveBeenCalledWith("mail_ui", JSON.stringify({ accountsClosed: true }));
    view.unmount();
    await show();
    expect(
      boxes().getByRole("button", { name: "Separate inboxes" }).getAttribute("aria-expanded"),
    ).toBe("false");
    expect(boxes().queryByRole("button", { name: new RegExp(`^${SAM}`) })).toBeNull();
  });

  it("go back to All inboxes when the open one is folded away", async () => {
    await show();
    await act(async () => fireEvent.click(boxes().getByRole("button", { name: /^studio@me/ })));
    expect(ipc.listMail).toHaveBeenLastCalledWith(
      expect.objectContaining({ scope: { kind: "folder", id: 11 } }),
    );
    // One inbox: the address would only repeat what the list is.
    expect(list().getByRole("button", { name: /Subject 2/ }).textContent).not.toContain(WORK);
    await press("Separate inboxes");
    expect(ipc.listMail).toHaveBeenLastCalledWith(
      expect.objectContaining({ scope: { kind: "inboxes" } }),
    );
  });

  it("hide on a right-click, without their folders, and come back from the empty space", async () => {
    await show();
    fireEvent.contextMenu(boxes().getByRole("button", { name: /^studio@me/ }));
    await press(`Hide ${WORK}`, "menuitem");
    expect(boxes().queryByRole("button", { name: /^studio@me/ })).toBeNull();
    expect(boxes().getAllByRole("button", { name: "Travel" })).toHaveLength(2);
    expect(ipc.setPref).toHaveBeenLastCalledWith(
      "mail_ui",
      JSON.stringify({ hidden: [`inbox:${WORK}`] }),
    );
    // Hiding an entry hides no mail.
    expect(list().getByRole("button", { name: /Subject 2/ })).toBeTruthy();

    fireEvent.contextMenu(screen.getByRole("navigation", { name: "Inboxes and folders" }));
    const menu = within(screen.getByRole("menu", { name: "Shown in this column" }));
    const ticked = (name: string) =>
      menu.getByText(name).closest("[aria-checked]")?.getAttribute("aria-checked");
    expect(ticked(SAM)).toBe("true");
    expect(ticked(WORK)).toBe("false");
    // The menu stays open, so that several can be ticked, and shows what each tick did.
    fireEvent.click(menu.getByText(WORK));
    await act(async () => {});
    expect(ticked(WORK)).toBe("true");
    expect(boxes().getByRole("button", { name: /^studio@me/ })).toBeTruthy();
    fireEvent.click(menu.getByText(SAM));
    await act(async () => {});
    expect(ticked(SAM)).toBe("false");
    expect(boxes().queryByRole("button", { name: /^sam@/ })).toBeNull();
    expect(boxes().getByRole("button", { name: /^studio@me/ })).toBeTruthy();
    // Typing leaves what was asked for, also after a tick.
    fireEvent.change(screen.getByRole("searchbox", { name: "Find an inbox or folder" }), {
      target: { value: "stud" },
    });
    const found = menu.getAllByRole("menuitemcheckbox").map((x) => x.textContent);
    expect(found.every((x) => x?.includes(WORK))).toBe(true);
    fireEvent.click(menu.getByText(WORK));
    await act(async () => {});
    expect(ticked(WORK)).toBe("false");
    expect(menu.queryByText(SAM)).toBeNull();
  });

  it("offer the list of entries on All inboxes, which can't be hidden itself", async () => {
    await show();
    fireEvent.contextMenu(boxes().getByRole("button", { name: /All inboxes/ }));
    expect(screen.getByRole("menu", { name: "Shown in this column" })).toBeTruthy();
    expect(screen.queryByText(/^Hide/)).toBeNull();
  });
});

describe("the folders", () => {
  const folders = (address: string) =>
    boxes().queryByRole("list", { name: `Folders of ${address}` });

  it("are those of the one inbox being looked at, or of all", async () => {
    await show();
    expect(folders(SAM) && folders(WORK)).toBeTruthy();
    await act(async () => fireEvent.click(boxes().getByRole("button", { name: /^studio@me/ })));
    expect(folders(SAM)).toBeNull();
    // A folder of it leaves the column as it is.
    await press("Travel");
    expect(folders(SAM)).toBeNull();
    expect(boxes().getByRole("button", { name: "Travel" }).getAttribute("aria-current")).toBe(
      "true",
    );
    await act(async () => fireEvent.click(boxes().getByRole("button", { name: /All inboxes/ })));
    expect(folders(SAM) && folders(WORK)).toBeTruthy();
  });

  it("fold away one account at a time, and stay so", async () => {
    const view = await show();
    await press(`Folders of ${WORK}`);
    expect(folders(WORK)).toBeNull();
    expect(folders(SAM)).toBeTruthy();
    view.unmount();
    await show();
    expect(folders(WORK)).toBeNull();
    // Looked at alone, its folders are what one came for.
    await act(async () => fireEvent.click(boxes().getByRole("button", { name: /^studio@me/ })));
    expect(folders(WORK)).toBeTruthy();
  });

  it("keep the open one when the inboxes are folded away", async () => {
    await show();
    const travel = within(folders(WORK)!).getByRole("button", { name: "Travel" });
    await act(async () => fireEvent.click(travel));
    const open = ipc.listMail.mock.lastCall;
    await press("Separate inboxes");
    expect(ipc.listMail.mock.lastCall).toEqual(open);
    expect(travel.getAttribute("aria-current")).toBe("true");
  });

  it("hide all together, and the open one goes back to All inboxes", async () => {
    await show();
    await act(async () =>
      fireEvent.click(within(folders(WORK)!).getByRole("button", { name: "Travel" })),
    );
    fireEvent.contextMenu(boxes().getByRole("button", { name: `Folders of ${WORK}` }));
    await press(`Hide Folders of ${WORK}`, "menuitem");
    expect(folders(WORK)).toBeNull();
    expect(ipc.listMail).toHaveBeenLastCalledWith(
      expect.objectContaining({ scope: { kind: "inboxes" } }),
    );
  });
});

describe("folders in folders", () => {
  beforeEach(() => {
    const sam = account(SAM, 1);
    const more = ["Home", "Home/Roof", "Work/2026"].map((name, i) => ({
      id: 30 + i,
      name,
      role: "other" as const,
      unread: 2,
    }));
    const usual = [
      { id: 40, name: "Spam", role: "junk" as const, unread: 5 },
      { id: 41, name: "Bin", role: "trash" as const, unread: 5 },
    ];
    ipc.mailOverview.mockResolvedValue([{ ...sam, folders: [...sam.folders, ...more, ...usual] }]);
  });
  const entry = (name: string | RegExp) => boxes().queryByRole("button", { name });

  it("are folded, and open with their arrow or, where only they are there, with the name", async () => {
    const view = await show();
    expect(entry(/^Roof/)).toBeNull();
    // Folded, it stands for the unread in it too.
    expect(entry(/^Home/)?.textContent).toContain("4");
    await press("Folders in Home");
    expect(entry(/^Home/)?.textContent).toContain("2");
    await act(async () => fireEvent.click(entry(/^Roof/)!));
    expect(ipc.listMail).toHaveBeenLastCalledWith(
      expect.objectContaining({ scope: { kind: "folder", id: 31 } }),
    );
    // Folded again, the one that is open stays open.
    await press("Folders in Home");
    expect(ipc.listMail).toHaveBeenLastCalledWith(
      expect.objectContaining({ scope: { kind: "folder", id: 31 } }),
    );
    // There is no folder Work: its name opens what is in it.
    await act(async () => fireEvent.click(entry(/^Work/)!));
    expect(entry(/^2026/)).toBeTruthy();
    view.unmount();
    await show();
    expect(entry(/^2026/)).toBeTruthy();
    expect(entry(/^Roof/)).toBeNull();
  });

  it("have starred mail, spam and the bin among them", async () => {
    await show();
    expect(entry(/^Spam/)?.textContent).toContain("5");
    expect(entry("Bin")).toBeTruthy();
    await press("Flagged");
    expect(ipc.listMail).toHaveBeenLastCalledWith(
      expect.objectContaining({ scope: { kind: "flagged", source_id: `mail:${SAM}` } }),
    );
  });

  it("offer no filing for what is in spam or the bin", async () => {
    ipc.listMail.mockResolvedValue({ rows: [row(1, { folder: "Spam" })], next: null });
    ipc.openMail.mockResolvedValue(opened(row(1, { folder: "Spam" })));
    await show();
    await act(async () => fireEvent.click(list().getByRole("button", { name: /Subject 1/ })));
    expect(screen.queryByRole("button", { name: "Move to a folder" })).toBeNull();
  });
});

describe("mail PM can't read", () => {
  it("is said with a code, until it is put away", async () => {
    const some = account(SAM, 1);
    const left = (mails: number) => ({
      ...some,
      live: { ...some.live, left_out: { mails, code: "mail-400" } },
    });
    ipc.mailOverview.mockResolvedValue([left(3)]);
    const view = await show();
    expect(screen.getByText(/couldn’t read 3 mails \(code mail-400\)/).textContent).toContain(SAM);
    await press("Got it");
    expect(screen.queryByText(/mail-400/)).toBeNull();
    view.unmount();
    ipc.mailOverview.mockResolvedValue([left(4)]);
    await show();
    expect(screen.getByText(/couldn’t read 4 mails/)).toBeTruthy();
  });
});

describe("reading", () => {
  it("opens a mail as words, marks it read and never as a page", async () => {
    ipc.openMail.mockResolvedValue(
      opened(row(1), {
        text: '<img src="https://track.example/x.gif"> Sign at https://pier4.example/sign.',
        links: [{ words: "your bank", url: "https://not-a-bank.example/login" }],
        files: [{ name: "contract.pdf", size: 2048 }],
      }),
    );
    const { container } = await show();
    await act(async () => fireEvent.click(list().getByRole("button", { name: /Subject 1/ })));
    const pane = screen.getByRole("region", { name: "Message" });
    expect(container.querySelector("img")).toBeNull();
    expect(pane.textContent).toContain('<img src="https://track.example/x.gif">');
    const sign = within(pane).getByRole("link", { name: "https://pier4.example/sign" });
    expect(sign.getAttribute("href")).toBe("https://pier4.example/sign");
    expect(sign.getAttribute("rel")).toBe("noreferrer");
    // The words a link hid behind, and where it goes.
    expect(pane.textContent).toContain("your bank");
    expect(pane.textContent).toContain("https://not-a-bank.example/login");
    expect(pane.textContent).toContain("contract.pdf");
    expect(pane.textContent).toContain("tom@pier4.example");
    expect(list().getByRole("button", { name: /Subject 1/ }).textContent).not.toContain("Unread");
  });

  it("marks a mail unread again, also one that was read long ago", async () => {
    await show();
    await act(async () => fireEvent.click(list().getByRole("button", { name: /Subject 1/ })));
    await press("Mark unread");
    expect(ipc.markMailOpened).toHaveBeenCalledWith([1], false);
    expect(screen.getByText("Pick a mail to read it.")).toBeTruthy();

    ipc.openMail.mockResolvedValue(opened(row(2, { unread: false })));
    await act(async () => fireEvent.click(list().getByRole("button", { name: /Subject 2/ })));
    await press("Mark unread");
    expect(ipc.markMailOpened).toHaveBeenLastCalledWith([2], false);
  });

  it("shows the rest of a mail when its text can't be fetched, with why", async () => {
    ipc.openMail.mockResolvedValue({
      ...opened(row(1), { text: null }),
      no_text: "PM couldn't reach iCloud Mail.",
    });
    await show();
    await act(async () => fireEvent.click(list().getByRole("button", { name: /Subject 1/ })));
    const pane = within(screen.getByRole("region", { name: "Message" }));
    expect(pane.getByText(/PM couldn't reach iCloud Mail/)).toBeTruthy();
    expect(pane.getByRole("heading", { name: "Subject 1" })).toBeTruthy();
    ipc.openMail.mockResolvedValue(opened(row(1)));
    await press("Try again");
    expect(pane.getByText("Hello Sam.")).toBeTruthy();
  });

  it("drops the answer for a mail that is no longer the one asked for", async () => {
    let slow: (m: OpenedMail) => void = () => {};
    ipc.openMail.mockReturnValueOnce(new Promise((r) => (slow = r)));
    await show();
    await act(async () => fireEvent.click(list().getByRole("button", { name: /Subject 1/ })));
    await act(async () => fireEvent.click(list().getByRole("button", { name: /Subject 2/ })));
    await act(async () => slow(opened(row(1))));
    const pane = within(screen.getByRole("region", { name: "Message" }));
    expect(pane.getByRole("heading", { name: "Subject 2" })).toBeTruthy();
  });

  it("keeps the open mail until the next one is there, and does nothing more to it", async () => {
    await show();
    await act(async () => fireEvent.click(list().getByRole("button", { name: /Subject 1/ })));
    const region = screen.getByRole("region", { name: "Message" });
    const pane = within(region);
    vi.useFakeTimers();
    try {
      let come: (m: OpenedMail) => void = () => {};
      const ask = (subject: RegExp) => {
        ipc.openMail.mockReturnValueOnce(new Promise((r) => (come = r)));
        return act(async () => fireEvent.click(list().getByRole("button", { name: subject })));
      };
      await ask(/Subject 2/);
      expect(pane.getByRole("heading", { name: "Subject 1" })).toBeTruthy();
      expect(region.getAttribute("aria-busy")).toBe("true");
      ipc.markMailOpened.mockClear();
      await press("Mark unread");
      expect(ipc.markMailOpened).not.toHaveBeenCalled();

      await act(async () => come(opened(row(2))));
      expect(pane.getByRole("heading", { name: "Subject 2" })).toBeTruthy();
      expect(region.getAttribute("aria-busy")).toBe("false");

      // One that has to be fetched first doesn't leave the old one standing under its name.
      await ask(/Subject 1/);
      expect(pane.getByRole("heading", { name: "Subject 2" })).toBeTruthy();
      await act(async () => vi.advanceTimersByTime(400));
      expect(pane.queryByRole("heading")).toBeNull();
      expect(region.getAttribute("aria-busy")).toBe("true");
      await act(async () => come(opened(row(1))));
      expect(pane.getByRole("heading", { name: "Subject 1" })).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("doesn't leave the old mail under the reason why the next one didn't open", async () => {
    await show();
    await act(async () => fireEvent.click(list().getByRole("button", { name: /Subject 1/ })));
    ipc.openMail.mockRejectedValueOnce("This mail isn't in PM any more.");
    await act(async () => fireEvent.click(list().getByRole("button", { name: /Subject 2/ })));
    const pane = within(screen.getByRole("region", { name: "Message" }));
    expect(pane.getByText("This mail isn't in PM any more.")).toBeTruthy();
    expect(pane.queryByRole("heading")).toBeNull();
  });
});

describe("finding and keeping up", () => {
  it("searches every folder, saying the folder of each, and comes back when emptied", async () => {
    vi.useFakeTimers();
    try {
      await show();
      const box = screen.getByRole("searchbox", { name: "Search all mail" });
      ipc.listMail.mockResolvedValue({ rows: [row(9, { folder: "Travel" })], next: null });
      fireEvent.change(box, { target: { value: "train " } });
      await act(async () => vi.advanceTimersByTimeAsync(300));
      expect(ipc.listMail).toHaveBeenLastCalledWith(
        expect.objectContaining({ scope: { kind: "everything" }, words: "train" }),
      );
      expect(list().getByRole("button", { name: /Subject 9/ }).textContent).toContain(
        `${SAM}, Travel`,
      );
      fireEvent.change(box, { target: { value: "" } });
      await act(async () => vi.advanceTimersByTimeAsync(10));
      expect(ipc.listMail).toHaveBeenLastCalledWith(
        expect.objectContaining({ scope: { kind: "inboxes" }, words: "" }),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("goes further down, and reads as far again when the mail changes", async () => {
    const next = { received_at: "2026-12-28T08:00:00Z", id: 1 };
    ipc.listMail.mockImplementation(async (w: { after: unknown }) =>
      w.after ? { rows: [row(3)], next: null } : { rows: [row(1)], next },
    );
    await show();
    await press("Show older mail");
    expect(list().getAllByRole("button", { name: /Subject/ })).toHaveLength(2);
    expect(screen.queryByRole("button", { name: "Show older mail" })).toBeNull();
    vi.useFakeTimers();
    try {
      mail.changed();
      mail.changed();
      ipc.listMail.mockClear();
      await act(async () => vi.advanceTimersByTimeAsync(400));
    } finally {
      vi.useRealTimers();
    }
    expect(ipc.listMail).toHaveBeenCalledTimes(2);
    expect(list().getAllByRole("button", { name: /Subject/ })).toHaveLength(2);
  });

  it("looks for new mail on opening and on coming back to the window", async () => {
    await show();
    expect(ipc.syncMailIfDue).toHaveBeenCalledTimes(1);
    fireEvent.focus(window);
    expect(ipc.syncMailIfDue).toHaveBeenCalledTimes(2);
    await press("Refresh");
    expect(ipc.syncMailNow).toHaveBeenCalledTimes(1);
  });

  it("has the Calendar's Refresh, which waits while PM looks and not while it copies old mail", async () => {
    const [a, b] = [account(SAM, 1), account(WORK, 11)];
    ipc.mailOverview.mockResolvedValue([{ ...a, live: { ...live, reading: true } }, b]);
    await show();
    const refresh = () => screen.getByRole("button", { name: "Refresh" });
    expect(refresh().getAttribute("aria-busy")).toBe("true");
    await press("Refresh");
    expect(ipc.syncMailNow).not.toHaveBeenCalled();
    ipc.mailOverview.mockResolvedValue([{ ...a, live: { ...live, reading: true, more: true } }, b]);
    cleanup();
    await show();
    expect(refresh().getAttribute("aria-busy")).toBeNull();
    await press("Refresh");
    expect(ipc.syncMailNow).toHaveBeenCalledTimes(1);
  });
});

describe("the folders every inbox has", () => {
  const two = () => {
    const [a, b] = [account(SAM, 1), account(WORK, 11)];
    a.folders.push({ id: 3, name: "Sent", role: "sent", unread: 0 });
    a.folders.push({ id: 4, name: "Spam", role: "junk", unread: 2 });
    b.folders.push({ id: 14, name: "Spam", role: "junk", unread: 3, coming: true });
    return [a, b];
  };
  const together = () => within(boxes().getByRole("list", { name: "Folders of All emails" }));

  it("stand together above each inbox's own, and fold and hide", async () => {
    ipc.mailOverview.mockResolvedValue(two());
    await show();
    const names = together()
      .getAllByRole("button")
      .map((b) => b.textContent);
    expect(names).toEqual(["Starred", "Sent", "Spam5 unread", "All mail"]);
    await act(async () => fireEvent.click(together().getByRole("button", { name: /Spam/ })));
    expect(ipc.listMail).toHaveBeenLastCalledWith(
      expect.objectContaining({ scope: { kind: "role", role: "junk" } }),
    );
    // Whose each mail is still has to be said.
    expect(list().getByRole("button", { name: /Subject 2/ }).textContent).toContain(WORK);
    await act(async () => fireEvent.click(together().getByRole("button", { name: "Starred" })));
    expect(ipc.listMail).toHaveBeenLastCalledWith(
      expect.objectContaining({ scope: { kind: "flagged" } }),
    );
    fireEvent.click(boxes().getByRole("button", { name: "Folders of All emails" }));
    expect(boxes().queryByRole("list", { name: "Folders of All emails" })).toBeNull();
  });

  it("aren't there twice for one inbox", async () => {
    ipc.mailOverview.mockResolvedValue([two()[0]]);
    await show();
    expect(boxes().queryByText("All emails")).toBeNull();
  });

  it("say when they are empty that mail is still coming, and only then", async () => {
    ipc.mailOverview.mockResolvedValue(two());
    ipc.listMail.mockResolvedValue({ rows: [], next: null });
    await show();
    await act(async () => fireEvent.click(together().getByRole("button", { name: /Spam/ })));
    expect(screen.getByText(/still copying your mail/)).toBeTruthy();
    await act(async () => fireEvent.click(together().getByRole("button", { name: "Sent" })));
    expect(screen.getByText("Nothing here.")).toBeTruthy();
  });
});

it("shows how far the copying is, of all inboxes together", async () => {
  const at = (have: number, minutes_left: number | null) => ({
    ...live,
    reading: true,
    copying: { have, of: 4000, minutes_left },
  });
  ipc.mailOverview.mockResolvedValue([
    { ...account(SAM, 1), live: at(3000, 5) },
    { ...account(WORK, 11), live: at(1000, 45) },
  ]);
  await show();
  const bar = screen.getByRole("progressbar", { name: "Copying your mail" });
  expect(bar.getAttribute("aria-valuenow")).toBe("50");
  expect(screen.getByText("4,000 of 8,000 mails copied, about 45 minutes left")).toBeTruthy();
});

describe("a Gmail account", () => {
  const GMAIL = "sam@gmail.example";
  const gmail = (over: Partial<MailAccount> = {}): MailAccount => ({
    ...account(GMAIL, 21),
    source_id: `gmail:${GMAIL}`,
    provider: "gmail",
    folders: [
      { id: 21, name: "Inbox", role: "inbox", unread: 1 },
      { id: 22, name: "Boat", role: "other", unread: 0 },
      { id: 23, name: "All mail", role: "all", unread: 7 },
    ],
    ...over,
  });
  const labelled = row(5, { source_id: `gmail:${GMAIL}`, labels: ["Boat", "Bills"] });

  it("says each mail's labels, but not the one that is open", async () => {
    ipc.mailOverview.mockResolvedValue([account(SAM, 1), gmail()]);
    ipc.listMail.mockResolvedValue({ rows: [labelled], next: null });
    await show();
    const mail = () => list().getByRole("button", { name: /Subject 5/ }).textContent;
    expect(mail()).toContain("Boat, Bills");
    await act(async () => fireEvent.click(boxes().getByRole("button", { name: "Boat" })));
    expect(mail()).not.toContain("Boat");
    expect(mail()).toContain("Bills");
    // All mail has the inbox's unread mail in it again, so it counts none.
    const own = within(boxes().getByRole("list", { name: `Folders of ${GMAIL}` }));
    expect(own.getByRole("button", { name: "All mail" }).textContent).toBe("All mail");
  });

  it("names Gmail as the place for what PM can't show", async () => {
    ipc.mailOverview.mockResolvedValue([gmail()]);
    ipc.listMail.mockResolvedValue({ rows: [labelled], next: null });
    ipc.openMail.mockResolvedValue(opened(labelled, { cut: true }));
    await show();
    await act(async () => fireEvent.click(list().getByRole("button", { name: /Subject 5/ })));
    const pane = screen.getByRole("region", { name: "Message" });
    expect(pane.textContent).toContain("The rest is in Gmail.");
    expect(pane.textContent).toContain("Bills");
  });

  it("saves a file of the mail where the person says, and tells why it couldn't", async () => {
    ipc.mailOverview.mockResolvedValue([gmail()]);
    ipc.listMail.mockResolvedValue({ rows: [labelled], next: null });
    const files = [
      { name: "a.pdf", size: 10 },
      { name: "b.png", size: 20 },
    ];
    ipc.openMail.mockResolvedValue(opened(labelled, { files }));
    await show();
    await act(async () => fireEvent.click(list().getByRole("button", { name: /Subject 5/ })));
    const its = within(screen.getByRole("region", { name: "Attached files" }));
    const save = (name: string) =>
      act(async () => void fireEvent.click(its.getByRole("button", { name })));
    ipc.saveMailFile.mockResolvedValueOnce("plan b.png");
    await save("Save b.png");
    expect(ipc.saveMailFile).toHaveBeenCalledWith(5, 1);
    expect(its.getByText("Saved as plan b.png")).toBeTruthy();
    // Closing the window that asks where is no failure and saves nothing.
    ipc.saveMailFile.mockResolvedValueOnce(null);
    await save("Save a.pdf");
    expect(its.getAllByText(/Saved as/)).toHaveLength(1);
    ipc.saveMailFile.mockRejectedValueOnce("You're offline.");
    await save("Save a.pdf");
    expect(its.getByText("You're offline.")).toBeTruthy();
  });

  it("leads to the Google account when it is signed out, and to the API when that is off", async () => {
    ipc.mailOverview.mockResolvedValue([
      gmail({ needs_reconnect: true }),
      gmail({
        source_id: "gmail:work",
        address: "work@gmail.example",
        live: { ...live, error: "The Gmail API isn't turned on in your Google Cloud project." },
      }),
    ]);
    await show();
    expect(screen.getByText(/signed out of Gmail/).textContent).toContain(GMAIL);
    await press("Reconnect");
    expect(onLinkAccount).toHaveBeenCalledWith("gmail");
    expect(screen.getByRole("link", { name: "Open the Gmail API" }).getAttribute("href")).toContain(
      "gmail.googleapis.com",
    );
  });
});

describe("with nothing to show", () => {
  it("leads to each kind of account where no mailbox is linked", async () => {
    ipc.mailOverview.mockResolvedValue([]);
    await show();
    await press("Link iCloud Mail");
    expect(onLinkAccount).toHaveBeenLastCalledWith("icloud");
    await press("Link Gmail");
    expect(onLinkAccount).toHaveBeenLastCalledWith("gmail");
    await press("Link Outlook");
    expect(onLinkAccount).toHaveBeenLastCalledWith("outlook");
    await press("Another provider");
    expect(onLinkAccount).toHaveBeenLastCalledWith("server");
  });

  it("says whose password another provider's server didn't take", async () => {
    ipc.mailOverview.mockResolvedValue([
      { ...account("tom@pier4.example", 1), provider: "server", needs_reconnect: true },
    ]);
    await show();
    expect(screen.getByText(/didn’t take the password/).textContent).toContain(
      "tom@pier4.example. The mail already here is kept",
    );
    await press("Reconnect");
    expect(onLinkAccount).toHaveBeenCalledWith("server");
  });

  it("names Outlook where an Outlook account is signed out", async () => {
    ipc.mailOverview.mockResolvedValue([
      { ...account("sam@outlook.example", 1), provider: "outlook", needs_reconnect: true },
    ]);
    await show();
    expect(screen.getByText(/signed out of Outlook/).textContent).toContain("sam@outlook.example");
    await press("Reconnect");
    expect(onLinkAccount).toHaveBeenCalledWith("outlook");
  });

  it("says why it can't be opened", async () => {
    ipc.mailOverview.mockRejectedValue("Mail in a shared vault is only for the vault's owner.");
    await show();
    expect(screen.getByText(/only for the vault's owner/)).toBeTruthy();
  });

  it("keeps the mail and asks for a password when Apple refuses the old one", async () => {
    ipc.mailOverview.mockResolvedValue([
      { ...account(SAM, 1), needs_reconnect: true },
      account(WORK, 11),
    ]);
    await show();
    expect(screen.getByText(/Apple needs a new app-specific password/).textContent).toContain(SAM);
    expect(list().getByRole("button", { name: /Subject 1/ })).toBeTruthy();
    await press("Reconnect");
    expect(onLinkAccount).toHaveBeenCalledWith("icloud");
  });
});

describe("writing", () => {
  const draftOf = (over: object) => ({
    id: 7,
    source_id: `mail:${SAM}`,
    kind: "reply",
    about: 1,
    from_name: "Sam",
    to: [{ name: "Tom Reyes", address: "tom@pier4.example" }],
    cc: [],
    bcc: [],
    subject: "Re: Subject 1",
    text: "",
    quote: null,
    state: "draft",
    said: null,
    came_from: null,
    files: [],
    files_left: 0,
    changed_at: "2026-12-29T09:00:00Z",
    ...over,
  });

  it("answers the open mail, above it, and offers everybody only where there are others", async () => {
    ipc.startMailDraft.mockImplementation(async (o: object) => draftOf(o));
    await show();
    fireEvent.click(list().getByRole("button", { name: /Subject 1/ }));
    await act(async () => {});
    expect(screen.queryByRole("button", { name: "Reply to all" })).toBeNull();
    await press("Reply");
    expect(ipc.startMailDraft).toHaveBeenCalledWith({
      kind: "reply",
      about: 1,
      sourceId: undefined,
    });
    expect(screen.getByRole("region", { name: "Reply" })).toBeTruthy();
    expect(screen.getByText("Hello Sam.")).toBeTruthy();
    const lee = { name: "Lee", address: "lee@pier4.example" };
    ipc.openMail.mockResolvedValue(opened(row(2), { cc: [lee] }));
    fireEvent.click(list().getByRole("button", { name: /Subject 2/ }));
    await act(async () => {});
    // Another mail: the answer waits in the list.
    expect(screen.queryByRole("region", { name: "Reply" })).toBeNull();
    expect(screen.getByRole("button", { name: "Reply to all" })).toBeTruthy();
  });

  it("starts a new mail from the inbox that is looked at", async () => {
    ipc.startMailDraft.mockImplementation(async () => draftOf({ kind: "new", about: null }));
    await show();
    fireEvent.click(boxes().getByRole("button", { name: new RegExp(`^${WORK}`) }));
    await act(async () => {});
    await press("New mail");
    expect(ipc.startMailDraft).toHaveBeenCalledWith({
      kind: "new",
      about: undefined,
      sourceId: `mail:${WORK}`,
    });
    expect(screen.queryByText("Pick a mail to read it.")).toBeNull();
  });

  it("lists what isn't sent, and goes on with one over the mail it is about", async () => {
    ipc.mailDrafts.mockResolvedValue([
      draftOf({ text: "Yes" }),
      draftOf({ id: 8, about: null, subject: "The boat", state: "unsure" }),
    ]);
    await show();
    await press("Not sent (2), check 1");
    await press(/Re: Subject 1/);
    expect(ipc.openMail).toHaveBeenCalledWith(1);
    expect((screen.getByLabelText("Your text") as HTMLTextAreaElement).value).toBe("Yes");
    expect(screen.getByText("Hello Sam.")).toBeTruthy();
    await press("Not sent (2), check 1");
    await press(/The boat/);
    expect(screen.getByText(/may have been sent. Look in Sent/)).toBeTruthy();
  });
});

describe("the lists PM makes", () => {
  const lists = () => within(screen.getByRole("list", { name: "Lists PM makes" }));

  it("say how much is in them, and hide one by one", async () => {
    await show();
    expect(
      lists()
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual(["Waiting on you1 mails", "Waiting on others2 mails", "Newsletters3 unread"]);
    fireEvent.click(lists().getByRole("button", { name: /^Newsletters/ }));
    await act(async () => {});
    expect(ipc.listMail).toHaveBeenLastCalledWith(
      expect.objectContaining({ scope: { kind: "newsletters" } }),
    );
    // Hidden while it is open: back to All inboxes.
    fireEvent.contextMenu(lists().getByRole("button", { name: /^Newsletters/ }));
    await press("Hide Newsletters", "menuitem");
    expect(lists().queryByRole("button", { name: /^Newsletters/ })).toBeNull();
    expect(ipc.listMail).toHaveBeenLastCalledWith(
      expect.objectContaining({ scope: { kind: "inboxes" } }),
    );
    for (const name of ["Waiting on you", "Waiting on others"]) {
      fireEvent.contextMenu(lists().getByRole("button", { name: new RegExp(name) }));
      await press(`Hide ${name}`, "menuitem");
    }
    expect(screen.queryByRole("list", { name: "Lists PM makes" })).toBeNull();
  });

  it("let go of a mail nobody waits in, and take it back", async () => {
    await show();
    await act(async () => fireEvent.click(list().getByRole("button", { name: /Subject 1/ })));
    // Only where the mail stands in such a list.
    expect(screen.queryByRole("button", { name: "Not waiting" })).toBeNull();
    fireEvent.click(lists().getByRole("button", { name: /Waiting on you/ }));
    await act(async () => {});
    expect(ipc.listMail).toHaveBeenLastCalledWith(
      expect.objectContaining({ scope: { kind: "waiting", list: "you" } }),
    );
    await act(async () => fireEvent.click(list().getByRole("button", { name: /Subject 1/ })));
    ipc.listMail.mockResolvedValue({ rows: [row(2)], next: null });
    await press("Not waiting");
    expect(ipc.putMailWaiting).toHaveBeenCalledWith(1, false);
    // On to the next one.
    expect(ipc.openMail).toHaveBeenLastCalledWith(2);
    expect(list().queryByRole("button", { name: /Subject 1/ })).toBeNull();
    fireEvent.keyDown(window, { key: "z", ctrlKey: true });
    await act(async () => {});
    expect(ipc.putMailWaiting).toHaveBeenLastCalledWith(1, true);
    expect(screen.queryByText(/Off the list/)).toBeNull();
  });

  it("say so when nobody waits, but not while PM still finds out", async () => {
    ipc.listMail.mockResolvedValue({ rows: [], next: null });
    await show();
    fireEvent.click(lists().getByRole("button", { name: /Waiting on others/ }));
    await act(async () => {});
    expect(screen.getByText("You wait for nobody.")).toBeTruthy();
    ipc.mailLists.mockResolvedValue({ you: 0, others: 0, newsletters: 0, tags: [], coming: true });
    vi.useFakeTimers();
    mail.changed();
    await act(async () => vi.advanceTimersByTimeAsync(400));
    vi.useRealTimers();
    expect(screen.getByText(/Nothing here yet/)).toBeTruthy();
  });

  it("name whom a mail of the person's own went to", async () => {
    const to = [
      { name: "Ann Hale", address: "ann@pier4.example" },
      { name: "", address: "events@pier4.example" },
    ];
    ipc.listMail.mockResolvedValue({ rows: [row(1, { to })], next: null });
    await show();
    expect(list().getByRole("button", { name: /Subject 1/ }).textContent).toContain(
      "To Ann Hale, events@pier4.example",
    );
  });
});

describe("tags", () => {
  // The panel watches its own size, which jsdom can't.
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  const boat = { id: 5, name: "Boat" };
  const bills = { id: 6, name: "Bills" };
  const withTags = (...tags: (typeof boat)[]) =>
    ipc.mailLists.mockResolvedValue({
      you: 0,
      others: 0,
      newsletters: 0,
      tags: tags.map((t) => ({ ...t, mails: 2, unread: 1 })),
      coming: false,
    });
  const column = () => within(screen.getByRole("list", { name: "Tags" }));
  const openFirst = () =>
    act(async () => void fireEvent.click(list().getByRole("button", { name: /Subject 1/ })));

  it("go on a mail and off again, and new ones are made while typing", async () => {
    withTags(bills, boat);
    ipc.listMail.mockResolvedValue({ rows: [row(1, { tags: [boat] })], next: null });
    ipc.openMail.mockResolvedValue(opened(row(1, { tags: [boat] })));
    await show();
    expect(list().getByRole("button", { name: /Subject 1/ }).textContent).toContain("Tags: Boat");
    await openFirst();
    await press("Tags");
    const field = screen.getByRole("combobox", { name: "Find or name a tag" });
    const option = (name: string) => screen.getByRole("option", { name });
    expect(option("Boat").getAttribute("aria-checked")).toBe("true");
    expect(option("Bills").getAttribute("aria-checked")).toBe("false");
    fireEvent.change(field, { target: { value: "bi" } });
    fireEvent.keyDown(field, { key: "Enter" });
    await act(async () => {});
    expect(ipc.putMailTag).toHaveBeenLastCalledWith([1], 6, true);
    // The panel stays for the next one.
    expect(option("Bills").getAttribute("aria-checked")).toBe("true");
    fireEvent.change(field, { target: { value: "Winter" } });
    fireEvent.keyDown(field, { key: "Enter" });
    await act(async () => {});
    expect(ipc.makeMailTag).toHaveBeenCalledWith("Winter");
    expect(ipc.putMailTag).toHaveBeenLastCalledWith([1], 9, true);
    await press("Take the tag Boat off");
    expect(ipc.putMailTag).toHaveBeenLastCalledWith([1], 5, false);
    expect(list().getByRole("button", { name: /Subject 1/ }).textContent).toContain(
      "Tags: Bills, Winter",
    );
  });

  it("are back as they were when PM can't keep the change", async () => {
    withTags(boat);
    ipc.openMail.mockResolvedValue(opened(row(1, { tags: [boat] })));
    await show();
    await openFirst();
    ipc.putMailTag.mockRejectedValueOnce("The vault is locked.");
    await press("Take the tag Boat off");
    expect(screen.getByText("The vault is locked.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Take the tag Boat off" })).toBeTruthy();
  });

  it("are put back by Undo, and by Ctrl+Z press by press", async () => {
    withTags(bills, boat);
    ipc.listMail.mockResolvedValue({ rows: [row(1, { tags: [boat] })], next: null });
    ipc.openMail.mockResolvedValue(opened(row(1, { tags: [boat] })));
    await show();
    await openFirst();
    await press("Take the tag Boat off");
    expect(screen.getByText("Took Boat off.")).toBeTruthy();
    await press("Undo");
    expect(ipc.putMailTag).toHaveBeenLastCalledWith([1], 5, true);
    expect(screen.getByRole("button", { name: "Take the tag Boat off" })).toBeTruthy();
    expect(screen.queryByText("Took Boat off.")).toBeNull();

    await press("Tags");
    fireEvent.click(screen.getByRole("option", { name: "Bills" }));
    await act(async () => {});
    expect(screen.getByText("Tagged Bills.")).toBeTruthy();
    fireEvent.click(screen.getByRole("option", { name: "Boat" }));
    await act(async () => {});
    ipc.putMailTag.mockClear();
    for (let i = 0; i < 3; i++) {
      fireEvent.keyDown(document.body, { key: "z", ctrlKey: true });
      await act(async () => {});
    }
    expect(ipc.putMailTag.mock.calls).toEqual([
      [[1], 5, true],
      [[1], 6, false],
    ]);
  });

  it("can be put back again when Undo didn't work", async () => {
    withTags(boat);
    ipc.openMail.mockResolvedValue(opened(row(1, { tags: [boat] })));
    await show();
    await openFirst();
    await press("Take the tag Boat off");
    ipc.putMailTag.mockRejectedValueOnce("The vault is locked.");
    await press("Undo");
    expect(screen.getByText("The vault is locked.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Take the tag Boat off" })).toBeNull();
    await press("Undo");
    expect(screen.getByRole("button", { name: "Take the tag Boat off" })).toBeTruthy();
  });

  it("stand in the first column, where one is opened, renamed and deleted", async () => {
    withTags(bills, boat);
    await show();
    fireEvent.click(column().getByRole("button", { name: /^Boat/ }));
    await act(async () => {});
    expect(ipc.listMail).toHaveBeenLastCalledWith(
      expect.objectContaining({ scope: { kind: "tag", id: 5 } }),
    );
    fireEvent.contextMenu(column().getByRole("button", { name: /^Boat/ }));
    await press("Rename", "menuitem");
    const field = screen.getByRole("textbox", { name: "New name for Boat" });
    fireEvent.change(field, { target: { value: "Ship" } });
    withTags(bills, { id: 5, name: "Ship" });
    fireEvent.keyDown(field, { key: "Enter" });
    await act(async () => {});
    expect(ipc.renameMailTag).toHaveBeenCalledExactlyOnceWith(5, "Ship");
    fireEvent.contextMenu(column().getByRole("button", { name: /^Ship/ }));
    await press("Delete the tag…", "menuitem");
    expect(ipc.deleteMailTag).not.toHaveBeenCalled();
    withTags(bills);
    await press("Delete the tag");
    expect(ipc.deleteMailTag).toHaveBeenCalledWith(5);
    // It was open: back to All inboxes.
    expect(ipc.listMail).toHaveBeenLastCalledWith(
      expect.objectContaining({ scope: { kind: "inboxes" } }),
    );
  });

  it("aren't there before the first one, nor when hidden", async () => {
    withTags();
    const view = await show();
    expect(screen.queryByRole("list", { name: "Tags" })).toBeNull();
    view.unmount();
    withTags(boat);
    await show();
    fireEvent.contextMenu(column().getByRole("button", { name: /^Boat/ }));
    await press("Hide Boat (tag)", "menuitem");
    expect(screen.queryByRole("list", { name: "Tags" })).toBeNull();
  });
});

describe("tidying up a large inbox", () => {
  const move = {
    id: 5,
    source_id: `mail:${SAM}`,
    who: "at:shop.example",
    name: "Corner Shop",
    folder: 2,
    state: "moving",
    mails: 480,
    moved: 120,
    to_go: 360,
    trouble: null,
  };

  it("is offered where PM may file, and says over the list how far it is", async () => {
    await show();
    await press("Tidy up");
    expect(ipc.mailTidyPiles).toHaveBeenCalledWith(`mail:${SAM}`, 14);
    await press("Close");
    expect(screen.queryByRole("progressbar", { name: "Tidying up" })).toBeNull();
    ipc.mailTidyMoves.mockResolvedValue([move]);
    ipc.mailOverview.mockResolvedValue([account(SAM, 1), account(WORK, 11)]);
    act(() => mail.changed());
    const words = "Corner Shop: 120 of 480 moved to Travel";
    const bar = await screen.findByRole("progressbar", { name: "Tidying up" });
    expect(bar.getAttribute("aria-valuetext")).toBe(words);
    await press(words);
    expect(screen.getByRole("dialog", { name: "Tidy up" })).toBeTruthy();
    cleanup();
    ipc.mailOverview.mockResolvedValue([{ ...account(SAM, 1), can_file: false }]);
    await show();
    expect(screen.queryByRole("button", { name: "Tidy up" })).toBeNull();
  });

  it("hands a finished move on to a new rule", async () => {
    ipc.mailTidyMoves.mockResolvedValue([{ ...move, state: "done", moved: 480, to_go: 0 }]);
    await show();
    await press("Tidy up");
    await press("Do this with new mail too");
    const rule = within(screen.getByRole("dialog", { name: "New rule" }));
    expect(rule.getByRole<HTMLInputElement>("textbox", { name: "From" }).value).toBe(
      "shop.example",
    );
    expect(rule.getByRole("button", { name: /Travel/ })).toBeTruthy();
  });
});

describe("the assistant's help", () => {
  const TOM = { name: "Tom Reyes", address: "tom@pier4.example" };
  const LEE = { name: "Tom Lee", address: "lee@pier4.example" };
  const draft = (over: Partial<MailDraft> = {}): MailDraft => ({
    id: 5,
    source_id: `mail:${SAM}`,
    kind: "new",
    about: null,
    from_name: "",
    to: [],
    cc: [],
    bcc: [],
    subject: "",
    text: "",
    quote: null,
    state: "draft",
    said: null,
    came_from: null,
    files: [],
    files_left: 0,
    changed_at: "2026-12-30T10:00:00Z",
    ...over,
  });
  const allowed = [SAM, WORK].map((a, at) => ({ ...account(a, at * 10 + 1), assistant: true }));

  beforeEach(() => {
    ipc.assistantState.mockResolvedValue({ on: true, contacts: true, small: "ask" });
    ipc.mailOverview.mockResolvedValue(allowed);
    ipc.startMailDraft.mockImplementation(async (o: { kind: "new"; about?: number }) =>
      draft({ kind: o.kind, about: o.about ?? null, to: o.about ? [TOM] : [] }),
    );
    ipc.saveMailDraft.mockImplementation((async (id: number, e: MailDraftEdit) =>
      draft({ id, ...e })) as never);
    ipc.helpWriteMail.mockResolvedValue({
      text: "Thursday works.",
      subject: null,
      told: [],
      unsaid: [],
      missing: null,
    });
  });
  const written = async () => {
    await act(async () => void (await new Promise((r) => setTimeout(r, 20))));
    return (screen.getByLabelText("Your text") as HTMLTextAreaElement).value;
  };

  it("asks once for each account, one at a time, and only with the assistant on", async () => {
    ipc.mailOverview.mockResolvedValue([account(SAM, 1), account(WORK, 11)]);
    const view = await show();
    expect(screen.getAllByText(/May the assistant read the mail of/)).toHaveLength(1);
    await press("Don’t allow");
    expect(ipc.letAssistantReadMail).toHaveBeenCalledWith(`mail:${SAM}`, false);
    ipc.mailOverview.mockResolvedValue([
      { ...account(SAM, 1), assistant: false },
      account(WORK, 11),
    ]);
    act(() => mail.changed());
    await screen.findByText(/May the assistant read the mail of studio@me.com/);
    view.unmount();
    ipc.assistantState.mockResolvedValue({ on: false, contacts: true, small: "ask" });
    await show();
    expect(screen.queryByText(/May the assistant/)).toBeNull();
  });

  it("answers the mail a line from the Focus box means", async () => {
    ipc.mailForWords.mockResolvedValue({ about: 1, to: [], pick: [] });
    await show("reply to Tom that Thursday works");
    expect(ipc.openMail).toHaveBeenCalledWith(1);
    expect(ipc.startMailDraft).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "reply", about: 1 }),
    );
    expect(await written()).toBe("Thursday works.");
    expect(ipc.helpWriteMail).toHaveBeenCalledTimes(1);
    expect(ipc.helpWriteMail).toHaveBeenCalledWith(5, "reply to Tom that Thursday works");
    expect(onAsked).toHaveBeenCalled();
  });

  it("opens the mail a link leads to, once", async () => {
    await show(null, 2);
    expect(ipc.openMail).toHaveBeenCalledTimes(1);
    expect(ipc.openMail).toHaveBeenCalledWith(2);
    expect(onShown).toHaveBeenCalledTimes(1);
  });

  it("opens the list a link leads to, once", async () => {
    await show(null, "others");
    expect(ipc.listMail).toHaveBeenLastCalledWith(
      expect.objectContaining({ scope: { kind: "waiting", list: "others" } }),
    );
    expect(onShown).toHaveBeenCalledTimes(1);
    cleanup();
    await show(null, "new");
    expect(ipc.listMail).toHaveBeenLastCalledWith(
      expect.objectContaining({ scope: { kind: "inboxes" } }),
    );
  });

  it("begins a mail to whom the line means, or asks which of them", async () => {
    ipc.mailForWords.mockResolvedValue({ about: null, to: [], pick: [TOM, LEE] });
    await show("email Tom that Thursday works");
    expect(ipc.startMailDraft).not.toHaveBeenCalled();
    await press("Tom Lee <lee@pier4.example>");
    expect(ipc.saveMailDraft).toHaveBeenCalledWith(5, expect.objectContaining({ to: [LEE] }));
    expect(await written()).toBe("Thursday works.");
    expect(screen.queryByRole("group", { name: "Who do you mean?" })).toBeNull();
  });
});
