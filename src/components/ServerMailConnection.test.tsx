// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Settings › Connectors › Other email over a stubbed backend: made-up accounts and servers only.

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MailAccount } from "../lib/types";
import { ConnectorSummaryContext } from "./connectorSummary";

const ipc = vi.hoisted(() => ({
  mailOverview: vi.fn(),
  findMailServer: vi.fn(),
  linkServerMail: vi.fn(),
  unlinkServerMail: vi.fn(),
  letMailSend: vi.fn(),
}));
vi.mock("../lib/ipc", () => ({ ...ipc, onMailChanged: vi.fn(async () => () => {}) }));

import { ServerMailConnection } from "./ServerMailConnection";

const TOM = "tom@pier4.example";
const account = (over: Partial<MailAccount> = {}): MailAccount => ({
  source_id: `servermail:${TOM}`,
  provider: "server",
  owner: TOM,
  server: { place: "imap.pier4.example", name: "tom" },
  address: TOM,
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
const show = async (list: MailAccount[]) => {
  ipc.mailOverview.mockResolvedValue(list);
  render(
    <ConnectorSummaryContext value={report}>
      <ServerMailConnection />
    </ConnectorSummaryContext>,
  );
  await act(async () => {});
};
const press = async (name: string) => {
  fireEvent.click(screen.getByRole("button", { name }));
  await act(async () => {});
};
const field = (name: string) => screen.getByLabelText<HTMLInputElement>(name);
const type = (name: string, value: string) => fireEvent.change(field(name), { target: { value } });

beforeEach(() => {
  vi.clearAllMocks();
  ipc.findMailServer.mockResolvedValue({
    address: TOM,
    server: "imap.pier4.example",
    known: null,
  });
  ipc.linkServerMail.mockResolvedValue(TOM);
  ipc.unlinkServerMail.mockResolvedValue(undefined);
});
afterEach(cleanup);

describe("mail at another provider in Settings", () => {
  it("finds the server from the address, then links with a password", async () => {
    await show([]);
    type("Email address", ` ${TOM} `);
    await press("Next");
    expect(ipc.findMailServer).toHaveBeenCalledExactlyOnceWith(TOM);
    expect(field("Mail server (IMAP)").value).toBe("imap.pier4.example");
    expect(field("User name").value).toBe(TOM);
    expect(document.activeElement).toBe(field("Password"));
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Link" }).disabled).toBe(true);
    type("Password", "made up ");
    ipc.mailOverview.mockResolvedValue([account()]);
    await press("Link");
    // As typed: a space can belong to a password.
    expect(ipc.linkServerMail).toHaveBeenCalledExactlyOnceWith(
      TOM,
      "imap.pier4.example",
      TOM,
      "made up ",
    );
    expect(screen.getByText(TOM)).toBeTruthy();
    expect(field("Another email address").value).toBe("");
    expect(report).toHaveBeenLastCalledWith(
      "server-mail",
      expect.objectContaining({ names: [TOM], attention: null }),
    );
  });

  it("asks for the server's name where PM found none", async () => {
    ipc.findMailServer.mockResolvedValue({ address: TOM, server: null, known: null });
    await show([]);
    type("Email address", TOM);
    await press("Next");
    expect(screen.getByText(/PM found no mail server/)).toBeTruthy();
    expect(document.activeElement).toBe(field("Mail server (IMAP)"));
    type("Password", "made up");
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Link" }).disabled).toBe(true);
    type("Mail server (IMAP)", "post.pier4.example:1993");
    type("User name", "tom");
    await press("Link");
    expect(ipc.linkServerMail).toHaveBeenCalledWith(
      TOM,
      "post.pier4.example:1993",
      "tom",
      "made up",
    );
  });

  it.each([
    ["yahoo", /Yahoo wants an app password/],
    ["aol", /AOL wants an app password/],
    ["fastmail", /Basic plan has none/],
    ["gmx", /GMX lets PM in only after you turn on access/],
    ["web_de", /WEB\.DE lets PM in only after/],
    ["zoho", /Turn on IMAP in Zoho/],
    ["virgin", /Virgin Media wants an app password/],
  ])("says what %s wants before a password is typed", async (known, words) => {
    ipc.findMailServer.mockResolvedValue({ address: TOM, server: "imap.pier4.example", known });
    await show([]);
    type("Email address", TOM);
    await press("Next");
    expect(screen.getByText(words)).toBeTruthy();
  });

  it("says which provider can't be linked, and stays at the address", async () => {
    ipc.findMailServer.mockRejectedValue(
      "Tuta lets only its own apps read your mail, so PM can't.",
    );
    await show([]);
    type("Email address", "ann@tuta.example");
    await press("Next");
    expect(screen.getByText(/Tuta lets only its own apps/)).toBeTruthy();
    expect(field("Email address").value).toBe("ann@tuta.example");
    expect(screen.queryByLabelText("Password")).toBeNull();
  });

  it("keeps everything but the password when the server says no", async () => {
    ipc.linkServerMail.mockRejectedValue("The server didn't take this user name and password.");
    await show([]);
    type("Email address", TOM);
    await press("Next");
    type("User name", "tom");
    type("Password", "wrong");
    await press("Link");
    expect(screen.getByText(/didn't take this user name/)).toBeTruthy();
    expect(field("Password").value).toBe("");
    expect(field("User name").value).toBe("tom");
    await press("Back");
    expect(field("Email address").value).toBe(TOM);
  });

  it("signs in again with a new password, at the server it has", async () => {
    await show([account({ needs_reconnect: true })]);
    expect(screen.getByText(/didn’t take the password/).textContent).toContain("is kept");
    await press(`Reconnect ${TOM}`);
    expect(screen.queryByLabelText("Mail server (IMAP)")).toBeNull();
    type("New password", "made up");
    ipc.mailOverview.mockResolvedValue([account()]);
    await press("Reconnect");
    expect(ipc.linkServerMail).toHaveBeenCalledExactlyOnceWith(
      TOM,
      "imap.pier4.example",
      "tom",
      "made up",
    );
    expect(screen.queryByLabelText("New password")).toBeNull();
  });

  it("removes a mailbox only after asking", async () => {
    await show([account()]);
    await press(`Remove the mail of ${TOM}`);
    expect(screen.getByRole("dialog").textContent).toContain("Your mailbox stays as it is");
    expect(ipc.unlinkServerMail).not.toHaveBeenCalled();
    ipc.mailOverview.mockResolvedValue([]);
    await press("Remove");
    expect(ipc.unlinkServerMail).toHaveBeenCalledWith(TOM);
    expect(screen.getByRole("status").textContent).toContain(`Removed the mail of ${TOM}`);
  });

  it("turns sending off, and says where the server can't move mail", async () => {
    ipc.letMailSend.mockResolvedValue(undefined);
    await show([account({ can_send: true })]);
    expect(screen.getByText(/can’t move mail in one step/)).toBeTruthy();
    await press(`Turn off sending from ${TOM}`);
    expect(ipc.letMailSend).toHaveBeenCalledWith(`servermail:${TOM}`, false);
    cleanup();
    await show([account({ can_file: true })]);
    expect(screen.queryByText(/can’t move mail in one step/)).toBeNull();
  });

  it("shows no other company's mailboxes, and offers sending where a mail is written", async () => {
    await show([account(), account({ provider: "gmail", address: "mia-hale@gmail.com" })]);
    expect(screen.queryByText("mia-hale@gmail.com")).toBeNull();
    expect(screen.queryByRole("button", { name: /sending/i })).toBeNull();
  });
});
