// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ipc = vi.hoisted(() => ({
  mailRules: vi.fn(),
  mailRuleFromWords: vi.fn(),
  mailRuleWouldCatch: vi.fn(),
  mailRulesThere: vi.fn(),
  linkGoogleMail: vi.fn(async () => "sam@example.org"),
  linkOutlookMail: vi.fn(async () => "sam@example.org"),
  saveMailRule: vi.fn(),
  turnMailRule: vi.fn(async () => {}),
  deleteMailRule: vi.fn(async () => {}),
  makeMailFolder: vi.fn(async () => 77),
  makeMailTag: vi.fn(async (name: string) => ({ id: 88, name })),
}));
vi.mock("../../lib/ipc", () => ipc);

import type { MailAccount, MailFolder, MailRule, MailRow, MailRuleWords } from "../../lib/types";
import { MailRules } from "./MailRules";

const folder = (id: number, name: string, role: MailFolder["role"] = "other"): MailFolder => ({
  id,
  name,
  role,
  unread: 0,
  coming: false,
});

const account = (over: Partial<MailAccount> = {}): MailAccount => ({
  source_id: "gmail:sam@example.org",
  provider: "gmail",
  owner: "sam@example.org",
  address: "sam@example.org",
  folders: [
    folder(1, "Inbox", "inbox"),
    folder(2, "All mail", "all"),
    folder(3, "Home/Receipts"),
    folder(4, "Trips"),
  ],
  last_synced_at: "2026-12-30T09:00:00Z",
  needs_reconnect: false,
  can_file: true,
  can_mark: true,
  can_send: false,
  can_rule: true,
  assistant: null,
  live: { reading: false, more: false, offline: false, error: null },
  ...over,
});

const words = (over: Partial<MailRuleWords> = {}): MailRuleWords => ({
  from: [],
  to: [],
  subject: [],
  files: false,
  newsletters: false,
  folder: "",
  archive: false,
  read: false,
  tag: "",
  left_out: "",
  ...over,
});

const rule = (over: Partial<MailRule> = {}): MailRule => ({
  id: 5,
  source_id: "gmail:sam@example.org",
  said: "Put receipts in Receipts",
  when: { from: [], to: [], subject: ["receipt", "invoice"], files: false, newsletters: false },
  does: { folder: 3, read: true, tag: null },
  at_provider: false,
  on: true,
  caught: 12,
  last_at: "2026-12-29T09:00:00Z",
  trouble: null,
  lost: false,
  ...over,
});

const mail = (id: number): MailRow => ({
  id,
  source_id: "gmail:sam@example.org",
  folder: "Inbox",
  labels: [],
  tags: [],
  from: { name: "Corner Shop", address: "orders@corner-shop.example" },
  to: [],
  subject: `Receipt ${id}`,
  snippet: "",
  received_at: "2026-12-29T08:00:00Z",
  unread: true,
  flagged: false,
  answered: false,
  files: 0,
});

const seen = { onClose: vi.fn(), onChanged: vi.fn(), onDid: vi.fn() };
const show = async (accounts = [account()], tags = [{ id: 9, name: "Shop" }]) => {
  render(<MailRules accounts={accounts} tags={tags} {...seen} />);
  await act(async () => {});
};
const press = (name: string | RegExp) =>
  act(async () => void fireEvent.click(screen.getByRole("button", { name })));
const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
/** The moment after a change in which nothing is asked. */
const settle = () => act(async () => void (await vi.advanceTimersByTimeAsync(300)));

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  ipc.mailRules.mockResolvedValue([]);
  ipc.mailRulesThere.mockResolvedValue([]);
  ipc.mailRuleWouldCatch.mockResolvedValue({ count: 0, inbox: 0, some: [] });
  ipc.saveMailRule.mockResolvedValue({ id: 5, filed: null });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("a new rule", () => {
  it("is filled in from the person's words, and shows what it would have caught before the yes", async () => {
    ipc.mailRuleFromWords.mockResolvedValue(
      words({ subject: ["receipt", "invoice"], folder: "receipts", read: true }),
    );
    ipc.mailRuleWouldCatch.mockResolvedValue({ count: 12, inbox: 2, some: [mail(1), mail(2)] });
    await show();
    await press("New rule");
    expect(screen.getByRole("button", { name: "Make the rule" })).toHaveProperty("disabled", true);
    type("In your own words", "Put receipts in Receipts and mark them as read");
    await press("Fill in the rule");
    expect(ipc.mailRuleFromWords).toHaveBeenCalledExactlyOnceWith(
      "Put receipts in Receipts and mark them as read",
    );
    await settle();
    expect(screen.getByLabelText("Subject has")).toHaveProperty("value", "receipt, invoice");
    // The folder is found by the last part of its name.
    expect(screen.getByRole("button", { name: "Folder: Home/Receipts" })).toBeTruthy();
    expect(screen.getByRole("status").textContent).toContain("12 of your mails");
    expect(screen.getByText("Receipt 1")).toBeTruthy();
    expect(ipc.saveMailRule).not.toHaveBeenCalled();

    await press("Make the rule");
    expect(ipc.saveMailRule).toHaveBeenCalledExactlyOnceWith(
      null,
      {
        source_id: "gmail:sam@example.org",
        said: "Put receipts in Receipts and mark them as read",
        when: {
          from: [],
          to: [],
          subject: ["receipt", "invoice"],
          files: false,
          newsletters: false,
        },
        does: { folder: 3, read: true, tag: null },
        at_provider: true,
      },
      false,
    );
    // Back at the list.
    expect(screen.getByRole("button", { name: "New rule" })).toBeTruthy();
  });

  it("makes the folder and the tag it names only once it is kept", async () => {
    ipc.mailRuleFromWords.mockResolvedValue(
      words({ from: ["pier 4"], folder: "Boat", tag: "Winter" }),
    );
    await show();
    await press("New rule");
    type("In your own words", "Pier 4 goes to Boat, tag it Winter");
    await press("Fill in the rule");
    expect(screen.getByRole("button", { name: "Folder: Boat" }).textContent).toBe(
      "New folder Boat",
    );
    expect(ipc.makeMailFolder).not.toHaveBeenCalled();
    await press("Make the rule");
    expect(ipc.makeMailFolder).toHaveBeenCalledExactlyOnceWith("gmail:sam@example.org", "Boat");
    expect(ipc.makeMailTag).toHaveBeenCalledExactlyOnceWith("Winter");
    expect(ipc.saveMailRule.mock.calls[0][1].does).toEqual({ folder: 77, read: false, tag: 88 });
  });

  it("can be filled in by hand, and do its work on what is in the inbox at once", async () => {
    ipc.mailRuleWouldCatch.mockResolvedValue({ count: 3, inbox: 2, some: [mail(1)] });
    const filed = { press: 7, moved: [1, 2], missing: 0, stopped: null };
    ipc.saveMailRule.mockResolvedValue({ id: 5, filed });
    await show();
    await press("New rule");
    type("From", "Corner Shop, , shop.example");
    fireEvent.change(screen.getByLabelText("Where it goes"), { target: { value: "archive" } });
    await settle();
    expect(ipc.mailRuleWouldCatch).toHaveBeenLastCalledWith(
      "gmail:sam@example.org",
      expect.objectContaining({ from: ["Corner Shop", "shop.example"] }),
      true,
    );
    fireEvent.click(screen.getByLabelText("Do it with the 2 in the inbox now"));
    await press("Make the rule");
    expect(ipc.saveMailRule.mock.calls[0][1].does.folder).toBe(2);
    expect(ipc.saveMailRule.mock.calls[0][2]).toBe(true);
    expect(seen.onDid).toHaveBeenCalledExactlyOnceWith(filed, null, true);
    expect(seen.onClose).toHaveBeenCalled();
  });

  it("says what the rule can't do, and what went wrong", async () => {
    ipc.mailRuleFromWords.mockResolvedValueOnce(
      words({ newsletters: true, archive: true, left_out: "Deleting them after a week." }),
    );
    await show();
    await press("New rule");
    type("In your own words", "Archive newsletters and delete them after a week");
    await press("Fill in the rule");
    expect(screen.getByText(/Deleting them after a week/)).toBeTruthy();
    ipc.mailRuleFromWords.mockRejectedValueOnce("No AI provider is set up.");
    await press("Fill in the rule");
    expect(screen.getByText("No AI provider is set up.")).toBeTruthy();
    // By hand it goes on without one.
    ipc.saveMailRule.mockRejectedValueOnce("There are too many rules.");
    await press("Make the rule");
    expect(screen.getByText("There are too many rules.")).toBeTruthy();
    expect(screen.getByLabelText("Newsletters")).toHaveProperty("checked", true);
  });

  it("keeps the folder's name when it is made for another account", async () => {
    ipc.mailRuleFromWords.mockResolvedValue(words({ from: ["pier 4"], folder: "Trips" }));
    const other = account({
      source_id: "icloudmail:ann@example.org",
      provider: "icloud",
      address: "ann@example.org",
      folders: [folder(21, "Inbox", "inbox"), folder(24, "Trips")],
    });
    await show([account(), other]);
    await press("New rule");
    type("In your own words", "Pier 4 goes to Trips");
    await press("Fill in the rule");
    fireEvent.change(screen.getByLabelText("For mail to"), {
      target: { value: "icloudmail:ann@example.org" },
    });
    await press("Make the rule");
    const kept = ipc.saveMailRule.mock.calls[0][1];
    expect([kept.source_id, kept.does.folder]).toEqual(["icloudmail:ann@example.org", 24]);
    // iCloud has no rules PM can make.
    expect(kept.at_provider).toBe(false);
  });

  it("asks Google once before the first rule that runs in Gmail", async () => {
    await show([account({ can_rule: false, can_file: false })]);
    await press("New rule");
    type("Subject has", "receipt");
    fireEvent.click(screen.getByLabelText("Mark as read"));
    expect(screen.getByText("Google asks you to allow it once.")).toBeTruthy();
    ipc.linkGoogleMail.mockRejectedValueOnce("Google didn't give PM permission.");
    await press("Make the rule");
    expect(screen.getByText("Google didn't give PM permission.")).toBeTruthy();
    expect(ipc.saveMailRule).not.toHaveBeenCalled();
    await press("Make the rule");
    expect(ipc.linkGoogleMail).toHaveBeenLastCalledWith({
      reconnect: "sam@example.org",
      rules: true,
    });
    expect(ipc.saveMailRule.mock.calls[0][1].at_provider).toBe(true);
  });

  it("can be told to run in PM, which needs no permission", async () => {
    await show([account({ can_rule: false })]);
    await press("New rule");
    type("Subject has", "receipt");
    fireEvent.click(screen.getByLabelText("Mark as read"));
    fireEvent.change(screen.getByLabelText("Where it runs"), { target: { value: "pm" } });
    expect(screen.queryByText(/asks you to allow it/)).toBeNull();
    await press("Make the rule");
    expect(ipc.linkGoogleMail).not.toHaveBeenCalled();
    expect(ipc.saveMailRule.mock.calls[0][1].at_provider).toBe(false);
  });

  it("runs in PM, and says why, when its provider can't run it", async () => {
    await show();
    await press("New rule");
    fireEvent.click(screen.getByLabelText("Newsletters"));
    expect(screen.getByText(/don’t know newsletters/)).toBeTruthy();
    fireEvent.click(screen.getByLabelText("Newsletters"));
    expect(screen.queryByText(/don’t know newsletters/)).toBeNull();
    type("From", "pier 4");
    fireEvent.change(screen.getByLabelText("Tag"), { target: { value: "9" } });
    expect(screen.getByText(/Tags are PM’s own/)).toBeTruthy();
    await press("Make the rule");
    expect(ipc.saveMailRule.mock.calls[0][1].at_provider).toBe(false);
  });

  it("moves Outlook's mail only where Outlook does it, until filing is on", async () => {
    ipc.mailRuleFromWords.mockResolvedValue(
      words({ from: ["pier 4"], folder: "Boat", read: true }),
    );
    ipc.mailRuleWouldCatch.mockResolvedValue({ count: 3, inbox: 2, some: [mail(1)] });
    await show([account({ provider: "outlook", can_file: false, can_rule: false })]);
    await press("New rule");
    type("In your own words", "Pier 4 goes to Boat");
    await press("Fill in the rule");
    await settle();
    // PM can't make a folder there, and can't move what is in the inbox.
    expect(screen.getByText(/There is no folder called Boat/)).toBeTruthy();
    expect(screen.queryByLabelText(/in the inbox now/)).toBeNull();
    fireEvent.change(screen.getByLabelText("Where it goes"), { target: { value: "inbox" } });
    await press("Make the rule");
    expect(ipc.linkOutlookMail).toHaveBeenCalledExactlyOnceWith({
      reconnect: "sam@example.org",
      rules: true,
    });
    expect(ipc.saveMailRule.mock.calls[0][1]).toMatchObject({
      does: { folder: null, read: true, tag: null },
      at_provider: true,
    });
    await press("New rule");
    fireEvent.change(screen.getByLabelText("Tag"), { target: { value: "9" } });
    expect(screen.getByText(/turn on filing for it first/)).toBeTruthy();
    expect(screen.getByLabelText("Mark as read")).toHaveProperty("disabled", true);
  });
});

describe("the list of rules", () => {
  it("says what each does, and switches, changes and deletes them", async () => {
    ipc.mailRules.mockResolvedValue([rule()]);
    await show();
    const one = within(screen.getByRole("listitem"));
    expect(one.getByText("With receipt or invoice in the subject")).toBeTruthy();
    expect(one.getByText("Goes to Home/Receipts, marked as read")).toBeTruthy();
    expect(one.getByText(/^Runs in PM · 12 so far, last /)).toBeTruthy();
    await act(async () => void fireEvent.click(one.getByRole("switch")));
    expect(ipc.turnMailRule).toHaveBeenCalledExactlyOnceWith(5, false);
    await press("Change");
    expect(screen.getByLabelText("Subject has")).toHaveProperty("value", "receipt, invoice");
    type("Subject has", "receipt");
    await press("Keep the change");
    expect(ipc.saveMailRule.mock.calls[0][0]).toBe(5);
    await press("Delete");
    expect(ipc.deleteMailRule).not.toHaveBeenCalled();
    await press("Delete it");
    expect(ipc.deleteMailRule).toHaveBeenCalledExactlyOnceWith(5);
  });

  it("says when a rule can't do its work", async () => {
    ipc.mailRules.mockResolvedValue([
      rule({ lost: true, does: { folder: null, read: false, tag: null } }),
      rule({ id: 6, trouble: "Apple's server doesn't answer." }),
    ]);
    await show();
    expect(screen.getByText(/Its folder or tag is gone/)).toBeTruthy();
    expect(screen.getByText("Apple's server doesn't answer.")).toBeTruthy();
  });

  it("says where each runs, and shows the ones that were made there without PM", async () => {
    ipc.mailRules.mockResolvedValue([rule({ at_provider: true, caught: 0, last_at: null })]);
    ipc.mailRulesThere.mockResolvedValue([
      { id: "f1", name: "", which: "From pier 4", what: "Labelled Boat", on: true },
    ]);
    const other = account({ source_id: "gmail:b", address: "b@example.org", can_rule: false });
    await show([account(), other]);
    expect(screen.getByText("Runs in Gmail · sam@example.org")).toBeTruthy();
    const there = within(screen.getByRole("region", { name: /Made in Gmail/ }));
    expect(there.getByText(/From pier 4\. Labelled Boat/)).toBeTruthy();
    expect(there.queryByRole("button")).toBeNull();
    // Nothing is asked of an account that wasn't allowed, and PM's own list is read again after.
    expect(ipc.mailRulesThere).toHaveBeenCalledExactlyOnceWith("gmail:sam@example.org");
    expect(ipc.mailRules).toHaveBeenCalledTimes(2);
  });

  it("says when a provider doesn't answer", async () => {
    ipc.mailRulesThere.mockRejectedValue("PM couldn't reach the mail server.");
    await show();
    expect(screen.getByText("PM couldn't reach the mail server.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "New rule" })).toBeTruthy();
  });
});
