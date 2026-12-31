// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Settings > Connectors > Apple (iCloud): the password step (cleared as it is sent, never kept), one
// block per Apple ID with the account menu working for Apple, its sending switch and the questions
// asked before anything is sent, and unlinking. Every command is a stub: no real account, no network.

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  AppleAccount,
  Calendar,
  CalendarAccount,
  ContactsAccount,
  ContactsSyncStatus,
  ContactsWaitingChanges,
  EditingStatus,
} from "../lib/types";

const ipc = vi.hoisted(() => ({
  contactsGoogleStatus: vi.fn(),
  contactsSyncStatus: vi.fn(),
  listContactsChangesToCheck: vi.fn(),
  icloudAccountsStatus: vi.fn(),
  linkIcloudAccount: vi.fn(),
  relinkIcloudAccount: vi.fn(),
  stopIcloudContacts: vi.fn(),
  unlinkIcloudAccount: vi.fn(),
  forgetIcloudContactsLinks: vi.fn(),
  switchIcloudContactsToCopyOnce: vi.fn(),
  syncIcloudContactsNow: vi.fn(),
  pauseContactsSyncing: vi.fn(),
  chooseContactsLists: vi.fn(),
  contactsWaitingChanges: vi.fn(),
  switchIcloudContactsSending: vi.fn(),
  calendarOverview: vi.fn(),
  turnOnIcloudCalendar: vi.fn(),
  mailOverview: vi.fn(),
  turnOnIcloudMail: vi.fn(),
  removeIcloudMail: vi.fn(),
  addIcloudContacts: vi.fn(),
  onCalendarSynced: vi.fn(),
  removeIcloudCalendars: vi.fn(),
  setIcloudCalendarEditing: vi.fn(),
  syncCalendar: vi.fn(),
  setCalendarSelected: vi.fn(),
  setCalendarQuiet: vi.fn(),
  setCalendarKind: vi.fn(),
}));
// What a pass that changed someone tells the page.
const people = vi.hoisted(() => ({ changed: () => {} }));
vi.mock("../lib/ipc", () => {
  const known: Record<string, unknown> = {
    ...ipc,
    onPeopleChanged: vi.fn(async (then: () => void) => {
      people.changed = then;
      return () => {};
    }),
    getPref: vi.fn(async () => null),
    setPref: vi.fn(async () => {}),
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

import {
  APPLE_PASSWORD_DELETED,
  APPLE_UNLINK_CONFIRM,
  applePasswordDeletedFor,
  appleUnlinkConfirm,
  consentShort,
  modeWords,
  turnOnSendingWords,
} from "../lib/contactsWords";
import { HELP } from "../lib/help";
import { CONNECTOR_ANCHORS } from "./settings/registry";
import { ThemeProvider } from "../theme";
import { AppleAccountConnection } from "./AppleAccountConnection";
import { ConnectorSummaryContext, type ConnectorSummary } from "./connectorSummary";

const ID = "ramit@example.org";
const PASSWORD = "abcd-efgh-ijkl-mnop";

const account = (over: Partial<ContactsAccount> = {}): ContactsAccount => ({
  provider: "icloud",
  email: ID,
  mode: "live",
  signed_in: true,
  needs_reconnect: false,
  sending: "off",
  links: 2,
  label_links: 0,
  paused_since: null,
  lists: { mode: "keep", copied: null },
  ...over,
});

const apple = (over: Partial<AppleAccount> = {}): AppleAccount => ({
  apple_id: ID,
  contacts: true,
  calendar: false,
  mail: false,
  has_password: true,
  needs_reconnect: false,
  ...over,
});

const status = (over: Partial<ContactsSyncStatus> = {}): ContactsSyncStatus => ({
  provider: "icloud",
  account: ID,
  mode: "live",
  last_synced_at: "2026-11-26T09:14:00Z",
  signed_out: false,
  changes_to_check: 0,
  skipped: 0,
  skipped_lists: 0,
  offline: false,
  backing_off: false,
  syncing: false,
  error: null,
  paused_since: null,
  ...over,
});

const waiting = (over: Partial<ContactsWaitingChanges> = {}): ContactsWaitingChanges => ({
  changes: 0,
  deletes: 0,
  labels_renamed: 0,
  labels_deleted: 0,
  lists_new: 0,
  ...over,
});

async function show(
  rows: AppleAccount[],
  accounts: ContactsAccount[],
  statuses: ContactsSyncStatus[] = [],
) {
  ipc.icloudAccountsStatus.mockResolvedValue(rows);
  ipc.contactsGoogleStatus.mockResolvedValue(accounts);
  ipc.contactsSyncStatus.mockResolvedValue(statuses);
  render(
    <ThemeProvider>
      <AppleAccountConnection />
    </ThemeProvider>,
  );
  await act(async () => {});
}

const press = async (name: string | RegExp, within_: HTMLElement = document.body) => {
  fireEvent.click(within(within_).getByRole("button", { name }));
  await act(async () => {});
};
const field = (label: string) => screen.getByLabelText(label) as HTMLInputElement;
const type = (label: string, value: string) =>
  fireEvent.change(field(label), { target: { value } });

beforeEach(() => {
  vi.clearAllMocks();
  ipc.listContactsChangesToCheck.mockResolvedValue([]);
  ipc.linkIcloudAccount.mockResolvedValue({ apple: apple(), contacts: account() });
  ipc.relinkIcloudAccount.mockResolvedValue({ apple: apple(), contacts: account() });
  const released = { password_deleted: true, kept_for_other_service: false };
  ipc.stopIcloudContacts.mockResolvedValue(released);
  ipc.unlinkIcloudAccount.mockResolvedValue(released);
  ipc.switchIcloudContactsToCopyOnce.mockResolvedValue(released);
  ipc.forgetIcloudContactsLinks.mockResolvedValue({
    release: released,
    forgotten: { people: 2, labels: 0 },
  });
  ipc.syncIcloudContactsNow.mockResolvedValue([]);
  ipc.pauseContactsSyncing.mockResolvedValue(account());
  ipc.chooseContactsLists.mockResolvedValue(account());
  ipc.contactsWaitingChanges.mockResolvedValue(waiting());
  ipc.switchIcloudContactsSending.mockResolvedValue(account({ sending: "on" }));
  ipc.calendarOverview.mockResolvedValue({ accounts: [], calendars: [], editing: {} });
  ipc.turnOnIcloudCalendar.mockResolvedValue({ outcome: "on", apple: apple({ calendar: true }) });
  ipc.addIcloudContacts.mockResolvedValue({
    outcome: "on",
    apple: apple({ calendar: true }),
    contacts: account(),
  });
  ipc.removeIcloudCalendars.mockResolvedValue({
    password_deleted: true,
    kept_for_other_service: false,
  });
  ipc.syncCalendar.mockResolvedValue(3);
  ipc.onCalendarSynced.mockImplementation(async () => () => {});
});
afterEach(cleanup);

describe("linking an Apple account", () => {
  it("sends the password once, in the chosen mode, and clears the field as it goes", async () => {
    let finish: (v: unknown) => void = () => {};
    ipc.linkIcloudAccount.mockReturnValue(new Promise((r) => (finish = r)));
    await show([], []);
    await press("Link an Apple account");
    fireEvent.click(screen.getByRole("checkbox", { name: "Mail" }));
    type("Apple Account email", ` ${ID} `);
    type("App-specific password", PASSWORD);
    fireEvent.click(screen.getByRole("radio", { name: /Keep in sync/ }));
    fireEvent.click(screen.getByRole("button", { name: "Link" }));
    await act(async () => {});
    expect(ipc.linkIcloudAccount).toHaveBeenCalledWith(ID, PASSWORD, "live", true, null);
    expect(field("App-specific password").value).toBe("");
    await act(async () => finish({ apple: apple(), contacts: account() }));
    expect(screen.queryByLabelText("App-specific password")).toBeNull();
    expect(
      screen.getByText(`Linked ${ID}. PM is reading its calendars and contacts now.`),
    ).toBeTruthy();
  });

  it("refuses an account whose contacts are linked, which would turn off sending them", async () => {
    await show([apple()], [account({ sending: "on" })]);
    await press("Link another Apple account");
    fireEvent.click(screen.getByRole("checkbox", { name: "Mail" }));
    type("Apple Account email", ID.toUpperCase());
    type("App-specific password", PASSWORD);
    await press("Link");
    expect(ipc.linkIcloudAccount).not.toHaveBeenCalled();
    expect(
      screen.getByText(`${ID} is already linked, so nothing changed. Type another Apple account.`),
    ).toBeTruthy();
  });

  it("keeps the step open with Apple's refusal, without the password", async () => {
    ipc.linkIcloudAccount.mockRejectedValue("Apple didn't accept that password.");
    await show([], []);
    await press("Link an Apple account");
    fireEvent.click(screen.getByRole("checkbox", { name: "Mail" }));
    type("Apple Account email", ID);
    type("App-specific password", PASSWORD);
    await press("Link");
    expect(screen.getByText("Apple didn't accept that password.")).toBeTruthy();
    expect(field("App-specific password").value).toBe("");
  });

  it("draws nothing from half a read", async () => {
    ipc.icloudAccountsStatus.mockReturnValue(new Promise(() => {}));
    ipc.contactsGoogleStatus.mockResolvedValue([account({ mode: "once", signed_in: false })]);
    ipc.contactsSyncStatus.mockResolvedValue([status({ mode: "once" })]);
    render(
      <ThemeProvider>
        <AppleAccountConnection />
      </ThemeProvider>,
    );
    await act(async () => {});
    // The Apple rows aren't in: no account, no "password deleted", no link button yet.
    expect(screen.queryByText(ID)).toBeNull();
    expect(screen.queryByText(APPLE_PASSWORD_DELETED)).toBeNull();
    expect(screen.queryByRole("button", { name: /Link an Apple account/ })).toBeNull();
  });

  it("takes focus into the step and gives it back when the step closes", async () => {
    await show([], []);
    await press("Link an Apple account");
    expect(screen.getByText("Link an Apple account", { selector: "span" })).toBeTruthy();
    expect(document.activeElement).toBe(field("Apple Account email"));
    await press("Cancel");
    // The button that opened it was replaced by the step, and is back.
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "Link an Apple account" }),
    );
  });

  it("says what the password can open and where to delete it, and links nothing until both fields are filled", async () => {
    await show([], []);
    await press("Link an Apple account");
    expect(screen.getByText(/passwords can.t be limited/)).toBeTruthy();
    expect(screen.getByText(/To cut PM off, delete the password/)).toBeTruthy();
    type("Apple Account email", ID);
    expect((screen.getByRole("button", { name: "Link" }) as HTMLButtonElement).disabled).toBe(true);
    await press("Cancel");
    expect(screen.queryByLabelText("App-specific password")).toBeNull();
  });
});

describe("a linked Apple account", () => {
  it("shows its mode, Sync now and its sending switch, off to begin with", async () => {
    await show([apple()], [account()], [status()]);
    const sending = screen.getByRole("switch", { name: "Send my PM changes to iCloud" });
    expect(sending.getAttribute("aria-checked")).toBe("false");
    expect(screen.getByText(consentShort("icloud"))).toBeTruthy();
    expect((screen.getByRole("radio", { name: /Keep in sync/ }) as HTMLInputElement).checked).toBe(
      true,
    );
    await press("Sync now");
    expect(ipc.syncIcloudContactsNow).toHaveBeenCalledWith(ID);
  });

  it("switches to Copy once, and says the password must be deleted at Apple", async () => {
    await show([apple()], [account()], [status()]);
    fireEvent.click(screen.getByRole("radio", { name: /Copy once/ }));
    await act(async () => {});
    expect(ipc.switchIcloudContactsToCopyOnce).toHaveBeenCalledWith(ID);
    expect(screen.getByText(applePasswordDeletedFor(ID))).toBeTruthy();
  });

  it("names the account whose password it deleted, and leaves another account's own line showing", async () => {
    const OTHER = "sam@example.org";
    const copied = account({ email: OTHER, mode: "once", signed_in: false });
    const statuses = [status(), status({ account: OTHER, mode: "once" })];
    await show([apple()], [account(), copied], statuses);
    expect(screen.getAllByText(APPLE_PASSWORD_DELETED)).toHaveLength(1);
    // Now the first is switched to Copy once, and its row goes with the password.
    ipc.icloudAccountsStatus.mockResolvedValue([]);
    ipc.contactsGoogleStatus.mockResolvedValue([
      account({ mode: "once", signed_in: false }),
      copied,
    ]);
    const mine = screen.getByText(ID).closest("li") as HTMLElement;
    fireEvent.click(within(mine).getByRole("radio", { name: /Copy once/ }));
    await act(async () => {});
    expect(screen.getByText(applePasswordDeletedFor(ID))).toBeTruthy();
    // Its own line isn't said twice; the other account's is where it was.
    expect(within(mine).queryByText(APPLE_PASSWORD_DELETED)).toBeNull();
    const others = screen.getByText(OTHER).closest("li") as HTMLElement;
    expect(within(others).getByText(APPLE_PASSWORD_DELETED)).toBeTruthy();
  });

  it("reconnects a refused password with the same Apple ID, keeping the mode", async () => {
    await show(
      [apple({ needs_reconnect: true })],
      [account({ signed_in: false, needs_reconnect: true })],
      [status({ signed_out: true })],
    );
    expect(screen.getByText(/Apple signed PM out of Contacts/)).toBeTruthy();
    await press("Reconnect");
    expect(screen.getByText("Reconnect your Apple account")).toBeTruthy();
    expect(field("Apple Account email").value).toBe(ID);
    expect(field("Apple Account email").readOnly).toBe(true);
    // The Apple ID is filled in: the password is the field to fill.
    expect(document.activeElement).toBe(field("App-specific password"));
    expect(screen.queryByRole("group", { name: /How should PM use/ })).toBeNull();
    type("App-specific password", PASSWORD);
    // The block's own button and the step's both say Reconnect.
    const both = screen.getAllByRole("button", { name: "Reconnect" });
    fireEvent.click(both[both.length - 1]);
    await act(async () => {});
    expect(ipc.relinkIcloudAccount).toHaveBeenCalledWith(ID, PASSWORD);
    expect(ipc.linkIcloudAccount).not.toHaveBeenCalled();
  });

  // The button that opened the step goes once the account reads as linked: focus can't stay on it.
  it.each([
    {
      opens: "Reconnect",
      from: account({ signed_in: false, needs_reconnect: true }),
      rows: [apple({ needs_reconnect: true })],
      sends: "Reconnect",
    },
    {
      opens: "Link again",
      from: account({ mode: null, signed_in: false }),
      rows: [],
      sends: "Link",
    },
  ])("leaves focus on the account's menu after $opens", async ({ opens, from, rows, sends }) => {
    await show(rows, [from], []);
    const button = screen.getByRole("button", { name: opens });
    button.focus();
    await press(opens);
    type("App-specific password", PASSWORD);
    ipc.icloudAccountsStatus.mockResolvedValue([apple()]);
    ipc.contactsGoogleStatus.mockResolvedValue([account()]);
    ipc.contactsSyncStatus.mockResolvedValue([status()]);
    const all = screen.getAllByRole("button", { name: sends });
    fireEvent.click(all[all.length - 1]);
    await act(async () => {});
    expect(button.isConnected).toBe(false);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: `Actions for ${ID}` }));
  });

  it("gives focus back to the account's menu when Copy again is cancelled", async () => {
    await show([], [account({ mode: "once", signed_in: false })], [status({ mode: "once" })]);
    await press(`Actions for ${ID}`);
    screen.getByRole("button", { name: "Copy again" }).focus();
    await press("Copy again");
    await press("Cancel");
    expect(document.activeElement).toBe(screen.getByRole("button", { name: `Actions for ${ID}` }));
  });

  it("asks for the password again to keep a copied account in sync", async () => {
    await show([], [account({ mode: "once", signed_in: false })], [status({ mode: "once" })]);
    expect(screen.getByText(APPLE_PASSWORD_DELETED)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Unlink this Apple account" })).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: /Keep in sync/ }));
    await act(async () => {});
    type("App-specific password", PASSWORD);
    await press("Link");
    expect(ipc.linkIcloudAccount).toHaveBeenCalledWith(ID, PASSWORD, "live", false, null);
  });

  it("stops, forgets and unlinks each after a question", async () => {
    await show([apple()], [account()], [status()]);
    await press(`Actions for ${ID}`);
    await press("Remove…");
    // Calendars aren't read yet, so the password simply goes.
    expect(screen.getByRole("dialog").textContent).toContain(
      "PM deletes its copy of the app-specific password; delete it at account.apple.com too.",
    );
    await press("Remove", screen.getByRole("dialog"));
    expect(ipc.stopIcloudContacts).toHaveBeenCalledWith(ID);

    await press(`Actions for ${ID}`);
    await press("Remove…");
    fireEvent.click(screen.getByRole("radio", { name: /Forget the links too/ }));
    expect(screen.getByRole("dialog").textContent).toContain("A delete still waiting is dropped.");
    await press("Remove", screen.getByRole("dialog"));
    expect(ipc.forgetIcloudContactsLinks).toHaveBeenCalledWith(ID);
    expect(screen.getByText(/PM forgot 2 links to iCloud contacts/)).toBeTruthy();

    await press("Unlink this Apple account");
    expect(ipc.unlinkIcloudAccount).not.toHaveBeenCalled();
    await press("Unlink", screen.getByRole("dialog"));
    expect(ipc.unlinkIcloudAccount).toHaveBeenCalledWith(ID);
    expect(screen.getByText(applePasswordDeletedFor(ID))).toBeTruthy();
    // The account's block goes with it: focus waits on the link button, not the page.
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: /Link (an|another) Apple account/ }),
    );
  });

  // Copy again opens the step in Copy once; choosing Keep in sync on the block after it is a new step
  // in Keep in sync, never the old one with its first choice kept.
  it("links in the mode chosen last, whichever control opened the step first", async () => {
    await show([], [account({ mode: "once", signed_in: false })], [status({ mode: "once" })]);
    await press(`Actions for ${ID}`);
    await press("Copy again");
    expect(screen.getByText(`Link ${ID} again`)).toBeTruthy();
    // The accounts' list (the step's numbered steps are a list too).
    const block = screen.getAllByRole("list")[0];
    fireEvent.click(within(block).getByRole("radio", { name: /Keep in sync/ }));
    await act(async () => {});
    type("App-specific password", PASSWORD);
    await press("Link");
    expect(ipc.linkIcloudAccount).toHaveBeenCalledWith(ID, PASSWORD, "live", false, null);
  });

  it("says a copy's password is gone only once the copy has a date", async () => {
    await show(
      [],
      [account({ mode: "once", signed_in: false })],
      [status({ mode: "once", last_synced_at: null })],
    );
    expect(screen.getByText("Not copied yet")).toBeTruthy();
    expect(screen.queryByText(APPLE_PASSWORD_DELETED)).toBeNull();
  });

  it("says a copy's password is gone only from rows read after the copy", async () => {
    await show([], [account({ mode: null, signed_in: false })], []);
    // A copy starts elsewhere: its account is read, and its row (with the password) isn't in yet.
    let rows: (list: AppleAccount[]) => void = () => {};
    ipc.icloudAccountsStatus.mockReturnValue(new Promise((r) => (rows = r)));
    ipc.contactsGoogleStatus.mockResolvedValue([account({ mode: "once" })]);
    ipc.contactsSyncStatus.mockResolvedValue([status({ mode: "once" })]);
    people.changed();
    await screen.findByText(/^Copied on/);
    expect(screen.queryByText(APPLE_PASSWORD_DELETED)).toBeNull();
    await act(async () => rows([]));
    expect(screen.getByText(APPLE_PASSWORD_DELETED)).toBeTruthy();
  });

  it("still shows the accounts and the link button when the Apple rows can't be read", async () => {
    ipc.icloudAccountsStatus.mockRejectedValue("The database is busy.");
    ipc.contactsGoogleStatus.mockResolvedValue([account({ mode: "once", signed_in: false })]);
    ipc.contactsSyncStatus.mockResolvedValue([status({ mode: "once" })]);
    render(
      <ThemeProvider>
        <AppleAccountConnection />
      </ThemeProvider>,
    );
    await act(async () => {});
    const failed = /PM couldn.t check your Apple accounts: The database is busy\./;
    expect(screen.getByText(failed)).toBeTruthy();
    expect(screen.getByText(ID)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Link another Apple account" })).toBeTruthy();
    // PM hasn't read whether it still holds the password.
    expect(screen.queryByText(APPLE_PASSWORD_DELETED)).toBeNull();

    // An action fails too; then a read works, which answers for the read's error and no other.
    ipc.stopIcloudContacts.mockRejectedValue("PM couldn't open the keychain.");
    await press(`Actions for ${ID}`);
    await press("Remove…");
    await press("Remove", screen.getByRole("dialog"));
    ipc.icloudAccountsStatus.mockResolvedValue([apple()]);
    ipc.contactsGoogleStatus.mockResolvedValue([account()]);
    people.changed();
    await screen.findByRole("button", { name: "Unlink this Apple account" });
    expect(screen.queryByText(failed)).toBeNull();
    expect(screen.getByText("PM couldn't open the keychain.")).toBeTruthy();
  });

  it("asks Apple only for its own step: another account's sync leaves the step's button alone", async () => {
    ipc.syncIcloudContactsNow.mockReturnValue(new Promise(() => {}));
    await show([apple()], [account()], [status()]);
    await press("Link another Apple account");
    await press("Sync now");
    expect(screen.getByRole("button", { name: "Link" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Asking Apple…" })).toBeNull();
  });

  it("leaves Google's accounts to Google's block", async () => {
    await show([], [account({ provider: "google", email: "me@example.com" })]);
    expect(screen.queryByText("me@example.com")).toBeNull();
    expect(screen.getByRole("button", { name: "Link an Apple account" })).toBeTruthy();
  });
});

describe("an Apple account's Sync switch and Lists choice", () => {
  it("pauses and resumes under its own provider, asking nothing", async () => {
    await show([apple()], [account()], [status()]);
    fireEvent.click(screen.getByRole("switch", { name: "Sync" }));
    await act(async () => {});
    expect(ipc.pauseContactsSyncing).toHaveBeenCalledWith("icloud", ID, true);
    cleanup();
    await show([apple()], [account({ paused_since: "2026-12-18T12:00:00Z" })], [status()]);
    fireEvent.click(screen.getByRole("switch", { name: "Sync" }));
    await act(async () => {});
    expect(ipc.pauseContactsSyncing).toHaveBeenLastCalledWith("icloud", ID, false, false);
    expect(ipc.contactsWaitingChanges).not.toHaveBeenCalled();
  });

  it("says labels go to iCloud while PM is sending, as Google's do", async () => {
    await show([apple()], [account({ sending: "on" })], [status()]);
    const group = screen.getByRole("group", { name: "Lists" });
    expect(group.textContent).toContain("While PM is sending, your labels go to iCloud too.");
    fireEvent.click(within(group).getByRole("radio", { name: /Copy the lists once/ }));
    await act(async () => {});
    expect(ipc.chooseContactsLists).toHaveBeenCalledWith("icloud", ID, "once", false);
  });
});

describe("an Apple account's sending switch", () => {
  const sendSwitch = () => screen.getByRole("switch", { name: "Send my PM changes to iCloud" });
  const flip = async () => {
    fireEvent.click(sendSwitch());
    await act(async () => {});
  };

  it("asks the first time even with nothing waiting, since Apple asks nothing itself", async () => {
    await show([apple()], [account()], [status()]);
    await flip();
    expect(ipc.contactsWaitingChanges).toHaveBeenCalledWith("icloud", ID);
    const dialog = screen.getByRole("dialog", { name: "Send your changes to iCloud?" });
    expect(dialog.textContent).toContain(turnOnSendingWords(ID));
    expect(ipc.switchIcloudContactsSending).not.toHaveBeenCalled();
    await press("Turn on", dialog);
    expect(ipc.switchIcloudContactsSending).toHaveBeenCalledWith(ID, true);
    expect(screen.getByText(`PM sends your changes to ${ID} now.`)).toBeTruthy();
  });

  it("says how many changes wait and how many new lists would be made", async () => {
    ipc.contactsWaitingChanges.mockResolvedValue(waiting({ changes: 4, lists_new: 2 }));
    await show([apple()], [account()], [status()]);
    await flip();
    const dialog = screen.getByRole("dialog", { name: "Send your waiting changes?" });
    expect(dialog.textContent).toContain(
      `4 people have changes PM hasn't sent to ${ID} yet. PM will also make 2 new lists in iCloud. Send them now?`,
    );
    await press("Cancel", dialog);
    expect(ipc.switchIcloudContactsSending).not.toHaveBeenCalled();
    await flip();
    await press("Send them now", screen.getByRole("dialog"));
    expect(ipc.switchIcloudContactsSending).toHaveBeenCalledWith(ID, true);
  });

  it("goes straight back on after being turned off, unless something waits", async () => {
    await show([apple()], [account({ sending: "paused" })], [status()]);
    await flip();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(ipc.switchIcloudContactsSending).toHaveBeenCalledWith(ID, true);
  });

  it("turns off at once", async () => {
    await show([apple()], [account({ sending: "on" })], [status()]);
    expect(sendSwitch().getAttribute("aria-checked")).toBe("true");
    await flip();
    expect(ipc.switchIcloudContactsSending).toHaveBeenCalledWith(ID, false);
    expect(ipc.contactsWaitingChanges).not.toHaveBeenCalled();
  });

  it("isn't turned on when PM can't count what waits", async () => {
    ipc.contactsWaitingChanges.mockRejectedValue("The database is busy.");
    await show([apple()], [account()], [status()]);
    await flip();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByText("The database is busy.")).toBeTruthy();
    expect(ipc.switchIcloudContactsSending).not.toHaveBeenCalled();
  });

  it("is not offered for a copy, and waits while Sync is paused", async () => {
    await show([apple()], [account({ mode: "once" })], [status({ mode: "once" })]);
    expect(screen.queryByRole("switch", { name: /Send my PM changes/ })).toBeNull();
    cleanup();
    await show([apple()], [account({ paused_since: "2026-12-18T12:00:00Z" })], [status()]);
    expect((sendSwitch() as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText("Nothing is sent while Sync is paused.")).toBeTruthy();
  });

  it("asks before Sync back on sends what waited, and Not now leaves sending Paused", async () => {
    ipc.contactsWaitingChanges.mockResolvedValue(waiting({ changes: 2 }));
    const paused = account({ sending: "on", paused_since: "2026-12-18T12:00:00Z" });
    await show([apple()], [paused], [status()]);
    fireEvent.click(screen.getByRole("switch", { name: "Sync" }));
    await act(async () => {});
    expect(ipc.contactsWaitingChanges).toHaveBeenCalledWith("icloud", ID, false);
    expect(ipc.pauseContactsSyncing).not.toHaveBeenCalled();
    await press("Not now", screen.getByRole("dialog"));
    expect(ipc.pauseContactsSyncing).toHaveBeenCalledWith("icloud", ID, false, true);
  });

  it("asks before lists kept in sync again send what changed meanwhile", async () => {
    ipc.contactsWaitingChanges.mockResolvedValue(waiting({ changes: 1, lists_new: 1 }));
    const off = account({ sending: "on", lists: { mode: "off", copied: null } });
    await show([apple()], [off], [status()]);
    fireEvent.click(screen.getByRole("radio", { name: /Keep lists in sync/ }));
    await act(async () => {});
    expect(ipc.contactsWaitingChanges).toHaveBeenCalledWith("icloud", ID, true);
    const dialog = screen.getByRole("dialog");
    expect(dialog.textContent).toContain("PM will also make 1 new list in iCloud.");
    await press("Send them now", dialog);
    expect(ipc.chooseContactsLists).toHaveBeenCalledWith("icloud", ID, "keep", false);
  });

  // A question gives focus back to what it was asked from, and the work it started has begun by then:
  // a control that goes `disabled` in that moment would let the focus fall to the page.
  it("leaves focus on the control a question was asked from while its work runs", async () => {
    const since = "2026-12-18T12:00:00Z";
    const off = { mode: "off" as const, copied: null };
    for (const { over, waits, control, answer, work } of [
      {
        over: {},
        waits: 0,
        control: () => sendSwitch(),
        answer: "Turn on",
        work: ipc.switchIcloudContactsSending,
      },
      {
        over: {},
        waits: 2,
        control: () => sendSwitch(),
        answer: "Send them now",
        work: ipc.switchIcloudContactsSending,
      },
      ...["Send them now", "Not now"].flatMap((answer) => [
        {
          over: { sending: "on" as const, paused_since: since },
          waits: 2,
          control: () => screen.getByRole("switch", { name: "Sync" }),
          answer,
          work: ipc.pauseContactsSyncing,
        },
        {
          over: { sending: "on" as const, lists: off },
          waits: 2,
          control: () => screen.getByRole("radio", { name: /Keep lists in sync/ }),
          answer,
          work: ipc.chooseContactsLists,
        },
      ]),
    ]) {
      let done = () => {};
      work.mockReset();
      work.mockReturnValue(new Promise<void>((resolve) => (done = resolve)));
      ipc.contactsWaitingChanges.mockResolvedValue(waiting({ changes: waits }));
      await show([apple()], [account(over)], [status()]);
      control().focus();
      fireEvent.click(control());
      await act(async () => {});
      await press(answer, screen.getByRole("dialog"));
      expect(document.activeElement, answer).toBe(control());
      expect(control().getAttribute("aria-disabled"), answer).toBe("true");
      fireEvent.click(control()); // Nothing more is asked for meanwhile.
      expect(work).toHaveBeenCalledTimes(1);
      await act(async () => done());
      expect(control().getAttribute("aria-disabled"), answer).toBeNull();
      expect(document.activeElement, answer).toBe(control());
      cleanup();
    }
  });
});

// One Apple ID and one Google account at the same address: each block must read only its own.
const calendar = (over: Partial<Calendar> = {}): Calendar => ({
  id: `icloudcal:${ID}:home`,
  source_id: `icloudcal:${ID}`,
  provider: "icloud",
  remote_id: "home",
  name: "Home",
  color: null,
  selected: true,
  is_primary: false,
  quiet: false,
  kind: null,
  access_role: null,
  time_zone: null,
  default_reminders: [],
  conference_types: [],
  data_owner: null,
  ...over,
});

const source = (over: Partial<CalendarAccount> = {}): CalendarAccount => ({
  id: `icloudcal:${ID}`,
  provider: "icloud",
  email: ID,
  label: ID,
  state: "ok",
  last_synced_at: null,
  ...over,
});

function calendars(
  sources: CalendarAccount[],
  list: Calendar[] = [calendar()],
  editing: Record<string, EditingStatus> = {},
) {
  ipc.calendarOverview.mockResolvedValue({
    accounts: [source({ id: `gcal:${ID}`, provider: "google" }), ...sources],
    calendars: [
      calendar({ id: `gcal:${ID}:work`, source_id: `gcal:${ID}`, name: "Google work" }),
      ...list,
    ],
    editing,
  });
}

const calendarOnly = () => apple({ contacts: false, calendar: true });

describe("an Apple account's calendars", () => {
  it("lists only this account's iCloud calendars, and ticks, quiets and types them", async () => {
    calendars([source()]);
    await show([calendarOnly()], []);
    expect(screen.getByText("Home")).toBeTruthy();
    expect(screen.queryByText("Google work")).toBeNull();
    // No contacts: no account menu, an offer instead.
    expect(screen.queryByRole("button", { name: `Actions for ${ID}` })).toBeNull();
    expect(screen.getByRole("button", { name: "Add contacts" })).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox", { name: /^Quiet / }));
    await act(async () => {});
    expect(ipc.setCalendarQuiet).toHaveBeenCalledWith(`icloudcal:${ID}:home`, true);
    fireEvent.change(screen.getByRole("combobox", { name: /work or personal/ }), {
      target: { value: "work" },
    });
    await act(async () => {});
    expect(ipc.setCalendarKind).toHaveBeenCalledWith(`icloudcal:${ID}:home`, "work");
    fireEvent.click(screen.getByRole("checkbox", { name: "Show Home" }));
    await act(async () => {});
    expect(ipc.setCalendarSelected).toHaveBeenCalledWith(`icloudcal:${ID}:home`, false);
    // Unticking needs no sync.
    expect(ipc.syncCalendar).not.toHaveBeenCalled();
  });

  it("turns Calendar on with the password PM holds, then syncs", async () => {
    calendars([]);
    await show([apple()], [account()], [status()]);
    await press("Turn on Calendar");
    expect(ipc.turnOnIcloudCalendar).toHaveBeenCalledWith(ID);
    expect(ipc.syncCalendar).toHaveBeenCalledTimes(1);
    expect(screen.queryByLabelText("App-specific password")).toBeNull();
  });

  it("asks for a password to turn Calendar on when PM has none", async () => {
    calendars([]);
    await show([], [account({ mode: "once", signed_in: false })], [status({ mode: "once" })]);
    await press("Turn on Calendar");
    expect(ipc.turnOnIcloudCalendar).not.toHaveBeenCalled();
    expect(screen.getByText(`Turn on Calendar for ${ID}`)).toBeTruthy();
    expect(screen.queryByRole("group", { name: /How should PM use/ })).toBeNull();
    type("App-specific password", PASSWORD);
    await press("Link");
    expect(ipc.linkIcloudAccount).toHaveBeenCalledWith(ID, PASSWORD, null, true, null);
  });

  it("links a calendar-only account, asking no contacts question, and syncs", async () => {
    ipc.linkIcloudAccount.mockResolvedValue({ apple: calendarOnly(), contacts: null });
    calendars([]);
    await show([], []);
    await press("Link an Apple account");
    fireEvent.click(screen.getByRole("checkbox", { name: "Mail" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Contacts" }));
    expect(screen.queryByRole("group", { name: /How should PM use/ })).toBeNull();
    type("Apple Account email", ID);
    type("App-specific password", PASSWORD);
    await press("Link");
    expect(ipc.linkIcloudAccount).toHaveBeenCalledWith(ID, PASSWORD, null, true, null);
    expect(ipc.syncCalendar).toHaveBeenCalledTimes(1);
  });

  it("links nothing with none ticked", async () => {
    await show([], []);
    await press("Link an Apple account");
    fireEvent.click(screen.getByRole("checkbox", { name: "Mail" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Contacts" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Calendar" }));
    type("Apple Account email", ID);
    type("App-specific password", PASSWORD);
    expect(screen.getByRole("button", { name: "Link" })).toHaveProperty("disabled", true);
  });

  it("offers Reconnect only for a refused account, and syncs after it", async () => {
    calendars([source({ state: "error" })]);
    await show([calendarOnly()], []);
    expect(screen.getByText(/didn’t finish/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Reconnect" })).toBeNull();
    cleanup();

    ipc.relinkIcloudAccount.mockResolvedValue({ apple: calendarOnly(), contacts: null });
    calendars([source({ state: "unreachable" })]);
    await show([calendarOnly()], []);
    await press("Reconnect");
    type("App-specific password", PASSWORD);
    const both = screen.getAllByRole("button", { name: "Reconnect" });
    fireEvent.click(both[both.length - 1]);
    await act(async () => {});
    expect(ipc.relinkIcloudAccount).toHaveBeenCalledWith(ID, PASSWORD);
    expect(ipc.syncCalendar).toHaveBeenCalledTimes(1);
  });

  it("shows a sync that couldn't read the password as an error, not a sign-out", async () => {
    calendars([source()]);
    ipc.syncCalendar.mockRejectedValue("PM couldn't read the app-specific password.");
    await show([calendarOnly()], []);
    await press("Sync now");
    expect(screen.getByText("PM couldn't read the app-specific password.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Reconnect" })).toBeNull();
  });

  it("turns editing on and off for this Apple Account alone, asking Apple for nothing", async () => {
    // The Google account at the same address has editing on: that says nothing about this one.
    const google = { [`gcal:${ID}`]: "on" as const };
    calendars([source()], undefined, google);
    await show([calendarOnly()], []);
    expect(screen.getByText(/^Off\. PM only reads this account/)).toBeTruthy();
    calendars([source()], undefined, { ...google, [`icloudcal:${ID}`]: "on" });
    await press("Turn on editing");
    expect(ipc.setIcloudCalendarEditing).toHaveBeenLastCalledWith(ID, true);
    expect(screen.queryByLabelText("App-specific password")).toBeNull();
    expect(
      screen.getByText(/^PM can change this account.*Events with guests stay read-only/),
    ).toBeTruthy();
    calendars([source()], undefined, google);
    await press("Turn off editing");
    expect(ipc.setIcloudCalendarEditing).toHaveBeenLastCalledWith(ID, false);
    expect(screen.getByRole("button", { name: "Turn on editing" })).toBeTruthy();
  });

  it("says why editing couldn't be turned on, and leaves it off", async () => {
    calendars([source()]);
    ipc.setIcloudCalendarEditing.mockRejectedValueOnce("The database is busy.");
    await show([calendarOnly()], []);
    await press("Turn on editing");
    expect(screen.getByText("The database is busy.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Turn on editing" })).toBeTruthy();
  });

  it("removes calendars after a question, saying whether the password stays", async () => {
    calendars([source()]);
    ipc.removeIcloudCalendars.mockResolvedValue({
      password_deleted: false,
      kept_for_other_service: true,
    });
    await show([apple({ calendar: true })], [account()], [status()]);
    await press("Remove calendars");
    const dialog = screen.getByRole("dialog");
    expect(dialog.textContent).toContain("PM keeps the app-specific password for your contacts.");
    await press("Remove", dialog);
    expect(ipc.removeIcloudCalendars).toHaveBeenCalledWith(ID);
    expect(screen.getByText(/PM keeps the password for your contacts/)).toBeTruthy();
  });

  it("keeps the password on Remove… while the calendars use it", async () => {
    calendars([source()]);
    await show([apple({ calendar: true })], [account()], [status()]);
    await press(`Actions for ${ID}`);
    await press("Remove…");
    expect(screen.getByRole("dialog").textContent).toContain(
      "because your iCloud calendars use it",
    );
  });

  it("asks for a new password when Apple refuses the one PM holds, and marks nothing", async () => {
    calendars([]);
    ipc.turnOnIcloudCalendar.mockResolvedValue({ outcome: "needs_password", refused: true });
    await show([apple()], [account()], [status()]);
    const turnOn = screen.getByRole("button", { name: "Turn on Calendar" });
    turnOn.focus();
    await press("Turn on Calendar");
    expect(screen.getByText(`Turn on Calendar for ${ID}`)).toBeTruthy();
    expect(screen.getByText("Apple refused the password PM has.")).toBeTruthy();
    expect(document.activeElement).toBe(field("App-specific password"));
    expect(ipc.syncCalendar).not.toHaveBeenCalled();
    await press("Cancel");
    expect(document.activeElement).toBe(turnOn);
    // The refusal goes with the step it was about.
    expect(screen.queryByText("Apple refused the password PM has.")).toBeNull();

    await press("Turn on Calendar");
    type("App-specific password", PASSWORD);
    await press("Link");
    expect(ipc.linkIcloudAccount).toHaveBeenCalledWith(ID, PASSWORD, null, true, null);
  });

  it("asks for a password, with nothing said to be refused, when PM turns out to have none", async () => {
    calendars([]);
    ipc.turnOnIcloudCalendar.mockResolvedValue({ outcome: "needs_password", refused: false });
    await show([apple()], [account()], [status()]);
    await press("Turn on Calendar");
    expect(field("App-specific password")).toBeTruthy();
    expect(screen.queryByText(/refused/)).toBeNull();
  });

  const calendarPart = () => screen.getByRole("group", { name: "Calendar" });

  it("leaves focus on the Calendar part after Turn on and after Remove calendars", async () => {
    calendars([source()]);
    await show([apple()], [account()], [status()]);
    // A fresh list, so the rows are read again.
    ipc.contactsGoogleStatus.mockResolvedValue([account()]);
    ipc.icloudAccountsStatus.mockResolvedValue([apple({ calendar: true })]);
    await press("Turn on Calendar");
    expect(document.activeElement).toBe(calendarPart());

    ipc.removeIcloudCalendars.mockResolvedValue({
      password_deleted: false,
      kept_for_other_service: true,
    });
    await press("Remove calendars");
    await press("Remove", screen.getByRole("dialog"));
    expect(document.activeElement).toBe(calendarPart());
  });

  it("leaves focus on the link button when removing calendars takes the whole account", async () => {
    calendars([source()]);
    await show([calendarOnly()], []);
    ipc.icloudAccountsStatus.mockResolvedValue([]);
    await press("Remove calendars");
    await press("Remove", screen.getByRole("dialog"));
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: /Link (an|another) Apple account/ }),
    );
  });

  it("leaves focus on the Calendar part after reconnecting a calendar-only account", async () => {
    ipc.relinkIcloudAccount.mockResolvedValue({ apple: calendarOnly(), contacts: null });
    calendars([source({ state: "unreachable" })]);
    await show([calendarOnly()], []);
    screen.getByRole("button", { name: "Reconnect" }).focus();
    await press("Reconnect");
    type("App-specific password", PASSWORD);
    calendars([source()]);
    const both = screen.getAllByRole("button", { name: "Reconnect" });
    fireEvent.click(both[both.length - 1]);
    await act(async () => {});
    expect(document.activeElement).toBe(calendarPart());
  });

  it("offers one Reconnect when Apple refused both services", async () => {
    calendars([source({ state: "unreachable" })]);
    await show(
      [apple({ calendar: true, needs_reconnect: true })],
      [account({ signed_in: false, needs_reconnect: true })],
      [status({ signed_out: true })],
    );
    expect(screen.getAllByRole("button", { name: "Reconnect" })).toHaveLength(1);
  });

  it("names each account's buttons by its address", async () => {
    calendars([source()]);
    const OTHER = "other@example.org";
    await show(
      [apple({ calendar: true }), apple({ apple_id: OTHER, contacts: false, calendar: true })],
      [account()],
      [status()],
    );
    for (const id of [ID, OTHER]) {
      const group = screen.getByRole("group", { name: id });
      expect(within(group).getByRole("button", { name: "Remove calendars" })).toBeTruthy();
    }
  });

  it("closes its own password step when Turn on Calendar works after all", async () => {
    calendars([]);
    ipc.turnOnIcloudCalendar.mockResolvedValueOnce({ outcome: "needs_password", refused: true });
    await show([apple()], [account()], [status()]);
    await press("Turn on Calendar");
    expect(screen.getByRole("form", { name: `Turn on Calendar for ${ID}` })).toBeTruthy();
    await press("Turn on Calendar");
    expect(screen.queryByRole("form")).toBeNull();
  });

  describe("after a reconnect with paused contacts", () => {
    const paused = account({ paused_since: "2026-12-01T09:00:00Z" });
    const reconnect = async () => {
      await press("Reconnect");
      type("App-specific password", PASSWORD);
      const both = screen.getAllByRole("button", { name: "Reconnect" });
      fireEvent.click(both[both.length - 1]);
      await act(async () => {});
    };

    it("says it reads the calendars only", async () => {
      ipc.relinkIcloudAccount.mockResolvedValue({
        apple: apple({ calendar: true }),
        contacts: paused,
      });
      // Still running: what it says when it ends would replace the note.
      ipc.syncCalendar.mockReturnValue(new Promise(() => {}));
      calendars([source({ state: "unreachable" })]);
      await show([apple({ calendar: true })], [paused], [status()]);
      await reconnect();
      expect(screen.getByText(`Linked ${ID}. PM is reading its calendars now.`)).toBeTruthy();
    });

    it("says Sync is still paused where there are no calendars", async () => {
      ipc.relinkIcloudAccount.mockResolvedValue({ apple: apple(), contacts: paused });
      await show([apple({ needs_reconnect: true })], [paused], [status({ signed_out: true })]);
      await reconnect();
      expect(screen.getByText(`Linked ${ID}. Sync is still paused for its contacts.`)).toBeTruthy();
      expect(ipc.syncCalendar).not.toHaveBeenCalled();
    });
  });

  it("says how many events came once the sync after a link ends", async () => {
    let synced: (n: number) => void = () => {};
    ipc.syncCalendar.mockReturnValue(new Promise((r) => (synced = r)));
    ipc.linkIcloudAccount.mockResolvedValue({ apple: calendarOnly(), contacts: null });
    calendars([]);
    await show([], []);
    await press("Link an Apple account");
    fireEvent.click(screen.getByRole("checkbox", { name: "Mail" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Contacts" }));
    type("Apple Account email", ID);
    type("App-specific password", PASSWORD);
    await press("Link");
    const linked = `Linked ${ID}. PM is reading its calendars now.`;
    expect(screen.getByText(linked)).toBeTruthy();
    await act(async () => synced(3));
    expect(screen.getByText("Synced 3 events.")).toBeTruthy();
    expect(screen.queryByText(linked)).toBeNull();
  });

  it("keeps the note about the password over a sync that ends after it", async () => {
    let synced: (n: number) => void = () => {};
    ipc.syncCalendar.mockReturnValue(new Promise((r) => (synced = r)));
    calendars([source()]);
    await show([apple()], [account()], [status()]);
    await press("Turn on Calendar");
    await press("Unlink this Apple account");
    await press("Unlink", screen.getByRole("dialog"));
    expect(screen.getByText(applePasswordDeletedFor(ID))).toBeTruthy();
    await act(async () => synced(3));
    expect(screen.getByText(applePasswordDeletedFor(ID))).toBeTruthy();
    expect(screen.queryByText("Synced 3 events.")).toBeNull();
  });

  it("drops a read of the calendars that is older than a tick", async () => {
    let landed = () => {};
    ipc.onCalendarSynced.mockImplementation(async (then: () => void) => {
      landed = then;
      return () => {};
    });
    calendars([source()]);
    await show([calendarOnly()], []);
    const stale = await ipc.calendarOverview();
    let answer: (v: unknown) => void = () => {};
    ipc.calendarOverview.mockReturnValueOnce(new Promise((r) => (answer = r)));
    act(() => landed());
    const quiet = screen.getByRole("checkbox", { name: /^Quiet / }) as HTMLInputElement;
    fireEvent.click(quiet);
    await act(async () => answer(stale));
    expect(quiet.checked).toBe(true);
  });

  it("doesn't say Calendar is off when the Apple rows can't be read", async () => {
    ipc.icloudAccountsStatus.mockRejectedValue("The database is busy.");
    ipc.contactsGoogleStatus.mockResolvedValue([account()]);
    ipc.contactsSyncStatus.mockResolvedValue([status()]);
    render(
      <ThemeProvider>
        <AppleAccountConnection />
      </ThemeProvider>,
    );
    await act(async () => {});
    expect(screen.getByText(ID)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Turn on Calendar" })).toBeNull();
  });

  it("shows no endless placeholder when the calendars can't be read", async () => {
    ipc.calendarOverview.mockRejectedValue("The database is busy.");
    await show([calendarOnly()], []);
    expect(screen.getByText(/PM couldn.t read your calendars/)).toBeTruthy();
    expect(calendarPart().querySelector('[style*="pm-shimmer"]')).toBeNull();
    expect(screen.queryByText("Not synced yet")).toBeNull();
  });
});

describe("contacts beside calendars that keep the password", () => {
  const copied = () => account({ mode: "once", signed_in: true });
  const kept = () => apple({ contacts: false, calendar: true });
  const copiedStatus = () => status({ mode: "once" });

  it("adds contacts asking only how to use them", async () => {
    calendars([source()]);
    await show([kept()], []);
    await press("Add contacts");
    expect(screen.queryByLabelText("App-specific password")).toBeNull();
    const step = screen.getByRole("form", { name: `Add contacts for ${ID}` });
    expect(document.activeElement).toBe(step);
    expect(step.textContent).toContain(
      "PM changes your calendars only after you turn on editing, and changes your contacts only after you turn on sending.",
    );
    ipc.icloudAccountsStatus.mockResolvedValue([apple({ calendar: true })]);
    ipc.contactsGoogleStatus.mockResolvedValue([account({ mode: "once" })]);
    await press("Add contacts", step);
    expect(ipc.addIcloudContacts).toHaveBeenCalledWith(ID, "once");
    expect(ipc.linkIcloudAccount).not.toHaveBeenCalled();
    expect(screen.getByText(`Linked ${ID}. PM is reading its contacts now.`)).toBeTruthy();
    expect(screen.queryByRole("form")).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
  });

  it("asks for a new password when Apple refuses the held one", async () => {
    ipc.addIcloudContacts.mockResolvedValue({ outcome: "needs_password", refused: true });
    calendars([source()]);
    await show([kept()], []);
    await press("Add contacts");
    await press("Add contacts", screen.getByRole("form"));
    expect(screen.getByText("Apple refused the password PM has.")).toBeTruthy();
    type("App-specific password", PASSWORD);
    await press("Link");
    expect(ipc.linkIcloudAccount).toHaveBeenCalledWith(ID, PASSWORD, "once", false, null);
  });

  it("keeps the choice made when Apple refuses the held password", async () => {
    ipc.addIcloudContacts.mockResolvedValue({ outcome: "needs_password", refused: true });
    calendars([source()]);
    await show([kept()], []);
    await press("Add contacts");
    fireEvent.click(screen.getByRole("radio", { name: /Keep in sync/ }));
    await press("Add contacts", screen.getByRole("form"));
    expect(ipc.addIcloudContacts).toHaveBeenCalledWith(ID, "live");
    type("App-specific password", PASSWORD);
    await press("Link");
    expect(ipc.linkIcloudAccount).toHaveBeenCalledWith(ID, PASSWORD, "live", false, null);
  });

  it("asks for a password straight away when Apple has refused the held one already", async () => {
    calendars([source({ state: "unreachable" })]);
    await show(
      [apple({ contacts: false, calendar: true, needs_reconnect: true })],
      [copied()],
      [copiedStatus()],
    );
    expect(screen.getByText("Needs an app-specific password again.")).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: /Keep in sync/ }));
    await act(async () => {});
    expect(ipc.addIcloudContacts).not.toHaveBeenCalled();
    expect(field("App-specific password")).toBeTruthy();
  });

  it("copies again and keeps in sync without a step", async () => {
    calendars([source()]);
    await show([kept()], [copied()], [copiedStatus()]);
    expect(screen.queryByText("Needs an app-specific password again.")).toBeNull();
    // The password is still there, so nothing says it is gone.
    expect(screen.queryByText(APPLE_PASSWORD_DELETED)).toBeNull();
    await press(`Actions for ${ID}`);
    await press("Copy again");
    expect(ipc.addIcloudContacts).toHaveBeenLastCalledWith(ID, "once");
    fireEvent.click(screen.getByRole("radio", { name: /Keep in sync/ }));
    await act(async () => {});
    expect(ipc.addIcloudContacts).toHaveBeenLastCalledWith(ID, "live");
    expect(screen.queryByLabelText("App-specific password")).toBeNull();
  });

  it("asks for the password after Keep in sync if Apple refuses the held one", async () => {
    ipc.addIcloudContacts.mockResolvedValue({ outcome: "needs_password", refused: true });
    calendars([source()]);
    await show([kept()], [copied()], [copiedStatus()]);
    fireEvent.click(screen.getByRole("radio", { name: /Keep in sync/ }));
    await act(async () => {});
    type("App-specific password", PASSWORD);
    await press("Link");
    expect(ipc.linkIcloudAccount).toHaveBeenCalledWith(ID, PASSWORD, "live", false, null);
  });

  it("says the password is deleted once the calendars go too", async () => {
    calendars([source()]);
    await show([kept()], [copied()], [copiedStatus()]);
    await press("Remove calendars");
    const dialog = screen.getByRole("dialog");
    expect(dialog.textContent).toContain("PM deletes its copy of the app-specific password.");
    ipc.icloudAccountsStatus.mockResolvedValue([]);
    await press("Remove", dialog);
    expect(screen.getByText(applePasswordDeletedFor(ID))).toBeTruthy();
    expect(screen.queryByText(APPLE_PASSWORD_DELETED)).toBeNull();
  });
});

describe("what Copy once says about the password", () => {
  it("says, in the choice and in the help, that calendars and mail keep it", () => {
    const unless = "unless your iCloud calendars or mail use it";
    expect(modeWords("icloud").once.detail).toContain(unless);
    expect(HELP["settings-apple-contacts"].body).toContain(unless);
  });
});

describe("what unlinking an Apple account says", () => {
  it("names the calendars it takes, with contacts or without", () => {
    expect(appleUnlinkConfirm(apple())).toBe(APPLE_UNLINK_CONFIRM);
    expect(appleUnlinkConfirm(apple({ calendar: true }))).toBe(
      `${APPLE_UNLINK_CONFIRM} Its calendars and their events leave PM; nothing changes in iCloud.`,
    );
    expect(appleUnlinkConfirm(apple({ contacts: false, calendar: true }))).toBe(
      "PM removes this account’s calendars and their events, and deletes its copy of the app-specific password. Nothing changes in iCloud.",
    );
  });
});

describe("what the shut Apple row is told", () => {
  async function told(
    rows: AppleAccount[],
    accounts: ContactsAccount[],
    statuses: ContactsSyncStatus[] = [],
  ) {
    const report = vi.fn<(key: string, summary: ConnectorSummary) => void>();
    ipc.icloudAccountsStatus.mockResolvedValue(rows);
    ipc.contactsGoogleStatus.mockResolvedValue(accounts);
    ipc.contactsSyncStatus.mockResolvedValue(statuses);
    render(
      <ThemeProvider>
        <ConnectorSummaryContext.Provider value={report}>
          <AppleAccountConnection />
        </ConnectorSummaryContext.Provider>
      </ThemeProvider>,
    );
    await act(async () => {});
    return report.mock.calls[report.mock.calls.length - 1]![1];
  }

  it("names no account that is kept for its person links alone", async () => {
    expect((await told([], [account({ mode: null, signed_in: false })])).names).toEqual([]);
  });

  it("says when contacts failed, need permission or wait to be checked", async () => {
    const summary = await told(
      [apple()],
      [account({ sending: "needs_consent" })],
      [status({ error: "Apple said no.", changes_to_check: 1 })],
    );
    expect(summary.names).toEqual([ID]);
    expect(summary.attention).toContain("Contacts has an error");
    expect(summary.attention).toContain("Sending contact changes needs your permission again");
    expect(summary.attention).toContain("Contact changes are waiting for you to check");
  });
});

describe("iCloud Mail on an Apple account", () => {
  const ICLOUD = "sam@icloud.com";
  const mailPart = () => screen.getByRole("group", { name: "Mail" });
  beforeEach(() => {
    ipc.mailOverview.mockResolvedValue([]);
    ipc.turnOnIcloudMail.mockResolvedValue({ outcome: "on", apple: apple({ mail: true }) });
    ipc.removeIcloudMail.mockResolvedValue({
      password_deleted: false,
      kept_for_other_service: true,
    });
  });

  it("turns on at once where the Apple ID is the mail address", async () => {
    await show(
      [apple({ apple_id: ICLOUD })],
      [account({ email: ICLOUD })],
      [status({ account: ICLOUD })],
    );
    await press("Turn on Mail");
    expect(ipc.turnOnIcloudMail).toHaveBeenCalledWith(ICLOUD, null);
    expect(screen.getByText(/PM is copying it now, the newest first/)).toBeTruthy();
    expect(document.activeElement).toBe(mailPart());
  });

  it("asks for the mail address, and nothing else, where it isn't", async () => {
    await show([apple()], [account()], [status()]);
    await press("Turn on Mail");
    expect(screen.queryByLabelText("App-specific password")).toBeNull();
    const step = screen.getByRole("form", { name: `Turn on Mail for ${ID}` });
    const go = within(step).getByRole("button", { name: "Turn on Mail" }) as HTMLButtonElement;
    expect(go.disabled).toBe(true);
    expect(document.activeElement).toBe(field("Your iCloud Mail address"));
    type("Your iCloud Mail address", " mia@me.com ");
    await press("Turn on Mail", step);
    expect(ipc.turnOnIcloudMail).toHaveBeenCalledWith(ID, "mia@me.com");
    expect(screen.queryByRole("form")).toBeNull();
  });

  it("keeps the address typed when Apple refuses the password PM holds", async () => {
    ipc.turnOnIcloudMail.mockResolvedValue({ outcome: "needs_password", refused: true });
    await show([apple()], [account()], [status()]);
    await press("Turn on Mail");
    type("Your iCloud Mail address", "mia@me.com");
    await press("Turn on Mail", screen.getByRole("form"));
    expect(screen.getByText("Apple refused the password PM has.")).toBeTruthy();
    expect(field("Your iCloud Mail address").value).toBe("mia@me.com");
    type("App-specific password", PASSWORD);
    await press("Turn on Mail", screen.getByRole("form"));
    expect(ipc.linkIcloudAccount).toHaveBeenCalledWith(ID, PASSWORD, null, false, {
      address: "mia@me.com",
    });
  });

  it("links a new account for mail alone", async () => {
    ipc.linkIcloudAccount.mockResolvedValue({
      apple: apple({ apple_id: ICLOUD, contacts: false, mail: true }),
      contacts: null,
    });
    await show([], []);
    await press("Link an Apple account");
    fireEvent.click(screen.getByRole("checkbox", { name: "Contacts" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Calendar" }));
    expect(screen.getByRole("form").textContent).toContain("PM moves mail only when you file it.");
    type("Apple Account email", ICLOUD);
    expect(screen.queryByLabelText(/iCloud Mail address/)).toBeNull();
    type("App-specific password", PASSWORD);
    await press("Link");
    expect(ipc.linkIcloudAccount).toHaveBeenCalledWith(ICLOUD, PASSWORD, null, false, {
      address: null,
    });
    expect(screen.getByText(`Linked ${ICLOUD}. PM is reading its mail now.`)).toBeTruthy();
  });

  it("removes mail after a question that says what keeps the password", async () => {
    await show([apple({ mail: true, calendar: true })], [account()], [status()]);
    await press("Remove mail");
    const dialog = screen.getByRole("dialog");
    expect(dialog.textContent).toContain("Nothing changes in your mailbox.");
    expect(dialog.textContent).toContain(
      "PM keeps the app-specific password for your calendars and contacts.",
    );
    await press("Remove", dialog);
    expect(ipc.removeIcloudMail).toHaveBeenCalledWith(ID);
    expect(screen.getByText(/PM keeps the password for your calendars and contacts/)).toBeTruthy();
  });

  it("says when it was last read, and that unlinking takes it", async () => {
    ipc.mailOverview.mockResolvedValue([
      {
        source_id: "mail:x",
        provider: "icloud",
        owner: ID,
        address: "mia@me.com",
        folders: [],
        last_synced_at: "2026-12-29T09:00:00Z",
        needs_reconnect: false,
        live: { reading: false, more: false, offline: false, error: null },
      },
    ]);
    await show([apple({ mail: true })], [account()], [status()]);
    expect(mailPart().textContent).toMatch(/Last read 29-12-2026.*mia@me\.com\./);
    expect(appleUnlinkConfirm(apple({ mail: true, calendar: true }))).toContain(
      "Its calendars, their events and its mail leave PM",
    );
  });

  it("offers one Reconnect", async () => {
    await show([apple({ contacts: false, mail: true, needs_reconnect: true })], []);
    expect(screen.getAllByRole("button", { name: "Reconnect" })).toHaveLength(1);
  });
});

describe("an Apple account on Settings' page", () => {
  const onPage = async (rows: AppleAccount[], accounts: ContactsAccount[]) => {
    ipc.icloudAccountsStatus.mockResolvedValue(rows);
    ipc.contactsGoogleStatus.mockResolvedValue(accounts);
    ipc.contactsSyncStatus.mockResolvedValue([status()]);
    render(
      <ThemeProvider>
        <ConnectorSummaryContext.Provider value={() => {}}>
          <AppleAccountConnection />
        </ConnectorSummaryContext.Provider>
      </ThemeProvider>,
    );
    await act(async () => {});
  };
  const tile = (name: RegExp) =>
    within(screen.getByRole("group", { name: ID })).getByRole("button", { name });

  it("shows its parts as tiles, and one part's settings at a time", async () => {
    await onPage([apple()], [account()]);
    const sending = { name: "Send my PM changes to iCloud" };
    expect(screen.queryByRole("switch", sending)).toBeNull();
    expect(tile(/^Mail/).textContent).toContain("Add");
    fireEvent.click(tile(/^Contacts/));
    expect(screen.getByRole("switch", sending)).toBeTruthy();
    fireEvent.click(tile(/^Mail/));
    expect(screen.queryByRole("switch", sending)).toBeNull();
    expect(screen.getByRole("button", { name: "Unlink this Apple account" })).toBeTruthy();
  });

  it("opens Contacts for a link that lands there", async () => {
    await onPage([apple()], [account()]);
    const block = document.getElementById(CONNECTOR_ANCHORS.appleContacts)!;
    await act(async () => block.classList.add("pm-locate"));
    expect(tile(/^Contacts/).getAttribute("aria-expanded")).toBe("true");
  });
});
