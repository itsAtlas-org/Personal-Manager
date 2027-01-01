// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Settings › Connectors › Microsoft › Outlook Mail over a stubbed backend: made-up accounts only.

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MailAccount } from "../lib/types";
import { ConnectorSummaryContext } from "./connectorSummary";

const ipc = vi.hoisted(() => ({
  mailOverview: vi.fn(),
  linkOutlookMail: vi.fn(),
  unlinkOutlookMail: vi.fn(),
  letMailSend: vi.fn(async () => {}),
}));
vi.mock("../lib/ipc", () => ({ ...ipc, onMailChanged: vi.fn(async () => () => {}) }));

import { OutlookMailConnection } from "./OutlookMailConnection";

const SAM = "sam@outlook.example";
const account = (over: Partial<MailAccount> = {}): MailAccount => ({
  source_id: `outlookmail:${SAM}`,
  provider: "outlook",
  owner: SAM,
  address: SAM,
  folders: [],
  last_synced_at: "2026-12-29T09:00:00Z",
  needs_reconnect: false,
  can_file: false,
  can_mark: false,
  can_send: false,
  can_rule: false,
  assistant: null,
  live: { reading: false, more: false, offline: false, error: null },
  ...over,
});

const report = vi.fn();
const show = async (list: MailAccount[], configured = true) => {
  ipc.mailOverview.mockResolvedValue(list);
  render(
    <ConnectorSummaryContext value={report}>
      <OutlookMailConnection configured={configured} refreshSignal={0} />
    </ConnectorSummaryContext>,
  );
  await act(async () => {});
};
const press = async (name: string) => {
  fireEvent.click(screen.getByRole("button", { name }));
  await act(async () => {});
};

beforeEach(() => {
  vi.clearAllMocks();
  ipc.linkOutlookMail.mockResolvedValue(SAM);
  ipc.unlinkOutlookMail.mockResolvedValue(undefined);
});
afterEach(cleanup);

describe("Outlook Mail in Settings", () => {
  it("links the first account and then another", async () => {
    await show([]);
    ipc.mailOverview.mockResolvedValue([account()]);
    await press("Link Outlook Mail");
    expect(ipc.linkOutlookMail).toHaveBeenCalledWith({ adding: true });
    expect(screen.getByText(SAM)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Link another Outlook account" })).toBeTruthy();
    expect(report).toHaveBeenLastCalledWith(
      "microsoft-mail",
      expect.objectContaining({ names: [SAM], attention: null }),
    );
  });

  it("shows Microsoft's mailboxes only", async () => {
    await show([account({ provider: "gmail", address: "sam@gmail.example" })]);
    expect(screen.queryByText("sam@gmail.example")).toBeNull();
  });

  it("asks for Microsoft sign-in first", async () => {
    await show([], false);
    expect(screen.queryByRole("button", { name: "Link Outlook Mail" })).toBeNull();
    expect(screen.getByText(/first to link Outlook Mail/)).toBeTruthy();
  });

  it("reconnects the account that is signed out, and says its mail is kept", async () => {
    await show([account({ needs_reconnect: true })]);
    expect(screen.getByText(/signed out/).textContent).toContain("is kept");
    await press(`Reconnect ${SAM}`);
    expect(ipc.linkOutlookMail).toHaveBeenCalledWith({ reconnect: SAM });
  });

  it("turns filing on by itself or with everything else, and not again once it is on", async () => {
    await show([account()]);
    expect(screen.getByText(/Not yet: filing, sending and rules/)).toBeTruthy();
    await press(`Turn on filing for ${SAM}`);
    expect(ipc.linkOutlookMail).toHaveBeenLastCalledWith({ reconnect: SAM, filing: true });
    const all = { filing: true, sending: true, rules: true };
    await press(`Turn on everything for ${SAM}`);
    expect(ipc.linkOutlookMail).toHaveBeenLastCalledWith({ reconnect: SAM, ...all });
    fireEvent.click(screen.getByRole("checkbox", { name: "Turn on everything" }));
    await press("Link another Outlook account");
    expect(ipc.linkOutlookMail).toHaveBeenLastCalledWith({ ...all, adding: true });
    cleanup();
    await show([account({ can_file: true })]);
    expect(screen.queryByRole("button", { name: /Turn on filing/ })).toBeNull();
  });

  it("shows why a sign-in failed", async () => {
    ipc.linkOutlookMail.mockRejectedValue("Microsoft didn't allow it.");
    await show([]);
    await press("Link Outlook Mail");
    expect(screen.getByText("Microsoft didn't allow it.")).toBeTruthy();
  });

  it("removes an account only after asking, and says where Microsoft's side is", async () => {
    await show([account()]);
    await press(`Remove the mail of ${SAM}`);
    expect(screen.getByRole("dialog").textContent).toContain("Your mailbox");
    expect(ipc.unlinkOutlookMail).not.toHaveBeenCalled();
    ipc.mailOverview.mockResolvedValue([]);
    await press("Remove");
    expect(ipc.unlinkOutlookMail).toHaveBeenCalledWith(SAM);
    expect(screen.getByRole("status").textContent).toContain(`Removed the mail of ${SAM}`);
    expect(screen.getByRole("link", { name: "account.live.com" })).toBeTruthy();
  });

  it("takes back that PM may send, only where that was turned on", async () => {
    await show([account()]);
    expect(screen.queryByRole("button", { name: /Turn off sending/ })).toBeNull();
    cleanup();
    await show([account({ can_send: true })]);
    await press(`Turn off sending from ${SAM}`);
    expect(ipc.letMailSend).toHaveBeenCalledWith(`outlookmail:${SAM}`, false);
  });
});
