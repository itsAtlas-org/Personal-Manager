// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Settings > Connectors > Apple (iCloud): the password step (cleared as it is sent, never kept), one
// block per Apple ID with the account menu working for Apple, no sending switch, and unlinking. Every
// command is a stub: no real account, no network.

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppleAccount, ContactsAccount, ContactsSyncStatus } from "../lib/types";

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

import { APPLE_PASSWORD_DELETED, applePasswordDeletedFor } from "../lib/contactsWords";
import { ThemeProvider } from "../theme";
import { AppleAccountConnection } from "./AppleAccountConnection";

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
});
afterEach(cleanup);

describe("linking an Apple account", () => {
  it("sends the password once, in the chosen mode, and clears the field as it goes", async () => {
    let finish: (v: unknown) => void = () => {};
    ipc.linkIcloudAccount.mockReturnValue(new Promise((r) => (finish = r)));
    await show([], []);
    await press("Link an Apple account");
    type("Apple Account email", ` ${ID} `);
    type("App-specific password", PASSWORD);
    fireEvent.click(screen.getByRole("radio", { name: /Keep in sync/ }));
    fireEvent.click(screen.getByRole("button", { name: "Link" }));
    await act(async () => {});
    expect(ipc.linkIcloudAccount).toHaveBeenCalledWith(ID, PASSWORD, "live");
    expect(field("App-specific password").value).toBe("");
    await act(async () => finish({ apple: apple(), contacts: account() }));
    expect(screen.queryByLabelText("App-specific password")).toBeNull();
    expect(screen.getByText(`Linked ${ID}. PM is reading its contacts now.`)).toBeTruthy();
  });

  it("keeps the step open with Apple's refusal, without the password", async () => {
    ipc.linkIcloudAccount.mockRejectedValue("Apple didn't accept that password.");
    await show([], []);
    await press("Link an Apple account");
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
  it("shows its mode and Sync now, and no sending switch", async () => {
    await show([apple()], [account()], [status()]);
    expect(screen.queryByRole("switch", { name: /Send my PM changes/ })).toBeNull();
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
    expect(ipc.linkIcloudAccount).toHaveBeenCalledWith(ID, PASSWORD, "live");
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
    expect(screen.getByRole("dialog").textContent).not.toContain("delete still waiting");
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
    expect(ipc.linkIcloudAccount).toHaveBeenCalledWith(ID, PASSWORD, "live");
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
    expect(ipc.pauseContactsSyncing).toHaveBeenLastCalledWith("icloud", ID, false);
  });

  // PM sends nothing to iCloud yet, so no choice may say labels go there.
  it("promises only that iCloud's lists come in", async () => {
    await show([apple()], [account()], [status()]);
    const group = screen.getByRole("group", { name: "Lists" });
    expect(group.textContent).toContain("PM doesn't send labels to iCloud.");
    expect(group.textContent).not.toContain("go to");
    fireEvent.click(within(group).getByRole("radio", { name: /Copy the lists once/ }));
    await act(async () => {});
    expect(ipc.chooseContactsLists).toHaveBeenCalledWith("icloud", ID, "once");
  });
});
