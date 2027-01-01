// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Settings › Connectors › Google › Search Google live, over a stubbed backend: made-up accounts only.

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GoogleGrantOutcome } from "../lib/googleGrantNote";
import type { GoogleLiveStatus } from "../lib/types";

const ipc = vi.hoisted(() => ({
  googleLiveStatus: vi.fn(),
  setGoogleLive: vi.fn(),
  linkGoogleLive: vi.fn(),
  checkGoogleLive: vi.fn(),
  leaveOutGoogleLive: vi.fn(),
  unlinkGoogleLive: vi.fn(),
}));
vi.mock("../lib/ipc", () => ipc);

import { GoogleLiveSearch } from "./GoogleLiveSearch";

const SAM = "sam@gmail.example";
const none: GoogleLiveStatus = { on: false, has_client: false, accounts: [] };
const linked: GoogleLiveStatus = {
  on: true,
  has_client: true,
  accounts: [{ email: SAM, parts: [{ part: "drive", state: "ok" }] }],
};

function Host() {
  const [outcome, setOutcome] = useState<GoogleGrantOutcome | null>(null);
  return <GoogleLiveSearch grantOutcome={outcome} onGrantOutcome={setOutcome} />;
}
const show = async (status: GoogleLiveStatus) => {
  ipc.googleLiveStatus.mockResolvedValue(status);
  await act(async () => void render(<Host />));
};
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const press = (name: string | RegExp) => act(async () => void fireEvent.click(button(name)));
const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

beforeEach(() => {
  vi.clearAllMocks();
  ipc.linkGoogleLive.mockResolvedValue(SAM);
  ipc.checkGoogleLive.mockResolvedValue(undefined);
  ipc.setGoogleLive.mockResolvedValue(undefined);
  ipc.leaveOutGoogleLive.mockResolvedValue(undefined);
  ipc.unlinkGoogleLive.mockResolvedValue({ kept_for: [], contacts_write: false });
});
afterEach(cleanup);

describe("searching Google live", () => {
  it("is off, with no switch, until an account is linked with a client", async () => {
    await show(none);
    expect(screen.queryByRole("switch")).toBeNull();
    expect(button("Link a Google account")).toHaveProperty("disabled", true);
    type("Client ID", " 1-a.apps.googleusercontent.com ");
    expect(button("Link a Google account")).toHaveProperty("disabled", true);
    type("Client secret", "made-up");
    ipc.googleLiveStatus.mockResolvedValue(linked);
    await press("Link a Google account");
    expect(ipc.linkGoogleLive).toHaveBeenCalledWith({
      parts: ["drive"],
      clientId: "1-a.apps.googleusercontent.com",
      clientSecret: "made-up",
      reconnect: undefined,
    });
    // Tried at once, so a service that is still off is named here.
    expect(ipc.checkGoogleLive.mock.calls).toEqual([[SAM, "drive"]]);
    expect(screen.getByText("It works: Google answered.")).toBeTruthy();
    expect(screen.getByRole("switch")).toBeTruthy();
    expect(screen.queryByLabelText("Client secret")).toBeNull();
  });

  it("says what Google is missing, and keeps the account", async () => {
    await show({ ...none, has_client: true });
    ipc.checkGoogleLive.mockRejectedValue("The Google Drive MCP API isn't turned on.");
    ipc.googleLiveStatus.mockResolvedValue({
      ...linked,
      accounts: [{ email: SAM, parts: [{ part: "drive", state: "error" }] }],
    });
    await press("Link a Google account");
    expect(screen.getByText(/isn't turned on/)).toBeTruthy();
    expect(screen.getByText(/Google refused the last search/)).toBeTruthy();
  });

  const box = (name: string, of = `What PM may search in ${SAM}`) =>
    within(screen.getByRole("group", { name: of })).getByLabelText(name);

  it("asks Google anew for a part that is ticked, and only PM for one that is not", async () => {
    await show(linked);
    // The last one goes by a disconnect.
    expect(box("Google Drive")).toHaveProperty("disabled", true);
    await act(async () => void fireEvent.click(box("Gmail")));
    expect(ipc.linkGoogleLive).toHaveBeenCalledWith({ parts: ["drive", "gmail"], reconnect: SAM });
    expect(ipc.checkGoogleLive).toHaveBeenCalledWith(SAM, "gmail");
    cleanup();
    await show({
      ...linked,
      accounts: [
        {
          email: SAM,
          parts: [
            { part: "drive", state: "ok" },
            { part: "calendar", state: "ok" },
          ],
        },
      ],
    });
    await act(async () => void fireEvent.click(box("Google Calendar")));
    expect(ipc.leaveOutGoogleLive).toHaveBeenCalledWith(SAM, "calendar");
  });

  it("links the next account with what is ticked for it, and names each service that fails", async () => {
    await show(linked);
    await act(
      async () => void fireEvent.click(box("Gmail", "What PM may search in the account you link")),
    );
    ipc.checkGoogleLive.mockImplementation((_: string, part: string) =>
      part === "gmail" ? Promise.reject("It isn't turned on.") : Promise.resolve(),
    );
    await press("Link another account");
    expect(ipc.linkGoogleLive).toHaveBeenCalledWith({
      parts: ["drive", "gmail"],
      reconnect: undefined,
    });
    expect(screen.getByText("Gmail: It isn't turned on.")).toBeTruthy();
  });

  it("turns off and on", async () => {
    await show(linked);
    await act(async () => void fireEvent.click(screen.getByRole("switch")));
    expect(ipc.setGoogleLive).toHaveBeenCalledWith(false);
  });

  it("offers a new sign-in to an account that is signed out", async () => {
    await show(linked);
    expect(screen.queryByRole("button", { name: /Reconnect/ })).toBeNull();
    cleanup();
    await show({
      ...linked,
      accounts: [
        {
          email: SAM,
          parts: [
            { part: "drive", state: "ok" },
            { part: "gmail", state: "unreachable" },
          ],
        },
      ],
    });
    await press(`Reconnect ${SAM}`);
    expect(ipc.linkGoogleLive).toHaveBeenCalledWith({ parts: ["drive", "gmail"], reconnect: SAM });
  });

  it("asks before it disconnects, and says what still uses the account", async () => {
    await show(linked);
    ipc.unlinkGoogleLive.mockResolvedValue({ kept_for: ["drive"], contacts_write: false });
    await press(`Disconnect ${SAM}`);
    expect(ipc.unlinkGoogleLive).not.toHaveBeenCalled();
    expect(screen.getByText(/the Client ID and secret you pasted here/)).toBeTruthy();
    await press("Disconnect");
    expect(ipc.unlinkGoogleLive).toHaveBeenCalledWith(SAM);
    expect(screen.getByText(/still uses this account for Google Drive/)).toBeTruthy();
  });
});
