// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Settings › Connectors › Google › Gmail over a stubbed backend: made-up accounts only.

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MailAccount } from "../lib/types";
import type { GoogleGrantOutcome } from "../lib/googleGrantNote";
import { ConnectorSummaryContext } from "./connectorSummary";

const ipc = vi.hoisted(() => ({
  mailOverview: vi.fn(),
  linkGoogleMail: vi.fn(),
  unlinkGoogleMail: vi.fn(),
  googleSavedProjects: vi.fn(),
}));
vi.mock("../lib/ipc", () => ({
  ...ipc,
  onMailChanged: vi.fn(async () => () => {}),
  connectDrive: vi.fn(),
  connectGoogleCalendarAccount: vi.fn(),
}));

import { GoogleMailConnection } from "./GoogleMailConnection";

const SAM = "sam@gmail.example";
const account = (over: Partial<MailAccount> = {}): MailAccount => ({
  source_id: `gmail:${SAM}`,
  provider: "gmail",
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
function Host({ configured }: { configured: boolean }) {
  const [outcome, setOutcome] = useState<GoogleGrantOutcome | null>(null);
  return (
    <ConnectorSummaryContext value={report}>
      <GoogleMailConnection
        configured={configured}
        refreshSignal={0}
        grantOutcome={outcome}
        onGrantOutcome={setOutcome}
      />
    </ConnectorSummaryContext>
  );
}
const show = async (list: MailAccount[], configured = true) => {
  ipc.mailOverview.mockResolvedValue(list);
  render(<Host configured={configured} />);
  await act(async () => {});
};
const press = async (name: string) => {
  fireEvent.click(screen.getByRole("button", { name }));
  await act(async () => {});
};

beforeEach(() => {
  vi.clearAllMocks();
  ipc.linkGoogleMail.mockResolvedValue(SAM);
  ipc.googleSavedProjects.mockResolvedValue([]);
});
afterEach(cleanup);

describe("Gmail in Settings", () => {
  it("links the first account and then another", async () => {
    await show([]);
    ipc.mailOverview.mockResolvedValue([account()]);
    await press("Link Gmail");
    expect(ipc.linkGoogleMail).toHaveBeenCalledWith({ adding: true });
    expect(screen.getByText(SAM)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Link another Gmail account" })).toBeTruthy();
    expect(report).toHaveBeenLastCalledWith(
      "google-mail",
      expect.objectContaining({ names: [SAM], attention: null }),
    );
  });

  it("shows Google's mailboxes only: iCloud's are Apple's row", async () => {
    await show([account({ provider: "icloud", address: "sam@icloud.com" })]);
    expect(screen.queryByText("sam@icloud.com")).toBeNull();
  });

  it("asks for Google sign-in first, but takes an account's own project", async () => {
    await show([], false);
    expect(screen.queryByRole("button", { name: "Link Gmail" })).toBeNull();
    await press("Advanced Protection account? Use its own project →");
    fireEvent.change(screen.getByPlaceholderText(/Client ID/), { target: { value: "made-up" } });
    fireEvent.change(screen.getByPlaceholderText("Client secret"), { target: { value: "x" } });
    await press("Connect with this project");
    expect(ipc.linkGoogleMail).toHaveBeenCalledWith({
      clientId: "made-up",
      clientSecret: "x",
      projectOf: undefined,
    });
  });

  it("reconnects the account that is signed out, and says its mail is kept", async () => {
    await show([account({ needs_reconnect: true })]);
    expect(screen.getByText(/signed out/).textContent).toContain("is kept");
    await press(`Reconnect ${SAM}`);
    expect(ipc.linkGoogleMail).toHaveBeenCalledWith({ reconnect: SAM });
  });

  it("turns filing on for one account, and then offers it no more", async () => {
    await show([account()]);
    ipc.mailOverview.mockResolvedValue([account({ can_file: true })]);
    await press(`Turn on filing for ${SAM}`);
    expect(ipc.linkGoogleMail).toHaveBeenCalledWith({ reconnect: SAM, filing: true });
    expect(screen.queryByRole("button", { name: /Turn on filing/ })).toBeNull();
  });

  it("links with everything on when that is ticked, and offers the rest of it to a linked one", async () => {
    await show([]);
    fireEvent.click(screen.getByRole("checkbox", { name: "Turn on everything" }));
    ipc.mailOverview.mockResolvedValue([account({ can_file: true })]);
    await press("Link Gmail");
    const all = { filing: true, sending: true, rules: true };
    expect(ipc.linkGoogleMail).toHaveBeenLastCalledWith({ ...all, adding: true });
    expect(screen.getByText(/Not yet: sending and rules\./)).toBeTruthy();
    ipc.mailOverview.mockResolvedValue([
      account({ can_file: true, can_send: true, can_rule: true }),
    ]);
    await press(`Turn on everything for ${SAM}`);
    expect(ipc.linkGoogleMail).toHaveBeenLastCalledWith({ reconnect: SAM, ...all });
    expect(screen.queryByText(/Not yet/)).toBeNull();
  });

  it("asks a signed-out account to reconnect before anything else", async () => {
    await show([account({ needs_reconnect: true })]);
    expect(screen.queryByRole("button", { name: /Turn on filing/ })).toBeNull();
  });

  it("links to the Gmail API when it is off", async () => {
    const error = "The Gmail API isn't turned on in your Google Cloud project.";
    await show([account({ live: { reading: false, more: true, offline: false, error } })]);
    expect(screen.getByRole("link", { name: "Open the Gmail API" }).getAttribute("href")).toContain(
      "gmail.googleapis.com",
    );
  });

  it("removes an account only after asking, and says what keeps Google's access", async () => {
    ipc.unlinkGoogleMail.mockResolvedValue({ kept_for: ["calendar"], contacts_write: false });
    await show([account()]);
    await press(`Remove the mail of ${SAM}`);
    expect(screen.getByRole("dialog").textContent).toContain("Your mailbox stays as it is");
    expect(ipc.unlinkGoogleMail).not.toHaveBeenCalled();
    ipc.mailOverview.mockResolvedValue([]);
    await press("Remove");
    expect(ipc.unlinkGoogleMail).toHaveBeenCalledWith(SAM);
    expect(screen.getByRole("status").textContent).toContain(
      `Disconnected ${SAM} from Gmail. PM still uses this account for Google Calendar`,
    );
  });
});
