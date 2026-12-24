// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the People tab knows about linked accounts: an account is a provider and an address, so two
// providers that hold one address are two accounts, each with its own status and its own sending.
// Only Google exists today; the second provider here is a stand-in word.

import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ContactsAccount, ContactsSyncStatus } from "../../lib/types";

const ipc = vi.hoisted(() => ({
  contactsGoogleStatus: vi.fn(),
  contactsSyncStatus: vi.fn(),
  listContactsChangesToCheck: vi.fn(),
}));
vi.mock("../../lib/ipc", () => ({
  contactsGoogleStatus: () => ipc.contactsGoogleStatus(),
  contactsSyncStatus: () => ipc.contactsSyncStatus(),
  listContactsChangesToCheck: () => ipc.listContactsChangesToCheck(),
  onPeopleChanged: vi.fn(async () => () => {}),
}));

import { sendingAddresses, statusOf, useContactsState } from "./useContactsState";

const ME = "me@example.com";

const account = (over: Partial<ContactsAccount> = {}): ContactsAccount => ({
  provider: "google",
  email: ME,
  mode: "live",
  signed_in: true,
  needs_reconnect: false,
  sending: "on",
  links: 1,
  label_links: 0,
  paused_since: null,
  lists: { mode: "keep", copied: null },
  ...over,
});

const status = (over: Partial<ContactsSyncStatus> = {}): ContactsSyncStatus => ({
  provider: "google",
  account: ME,
  mode: "live",
  last_synced_at: null,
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

beforeEach(() => {
  vi.clearAllMocks();
  ipc.listContactsChangesToCheck.mockResolvedValue([]);
});
afterEach(cleanup);

describe("an account is a provider and an address", () => {
  it("finds the status of the account with that provider, not of another at the same address", () => {
    const statuses = [
      status({ provider: "second", changes_to_check: 4 }),
      status({ changes_to_check: 1 }),
    ];
    expect(statusOf(statuses, { provider: "google", email: ME })?.changes_to_check).toBe(1);
    expect(statusOf(statuses, { provider: "second", email: ME })?.changes_to_check).toBe(4);
    expect(statusOf(statuses, { provider: "nobody", email: ME })).toBeUndefined();
  });

  it("says which accounts are sending by provider and address", async () => {
    ipc.contactsGoogleStatus.mockResolvedValue([
      account(),
      account({ provider: "second", sending: "off" }),
      account({ email: "other@example.com", sending: "paused" }),
    ]);
    ipc.contactsSyncStatus.mockResolvedValue([status(), status({ provider: "second" })]);
    const { result } = renderHook(() => useContactsState());
    await act(async () => {});
    expect(result.current.sending).toEqual([{ provider: "google", email: ME }]);
    expect(result.current.isSendingFor("google", ME)).toBe(true);
    // The same address under a provider that isn't sending, and an address that isn't.
    expect(result.current.isSendingFor("second", ME)).toBe(false);
    expect(result.current.isSendingFor("google", "other@example.com")).toBe(false);
    expect(sendingAddresses(result.current, "google")).toEqual([ME]);
    expect(sendingAddresses(result.current, "second")).toEqual([]);
  });

  it("does not take a signed-out status of one provider for another's", async () => {
    ipc.contactsGoogleStatus.mockResolvedValue([account(), account({ provider: "second" })]);
    ipc.contactsSyncStatus.mockResolvedValue([status({ provider: "second", signed_out: true })]);
    const { result } = renderHook(() => useContactsState());
    await act(async () => {});
    expect(result.current.sending).toEqual([{ provider: "google", email: ME }]);
  });
});
