// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Settings > Connectors > Microsoft > Contacts. What matters most: PM only reads Outlook, so nothing here
// offers to send, and each button reaches Outlook's own command, never Google's. Every call is a stub.

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ContactsAccount, ContactsSyncStatus } from "../lib/types";

const ipc = vi.hoisted(() => ({
  contactsGoogleStatus: vi.fn(),
  contactsSyncStatus: vi.fn(),
  listContactsChangesToCheck: vi.fn(),
  linkOutlookContacts: vi.fn(),
  switchOutlookContactsToCopyOnce: vi.fn(),
  stopOutlookContacts: vi.fn(),
  forgetOutlookContactsLinks: vi.fn(),
  syncOutlookContactsNow: vi.fn(),
  pauseContactsSyncing: vi.fn(),
  chooseContactsLists: vi.fn(),
  contactsWaitingChanges: vi.fn(),
}));
vi.mock("../lib/ipc", () => {
  const known: Record<string, unknown> = {
    ...ipc,
    onPeopleChanged: vi.fn(async () => () => {}),
    getPref: vi.fn(async () => null),
    setPref: vi.fn(async () => {}),
  };
  return new Proxy(known, {
    has: () => true,
    get(target, prop: string) {
      if (prop === "then") return undefined;
      // Anything else the block reached for (Google's commands, say) is a mistake.
      if (!(prop in target)) {
        target[prop] = vi.fn(async () => {
          throw new Error(`${prop} is not for Outlook`);
        });
      }
      return target[prop];
    },
  });
});

import { ThemeProvider } from "../theme";
import { ConnectorSummaryContext, type ConnectorSummary } from "./connectorSummary";
import { OutlookContactsConnection } from "./OutlookContactsConnection";

const ME = "me@example.com";
const account = (over: Partial<ContactsAccount> = {}): ContactsAccount => ({
  provider: "microsoft",
  email: ME,
  mode: "live",
  signed_in: true,
  needs_reconnect: false,
  sending: "off",
  links: 3,
  label_links: 0,
  paused_since: null,
  lists: { mode: "keep", copied: null },
  ...over,
});
const status = (over: Partial<ContactsSyncStatus> = {}): ContactsSyncStatus => ({
  provider: "microsoft",
  account: ME,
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

const report = vi.fn<(key: string, summary: ConnectorSummary) => void>();
async function show(
  accounts: ContactsAccount[],
  statuses: ContactsSyncStatus[] = [],
  configured = true,
) {
  ipc.contactsGoogleStatus.mockResolvedValue(accounts);
  ipc.contactsSyncStatus.mockResolvedValue(statuses);
  render(
    <ThemeProvider>
      <ConnectorSummaryContext value={report}>
        <OutlookContactsConnection configured={configured} />
      </ConnectorSummaryContext>
    </ThemeProvider>,
  );
  await act(async () => {});
}
const press = async (name: string | RegExp) => {
  fireEvent.click(screen.getByRole("button", { name }));
  await act(async () => {});
};
const inAccount = () => within(screen.getAllByRole("listitem")[0]);

beforeEach(() => {
  vi.clearAllMocks();
  ipc.listContactsChangesToCheck.mockResolvedValue([]);
  ipc.linkOutlookContacts.mockResolvedValue(account());
  ipc.switchOutlookContactsToCopyOnce.mockResolvedValue(null);
  ipc.stopOutlookContacts.mockResolvedValue(null);
  ipc.forgetOutlookContactsLinks.mockResolvedValue({ people: 3, labels: 1 });
  ipc.syncOutlookContactsNow.mockResolvedValue([]);
  ipc.pauseContactsSyncing.mockResolvedValue(account());
  ipc.chooseContactsLists.mockResolvedValue(account());
});
afterEach(cleanup);

describe("Outlook contacts in Settings", () => {
  it("asks for the Microsoft sign-in first, and offers no link until it is there", async () => {
    await show([], [], false);
    expect(screen.getByText(/to link your contacts/).textContent).toContain("Microsoft sign-in");
    expect(screen.queryByRole("button", { name: "Link a Microsoft account" })).toBeNull();
  });

  it("links an account in the mode chosen, Copy once unless another is", async () => {
    await show([]);
    await press("Link a Microsoft account");
    expect(ipc.linkOutlookContacts).toHaveBeenLastCalledWith("once", undefined, true);
    expect(screen.getByText(`Linked ${ME}. PM is reading its contacts now.`)).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: /Keep in sync/ }));
    await press("Link a Microsoft account");
    expect(ipc.linkOutlookContacts).toHaveBeenLastCalledWith("live", undefined, true);
  });

  it("shows only Microsoft's accounts, and never a way to send", async () => {
    await show(
      [account(), account({ provider: "google", email: "g@example.com" })],
      [status(), status({ provider: "google", account: "g@example.com" })],
    );
    expect(screen.queryByText("g@example.com")).toBeNull();
    expect(inAccount().getByText(ME)).toBeTruthy();
    // The one switch is Sync.
    expect(screen.getAllByRole("switch")).toHaveLength(1);
    expect(screen.queryByText(/Send my PM changes/)).toBeNull();
    expect(document.body.textContent).not.toMatch(/Google|iCloud/);
  });

  it("reads now, pauses, copies once and chooses its categories with its own words", async () => {
    await show([account()], [status()]);
    await press("Sync now");
    expect(ipc.syncOutlookContactsNow).toHaveBeenCalledWith(ME);
    fireEvent.click(screen.getByRole("switch", { name: "Sync" }));
    await act(async () => {});
    expect(ipc.pauseContactsSyncing).toHaveBeenCalledWith("microsoft", ME, true);
    fireEvent.click(inAccount().getByRole("radio", { name: /Leave categories alone/ }));
    await act(async () => {});
    expect(ipc.chooseContactsLists).toHaveBeenCalledWith("microsoft", ME, "off", false);
    fireEvent.click(inAccount().getByRole("radio", { name: /^Copy once/ }));
    await act(async () => {});
    expect(ipc.switchOutlookContactsToCopyOnce).toHaveBeenCalledWith(ME);
    // Nothing waits to be sent, so nothing is counted or asked.
    expect(ipc.contactsWaitingChanges).not.toHaveBeenCalled();
  });

  it("reconnects the same account in the mode it had", async () => {
    await show([account({ needs_reconnect: true, signed_in: false })], [status()]);
    expect(screen.getByText(/^Microsoft signed PM out of Contacts/)).toBeTruthy();
    await press("Reconnect");
    expect(ipc.linkOutlookContacts).toHaveBeenCalledWith("live", ME);
  });

  it("removes an account with its links kept, or forgotten", async () => {
    await show([account()], [status()]);
    const remove = async () => {
      await press(`Actions for ${ME}`);
      await press("Remove…");
    };
    await remove();
    expect(screen.getByText(/Microsoft keeps PM on its list of apps/)).toBeTruthy();
    await press("Remove");
    expect(ipc.stopOutlookContacts).toHaveBeenCalledWith(ME);
    await remove();
    fireEvent.click(screen.getByRole("radio", { name: /Forget the links too/ }));
    await press("Remove");
    expect(ipc.forgetOutlookContactsLinks).toHaveBeenCalledWith(ME);
    expect(
      screen.getByText(`PM forgot 3 links to Outlook contacts for ${ME}. Nobody was deleted.`),
    ).toBeTruthy();
  });

  it("says an error, and tells the closed row about it", async () => {
    ipc.linkOutlookContacts.mockRejectedValue("Microsoft said no.");
    await show([account()], [status()]);
    expect(report).toHaveBeenLastCalledWith(
      "microsoft-contacts",
      expect.objectContaining({ names: [ME], attention: null }),
    );
    await press("Link another account");
    expect(screen.getByText("Microsoft said no.")).toBeTruthy();
    expect(report).toHaveBeenLastCalledWith(
      "microsoft-contacts",
      expect.objectContaining({ attention: "Contacts has an error" }),
    );
  });
});
