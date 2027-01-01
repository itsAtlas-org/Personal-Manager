// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Calendar editing is turned on per Google account (#884). Each status offers exactly one action:
// turning it on asks Google, while switching it off and back is PM's alone and never opens a
// sign-in. A connect that asks for reading only turns editing off, and the note has to say so.

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CalendarOverview, EditingStatus } from "../lib/types";

const calendarOverview = vi.fn();
const enableCalendarEditing = vi.fn();
const setCalendarEditingPaused = vi.fn();
const enableOutlookEditing = vi.fn();
const setOutlookEditingPaused = vi.fn();
const connectGoogleCalendarAccount = vi.fn();
const connectOutlookCalendar = vi.fn();
const disconnectGoogleCalendarAccount = vi.fn();
const syncCalendar = vi.fn();
const setCalendarSelected = vi.fn();

vi.mock("../lib/ipc", () => ({
  calendarOverview: () => calendarOverview(),
  enableCalendarEditing: (...a: unknown[]) => enableCalendarEditing(...a),
  setCalendarEditingPaused: (...a: unknown[]) => setCalendarEditingPaused(...a),
  enableOutlookEditing: (...a: unknown[]) => enableOutlookEditing(...a),
  setOutlookEditingPaused: (...a: unknown[]) => setOutlookEditingPaused(...a),
  connectGoogleCalendarAccount: (...a: unknown[]) => connectGoogleCalendarAccount(...a),
  disconnectGoogleCalendarAccount: (...a: unknown[]) => disconnectGoogleCalendarAccount(...a),
  connectOutlookCalendar: (...a: unknown[]) => connectOutlookCalendar(...a),
  disconnectOutlookCalendar: vi.fn(),
  setCalendarSelected: (...a: unknown[]) => setCalendarSelected(...a),
  setCalendarQuiet: vi.fn(),
  setCalendarKind: vi.fn(),
  syncCalendar: () => syncCalendar(),
  googleSavedProjects: () => Promise.resolve([]),
}));

// Same stub the other component tests use: the <Button>s reach for `useTheme`, and the real
// ThemeProvider pulls in IPC.
vi.mock("../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({
    system: "daybook",
    mode: "dark",
    modePref: "system",
    modeSource: "system",
    accent: "ink",
    depth: "standard",
    autoLocation: "",
    teachVisible: true,
    setSystem: () => {},
    setModePref: () => {},
    setAccent: () => {},
    setDepth: () => {},
    setAutoLocation: () => {},
    setTeachVisible: () => {},
  }),
}));

// Developer mode off: the dev panel isn't what's under test.
vi.mock("../lib/capabilities", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useDevMode: () => ({ devMode: false, setDevMode: () => {} }),
}));

import { CalendarConnection } from "./CalendarConnection";
import { ConnectorSummaryContext, type ConnectorSummary } from "./connectorSummary";

const EMAIL = "me@example.com";
const ID = `gcal:${EMAIL}`;

function overview(editing: EditingStatus): CalendarOverview {
  return {
    google_client_configured: true,
    microsoft_client_configured: false,
    accounts: [
      {
        id: ID,
        provider: "google",
        email: EMAIL,
        label: EMAIL,
        state: "ok",
        last_synced_at: null,
      },
    ],
    calendars: [],
    last_sync: null,
    window_days: 21,
    mirror_start: "2026-09-09T00:00:00Z",
    mirror_end: "2027-11-09T00:00:00Z",
    history_ready: true,
    editing: { [ID]: editing },
    default_length: {},
    auto_meet: {},
    ask_access: {},
  };
}

beforeEach(() => {
  syncCalendar.mockResolvedValue(3);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

// An open explanation keeps its place as its text changes size.
if (!("ResizeObserver" in globalThis)) {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
}

describe("CalendarConnection editing switch", () => {
  it("offers to turn editing on, through Google, when it's off", async () => {
    calendarOverview.mockResolvedValueOnce(overview("off")).mockResolvedValue(overview("on"));
    enableCalendarEditing.mockResolvedValue("on");
    render(<CalendarConnection provider="google" />);
    fireEvent.click(await screen.findByRole("button", { name: "Turn on editing…" }));
    await waitFor(() => expect(enableCalendarEditing).toHaveBeenCalledWith(EMAIL));
    expect(await screen.findByText(`Editing is on for ${EMAIL}.`)).toBeTruthy();
    expect(await screen.findByRole("button", { name: "Turn off editing" })).toBeTruthy();
    expect(setCalendarEditingPaused).not.toHaveBeenCalled();
  });

  it("says what editing lets PM do, as the rest of #884 built it", async () => {
    calendarOverview.mockResolvedValue(overview("on"));
    render(<CalendarConnection provider="google" />);
    expect(await screen.findByText("PM can add, change and delete events.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "What does editing do?" }));
    expect(
      await screen.findByText(
        "Editing on: PM can create events on this account’s calendars, change, move and delete the events you can edit there, and reply to invitations or remove them.",
      ),
    ).toBeTruthy();
  });

  it("says the account stays read-only when Google's write box was left unticked", async () => {
    calendarOverview.mockResolvedValue(overview("off"));
    enableCalendarEditing.mockResolvedValue("off");
    render(<CalendarConnection provider="google" />);
    fireEvent.click(await screen.findByRole("button", { name: "Turn on editing…" }));
    expect(await screen.findByText(new RegExp(`so ${EMAIL} stays read-only`))).toBeTruthy();
  });

  it("switches editing off and back on without asking Google", async () => {
    calendarOverview.mockResolvedValueOnce(overview("on")).mockResolvedValue(overview("paused"));
    setCalendarEditingPaused.mockResolvedValue("paused");
    render(<CalendarConnection provider="google" />);
    fireEvent.click(await screen.findByRole("button", { name: "Turn off editing" }));
    await waitFor(() => expect(setCalendarEditingPaused).toHaveBeenCalledWith(EMAIL, true));
    fireEvent.click(await screen.findByRole("button", { name: "Turn editing back on" }));
    await waitFor(() => expect(setCalendarEditingPaused).toHaveBeenLastCalledWith(EMAIL, false));
    expect(enableCalendarEditing).not.toHaveBeenCalled();
  });

  it("asks Google again when the permission is gone", async () => {
    calendarOverview.mockResolvedValue(overview("needs_consent"));
    enableCalendarEditing.mockResolvedValue("on");
    render(<CalendarConnection provider="google" />);
    expect(await screen.findByText(/Google no longer lets PM change events/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Ask Google again…" }));
    await waitFor(() => expect(enableCalendarEditing).toHaveBeenCalledWith(EMAIL));
  });

  it("says when connecting again turned editing off", async () => {
    calendarOverview.mockResolvedValueOnce(overview("on")).mockResolvedValue(overview("off"));
    connectGoogleCalendarAccount.mockResolvedValue(overview("off").accounts[0]);
    render(<CalendarConnection provider="google" />);
    fireEvent.click(await screen.findByRole("button", { name: "Add another account" }));
    expect(
      await screen.findByText(
        `Connected. Synced 3 events. Editing is now off for ${EMAIL}, because connecting again only asks Google for reading. Turn it back on under the account.`,
      ),
    ).toBeTruthy();
  });

  // Editing reads "off" here (say a read-only reconnect cleared it), but Google's grant still has the
  // write scope: the note follows what the backend says the kept grant covers, not the status.
  it("names the kept calendar write permission after a disconnect that kept the grant", async () => {
    calendarOverview.mockResolvedValue(overview("off"));
    disconnectGoogleCalendarAccount.mockResolvedValue({
      kept_for: ["drive"],
      calendar_write: true,
    });
    const onGrantOutcome = vi.fn();
    render(<CalendarConnection provider="google" onGrantOutcome={onGrantOutcome} />);
    fireEvent.click(await screen.findByRole("button", { name: "Disconnect" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(
      Array.from(dialog.querySelectorAll("button")).find((b) => b.textContent === "Disconnect")!,
    );
    await waitFor(() =>
      expect(onGrantOutcome).toHaveBeenLastCalledWith({
        service: "calendar",
        email: EMAIL,
        keptFor: ["drive"],
        calendarWrite: true,
      }),
    );
  });

  it("says Waiting for Google only on the account being turned on", async () => {
    const other = "other@example.com";
    const two = overview("off");
    two.accounts.push({ ...two.accounts[0], id: `gcal:${other}`, email: other, label: other });
    two.editing[`gcal:${other}`] = "off";
    calendarOverview.mockResolvedValue(two);
    // Google's page stays open for the whole test.
    enableCalendarEditing.mockReturnValue(new Promise(() => {}));
    render(<CalendarConnection provider="google" />);
    const [first] = await screen.findAllByRole("button", { name: "Turn on editing…" });
    fireEvent.click(first);
    expect(await screen.findByRole("button", { name: "Waiting for Google…" })).toBeTruthy();
    // The other account's button keeps its label (disabled while the consent is open).
    const rest = screen.getAllByRole("button", { name: "Turn on editing…" });
    expect(rest).toHaveLength(1);
    expect((rest[0] as HTMLButtonElement).disabled).toBe(true);
  });

  const outlook = (editing: EditingStatus): CalendarOverview => ({
    ...overview("off"),
    microsoft_client_configured: true,
    accounts: [{ ...overview("off").accounts[0], id: `outlook:${EMAIL}`, provider: "microsoft" }],
    editing: { [`outlook:${EMAIL}`]: editing },
  });

  it("turns an Outlook account's editing on through Microsoft, and off in PM", async () => {
    calendarOverview.mockResolvedValueOnce(outlook("off")).mockResolvedValue(outlook("on"));
    enableOutlookEditing.mockResolvedValue("on");
    setOutlookEditingPaused.mockResolvedValue("paused");
    render(<CalendarConnection provider="microsoft" />);
    fireEvent.click(await screen.findByRole("button", { name: "Turn on editing…" }));
    await waitFor(() => expect(enableOutlookEditing).toHaveBeenCalledWith(EMAIL));
    fireEvent.click(await screen.findByRole("button", { name: "Turn off editing" }));
    await waitFor(() => expect(setOutlookEditingPaused).toHaveBeenCalledWith(EMAIL, true));
    expect(enableCalendarEditing).not.toHaveBeenCalled();
    expect(setCalendarEditingPaused).not.toHaveBeenCalled();
  });

  it("says an Outlook account stays read-only when Microsoft gave no permission", async () => {
    calendarOverview.mockResolvedValue(outlook("off"));
    enableOutlookEditing.mockResolvedValue("off");
    render(<CalendarConnection provider="microsoft" />);
    fireEvent.click(await screen.findByRole("button", { name: "Turn on editing…" }));
    expect(
      await screen.findByText(new RegExp(`Microsoft didn't.*${EMAIL} stays read-only`)),
    ).toBeTruthy();
  });

  const withShared = (role: string): CalendarOverview => ({
    ...outlook("on"),
    calendars: [
      {
        id: "team",
        source_id: `outlook:${EMAIL}`,
        provider: "microsoft",
        remote_id: "team",
        name: "Choir",
        color: null,
        selected: true,
        is_primary: false,
        quiet: false,
        kind: null,
        access_role: role,
        time_zone: null,
        default_reminders: [],
        conference_types: [],
        data_owner: null,
      },
    ],
  });

  it("asks Microsoft separately for the calendars somebody shared", async () => {
    calendarOverview
      .mockResolvedValueOnce(withShared("sharedWriter"))
      .mockResolvedValue(withShared("writer"));
    enableOutlookEditing.mockResolvedValue("on");
    render(<CalendarConnection provider="microsoft" />);
    await screen.findByText("Calendars shared with you");
    fireEvent.click(screen.getByRole("button", { name: "Turn on editing…" }));
    await waitFor(() => expect(enableOutlookEditing).toHaveBeenCalledWith(EMAIL, true));
    await waitFor(() => expect(screen.queryByText("Calendars shared with you")).toBeNull());
  });

  it("doesn't ask for them where there are none", async () => {
    calendarOverview.mockResolvedValue(withShared("writer"));
    render(<CalendarConnection provider="microsoft" />);
    await screen.findByRole("button", { name: "Turn off editing" });
    expect(screen.queryByText("Calendars shared with you")).toBeNull();
  });
});

// "Add another account" refuses a linked one, so an account that is signed out has a way in of its own.
describe("a signed-out calendar account", () => {
  const signedOut = (
    provider: "google" | "microsoft",
    editing: EditingStatus,
  ): CalendarOverview => {
    const id = provider === "google" ? ID : `outlook:${EMAIL}`;
    return {
      ...overview(editing),
      microsoft_client_configured: true,
      accounts: [{ ...overview(editing).accounts[0], id, provider, state: "unreachable" }],
      editing: { [id]: editing },
    };
  };
  const reconnect = async () =>
    fireEvent.click(await screen.findByRole("button", { name: `Reconnect ${EMAIL}` }));

  it("adds only an account that isn't linked", async () => {
    calendarOverview.mockResolvedValue(overview("on"));
    render(<CalendarConnection provider="google" />);
    const add = await screen.findByRole("button", { name: "Add another account" });
    expect(screen.queryByRole("button", { name: /^Reconnect/ })).toBeNull();
    fireEvent.click(add);
    await waitFor(() =>
      expect(connectGoogleCalendarAccount).toHaveBeenCalledWith(
        undefined,
        undefined,
        undefined,
        true,
      ),
    );
  });

  it("signs in again as that account, for reading where it only read", async () => {
    calendarOverview.mockResolvedValue(signedOut("google", "off"));
    render(<CalendarConnection provider="google" />);
    await reconnect();
    expect(await screen.findByText("Connected. Synced 3 events.")).toBeTruthy();
    expect(connectGoogleCalendarAccount).toHaveBeenCalledWith(
      undefined,
      undefined,
      undefined,
      undefined,
      EMAIL,
    );
    expect(enableCalendarEditing).not.toHaveBeenCalled();
  });

  it("asks for editing again where it was on, and leaves it off in PM where it was paused", async () => {
    calendarOverview.mockResolvedValue(signedOut("google", "paused"));
    enableCalendarEditing.mockResolvedValue("on");
    render(<CalendarConnection provider="google" />);
    await reconnect();
    await waitFor(() => expect(setCalendarEditingPaused).toHaveBeenCalledWith(EMAIL, true));
    expect(enableCalendarEditing).toHaveBeenCalledWith(EMAIL);
    expect(connectGoogleCalendarAccount).not.toHaveBeenCalled();
  });

  it("asks Microsoft for reading alone when it holds editing back", async () => {
    calendarOverview.mockResolvedValue(signedOut("microsoft", "on"));
    enableOutlookEditing.mockResolvedValue("off");
    render(<CalendarConnection provider="microsoft" />);
    await reconnect();
    expect(
      await screen.findByText(new RegExp(`Microsoft didn't.*${EMAIL} stays read-only`)),
    ).toBeTruthy();
    expect(connectOutlookCalendar).toHaveBeenCalledWith(undefined, EMAIL);
  });
});

// A tick used to run a full sync of every account and hold the whole panel until it finished, so
// unticking a big calendar could take a long while. Unticking needs no sync now (the backend takes the
// calendar's events out), and a tick's sync runs beside the panel rather than in front of it.
describe("CalendarConnection calendar ticks", () => {
  const withCalendar = (selected: boolean): CalendarOverview => ({
    ...overview("on"),
    calendars: [
      {
        id: `${ID}:team`,
        source_id: ID,
        provider: "google",
        remote_id: "team",
        name: "Team",
        color: null,
        selected,
        is_primary: false,
        quiet: false,
        kind: null,
        access_role: "owner",
        time_zone: null,
        default_reminders: [],
        conference_types: [],
        data_owner: null,
      },
    ],
  });
  it("unticks without a sync", async () => {
    calendarOverview.mockResolvedValue(withCalendar(true));
    setCalendarSelected.mockResolvedValue(undefined);
    render(<CalendarConnection provider="google" />);
    await screen.findByText("Team");
    fireEvent.click(screen.getAllByRole("checkbox")[0]);
    await waitFor(() => expect(setCalendarSelected).toHaveBeenCalledWith(`${ID}:team`, false));
    await waitFor(() =>
      expect(screen.getAllByRole("checkbox")[0]).toHaveProperty("disabled", false),
    );
    expect(syncCalendar).not.toHaveBeenCalled();
  });

  it("ticks, then syncs in the background with the boxes still usable", async () => {
    calendarOverview.mockResolvedValue(withCalendar(false));
    setCalendarSelected.mockResolvedValue(undefined);
    let finish: (n: number) => void = () => {};
    syncCalendar.mockReturnValue(new Promise<number>((r) => (finish = r)));
    render(<CalendarConnection provider="google" />);
    await screen.findByText("Team");
    fireEvent.click(screen.getAllByRole("checkbox")[0]);
    await waitFor(() => expect(syncCalendar).toHaveBeenCalledTimes(1));
    // The sync is still running: the box isn't held, and Sync now says what's happening.
    expect(screen.getAllByRole("checkbox")[0]).toHaveProperty("disabled", false);
    expect(screen.getByRole("button", { name: "Syncing…" })).toBeTruthy();
    finish(7);
    expect(await screen.findByText("Synced 7 events.")).toBeTruthy();
  });
});

it("tells the shut row its own accounts' newest sync, not another source's", async () => {
  const base = overview("off");
  calendarOverview.mockResolvedValue({
    ...base,
    accounts: [{ ...base.accounts[0], last_synced_at: "2026-11-01T08:00:00Z" }],
    last_sync: "2026-11-20T08:00:00Z",
  });
  const report = vi.fn<(key: string, summary: ConnectorSummary) => void>();
  render(
    <ConnectorSummaryContext.Provider value={report}>
      <CalendarConnection provider="google" />
    </ConnectorSummaryContext.Provider>,
  );
  await waitFor(() =>
    expect(report.mock.calls[report.mock.calls.length - 1]?.[1].lastSync).toBe(
      "2026-11-01T08:00:00Z",
    ),
  );
});
