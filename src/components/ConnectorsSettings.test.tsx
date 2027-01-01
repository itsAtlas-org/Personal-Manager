// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// @vitest-environment jsdom
// The Connectors page as a whole: one button that syncs everything, one for each thing, and the same blocks
// sorted by company or by kind.

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as ipc from "../lib/ipc";
import { resetSyncQueue } from "../lib/syncQueue";
import { ConnectorsSettings } from "./ConnectorsSettings";
import { CONNECTOR_ANCHORS } from "./settings/registry";

const ANA = "ana@example.com";
const BEN = "ben@example.com";
const MIA = "mia@icloud.com";
const THEN = "2026-12-29T09:00:00Z";

vi.mock("../lib/ipc", async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown>>();
  // Every listener is quiet, every command a mock: what a test doesn't answer is never answered.
  return Object.fromEntries(
    Object.entries(real).map(([name, value]) => [
      name,
      typeof value !== "function"
        ? value
        : name.startsWith("on") && name[2] === name[2].toUpperCase()
          ? () => Promise.resolve(() => {})
          : vi.fn(),
    ]),
  );
});

vi.mock("../lib/capabilities", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useDevMode: () => ({ devMode: false, setDevMode: () => {} }),
}));

vi.mock("../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({ system: "daybook", mode: "dark", accent: "ink", depth: "standard" }),
}));

const calendarAccount = (id: string, provider: string, email: string | null) => ({
  id,
  provider,
  email,
  label: email ?? "Holidays",
  state: "ok",
  last_synced_at: THEN,
});
const drive = (email: string, last_synced_at: string | null) => ({
  email,
  state: "ok",
  indexed: 12,
  last_synced_at,
  has_sheets_scope: true,
});
const folder = (key: string, label: string, icloud: boolean) => ({
  key,
  path: `/home/ana/${label}`,
  label,
  state: "ok",
  last_synced_at: THEN,
  indexed: 3,
  present: true,
  exclude: [],
  inside: null,
  contains: null,
  twice: false,
  icloud,
  download: null,
  cloud_only: { files: 0, bytes: 0 },
});
const idle = { running: false, queued: [], queued_all: false, last_report: null };

beforeEach(() => {
  localStorage.clear();
  vi.resetAllMocks();
  const answers: Record<string, unknown> = {
    calendarOverview: {
      google_client_configured: true,
      microsoft_client_configured: false,
      accounts: [
        calendarAccount(`gcal:${ANA}`, "google", ANA),
        calendarAccount(`icloudcal:${MIA}`, "icloud", MIA),
        calendarAccount("ics:1", "other", null),
        calendarAccount("ics:2", "apple", null),
      ],
      calendars: [],
      editing: {},
      last_sync: THEN,
    },
    driveStatus: {
      oauth_client_configured: true,
      accounts: [drive(ANA, THEN), drive(BEN, null)],
    },
    oneDriveStatus: { oauth_client_configured: false, accounts: [] },
    listIcsFeeds: [
      { id: "ics:1", label: "Holidays", provider: "other" },
      { id: "ics:2", label: "Family", provider: "apple" },
    ],
    listDuplicateFeeds: [],
    accountsNotEverything: [
      { company: "google", email: ANA, left: [{ service: "contacts", linked: false }] },
    ],
    listLocalFolders: [folder("k1", "Notes", false), folder("k2", "iCloud Drive", true)],
    icloudDrive: { system: "macos", path: "/home/ana/iCloud Drive" },
    mailOverview: [
      {
        source_id: `gmail:${ANA}`,
        provider: "gmail",
        owner: ANA,
        address: ANA,
        folders: [],
        last_synced_at: THEN,
        needs_reconnect: false,
        can_file: true,
        can_mark: true,
        live: { reading: false, more: false, offline: false, error: null },
      },
    ],
    icloudAccountsStatus: [
      {
        apple_id: MIA,
        contacts: false,
        calendar: true,
        mail: false,
        has_password: true,
        needs_reconnect: false,
      },
    ],
    contactsGoogleStatus: [],
    contactsSyncStatus: [],
    listContactsChangesToCheck: [],
    googleSavedProjects: [],
    googleLiveStatus: { on: false, has_client: false, accounts: [] },
    driveSyncStatus: idle,
    oneDriveSyncStatus: idle,
    localFolderSyncStatus: idle,
    syncCalendar: 4,
    syncDrive: 0,
    syncLocalFolder: 0,
    syncMailbox: undefined,
  };
  for (const [name, answer] of Object.entries(answers))
    vi.mocked(ipc[name as keyof typeof ipc] as () => Promise<unknown>).mockResolvedValue(answer);
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = () => {};
});
afterEach(() => {
  cleanup();
  resetSyncQueue();
});

const page = async () => {
  render(<ConnectorsSettings indexingSpeed="fast" onChangeIndexingSpeed={() => {}} />);
  await waitFor(() => expect(button("Sync everything").disabled).toBe(false));
  await act(async () => {});
};
const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>("button", { name });
const press = async (el: HTMLElement) => {
  fireEvent.click(el);
  await act(async () => {});
};
const row = (anchor: string) => document.getElementById(anchor)!;
const openRow = (anchor: string) =>
  press(within(row(anchor)).getByRole("button", { name: /^(Manage|Set up) / }));

describe("Sync everything", () => {
  it("asks once for each thing that can be synced as it stands, whichever way it is sorted", async () => {
    await page();
    await press(button("Sync everything"));
    await waitFor(() =>
      expect(vi.mocked(ipc.syncLocalFolder).mock.calls.flat().sort()).toEqual(["k1", "k2"]),
    );
    expect(vi.mocked(ipc.syncCalendar).mock.calls).toHaveLength(1);
    expect([...vi.mocked(ipc.syncCalendar).mock.calls[0][0]!].sort()).toEqual([
      `gcal:${ANA}`,
      `icloudcal:${MIA}`,
      "ics:1",
      "ics:2",
    ]);
    expect(ipc.syncMailbox).toHaveBeenCalledWith(`gmail:${ANA}`);
    // The other Drive waits until somebody has chosen what to index.
    expect(vi.mocked(ipc.syncDrive).mock.calls).toEqual([[ANA]]);
    expect(await screen.findByText("Everything is synced (8).")).toBeTruthy();

    vi.mocked(ipc.syncCalendar).mockClear();
    await press(button("By kind"));
    await waitFor(() => expect(button("Sync everything").disabled).toBe(false));
    await waitFor(() => expect(row(CONNECTOR_ANCHORS.calendars)).toBeTruthy());
    await press(button("Sync everything"));
    await waitFor(() => expect(screen.getByText("Everything is synced (8).")).toBeTruthy());
    expect(vi.mocked(ipc.syncCalendar).mock.calls[0][0]).toHaveLength(4);
  });

  it("says what is being synced and what waits, and what didn't work, with a way to try again", async () => {
    let fail!: (e: unknown) => void;
    vi.mocked(ipc.syncDrive).mockReturnValueOnce(new Promise((_, reject) => (fail = reject)));
    await page();
    await press(button("Sync everything"));
    const line = screen.getAllByRole("status").find((s) => s.className === "conn-queue")!;
    expect(line.textContent).toContain(`FilesGoogle Drive (${ANA})then 2 more`);
    expect(button(/^Syncing… \d of 8$/).disabled).toBe(true);

    await act(async () => fail("Google said no."));
    expect(await screen.findByText("7 of 8 synced.")).toBeTruthy();
    expect(line.textContent).toContain(`Google Drive (${ANA}): Google said no.`);

    await press(within(line).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(ipc.syncDrive).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(line.textContent).toBe(""));
  });
});

describe("one thing's own sync", () => {
  it("is on its tile and asks for that alone", async () => {
    await page();
    await openRow(CONNECTOR_ANCHORS.google);
    await press(button(`Sync Google Calendar (${ANA})`));
    expect(vi.mocked(ipc.syncCalendar).mock.calls).toEqual([[[`gcal:${ANA}`]]]);
    expect(ipc.syncMailbox).not.toHaveBeenCalled();
  });

  it("is on iCloud Drive in the Apple row, though its folder is in the list of folders", async () => {
    await page();
    await press(button("Sync Apple (iCloud)"));
    await waitFor(() => expect(vi.mocked(ipc.syncLocalFolder).mock.calls).toEqual([["k2"]]));
    expect(vi.mocked(ipc.syncCalendar).mock.calls).toEqual([[[`icloudcal:${MIA}`, "ics:2"]]]);
  });

  it("is on a company's row for all it has", async () => {
    await page();
    await press(button("Sync Google"));
    expect(vi.mocked(ipc.syncCalendar).mock.calls).toEqual([[[`gcal:${ANA}`]]]);
    expect(ipc.syncMailbox).toHaveBeenCalledWith(`gmail:${ANA}`);
    expect(ipc.syncLocalFolder).not.toHaveBeenCalled();
  });
});

describe("sorted by kind", () => {
  const kinds = async () => {
    await page();
    await press(button("By kind"));
    await waitFor(() => expect(button("Sync everything").disabled).toBe(false));
  };

  it("has a row for each kind, remembers the choice and puts links and folders where they belong", async () => {
    await kinds();
    expect(screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual(
      expect.arrayContaining(["Calendar", "Contacts", "Files and cloud storage", "Email"]),
    );
    expect(document.getElementById("sec-connectors-apple-contacts")).toBeTruthy();
    expect(row(CONNECTOR_ANCHORS.calendars).textContent).toContain("Family");
    expect(row(CONNECTOR_ANCHORS.calendars).contains(row(CONNECTOR_ANCHORS.links))).toBe(true);
    expect(row(CONNECTOR_ANCHORS.files).textContent).toContain("/home/ana/Notes");
    cleanup();
    await page();
    expect(button("By kind").getAttribute("aria-pressed")).toBe("true");
  });

  it("shows every company's accounts beside each other and opens one at a time", async () => {
    await kinds();
    await openRow(CONNECTOR_ANCHORS.calendars);
    const here = within(row(CONNECTOR_ANCHORS.calendars));
    const mia = here.getByRole("button", { name: new RegExp(`^${MIA}.*Apple`) });
    await press(here.getByRole("button", { name: new RegExp(`^${ANA}.*Google`) }));
    expect(here.getByRole("button", { name: "Disconnect" })).toBeTruthy();
    await press(mia);
    expect(here.queryByRole("button", { name: "Disconnect" })).toBeNull();
    expect(here.getByRole("button", { name: "Remove calendars" })).toBeTruthy();
  });

  it("lets an Apple account PM has already be switched on for another kind", async () => {
    await kinds();
    await openRow(CONNECTOR_ANCHORS.mail);
    const here = within(row(CONNECTOR_ANCHORS.mail));
    vi.mocked(ipc.turnOnIcloudMail).mockResolvedValue({ outcome: "done" } as never);
    await press(here.getByRole("button", { name: /^iCloud Mail/ }));
    await press(here.getByRole("button", { name: "Turn on Mail" }));
    expect(ipc.turnOnIcloudMail).toHaveBeenCalledWith(MIA, null);
  });

  it("offers a missing sign-in where it is needed", async () => {
    await kinds();
    await openRow(CONNECTOR_ANCHORS.files);
    const here = within(row(CONNECTOR_ANCHORS.files));
    await press(here.getByRole("button", { name: /^OneDrive/ }));
    expect(here.getByText(/Set up/).textContent).toContain("Microsoft sign-in");
    expect(here.getByLabelText("Application (client) ID")).toBeTruthy();
  });

  it("opens what a link lands on", async () => {
    await kinds();
    await openRow(CONNECTOR_ANCHORS.mail);
    await act(async () => {
      document.getElementById(CONNECTOR_ANCHORS.googleMail)!.classList.add("pm-locate");
    });
    const gmail = within(row(CONNECTOR_ANCHORS.mail)).getByRole("button", {
      name: new RegExp(`^${ANA}.*Google`),
    });
    expect(gmail.getAttribute("aria-expanded")).toBe("true");
  });
});
