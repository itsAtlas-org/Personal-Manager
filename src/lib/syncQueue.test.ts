// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as ipc from "./ipc";
import {
  dismissSyncResult,
  enqueueSync,
  readSyncQueue,
  resetSyncQueue,
  skipWaitingSyncs,
  syncItem,
  syncPhase,
} from "./syncQueue";

vi.mock("./ipc", () => ({
  calendarOverview: vi.fn(),
  driveSyncStatus: vi.fn(),
  localFolderSyncStatus: vi.fn(),
  mailOverview: vi.fn(),
  oneDriveSyncStatus: vi.fn(),
  syncCalendar: vi.fn(),
  syncContactsNow: vi.fn(),
  syncDrive: vi.fn(),
  syncIcloudContactsNow: vi.fn(),
  syncLocalFolder: vi.fn(),
  syncMailbox: vi.fn(),
  syncOneDrive: vi.fn(),
  syncOutlookContactsNow: vi.fn(),
}));

/** A promise a test ends itself. */
function held<T>() {
  let end!: (v: T) => void;
  let fail!: (e: unknown) => void;
  const promise = new Promise<T>((resolve, reject) => {
    end = resolve;
    fail = reject;
  });
  return { promise, end, fail };
}
const settle = () => vi.advanceTimersByTimeAsync(0);

const work = syncItem("calendar", "gcal:work@example.com", "Google Calendar (work)");
const home = syncItem("calendar", "gcal:home@example.com", "Google Calendar (home)");
const link = syncItem("calendar", "ics:1", "Holidays");
const drive = syncItem("drive", "work@example.com", "Google Drive (work)");
const folder = syncItem("folder", "notes", "Notes");
const gmail = syncItem("mail", "gmail:work@example.com", "Gmail (work)");
const inbox = syncItem("mail", "icloud:me@example.com", "iCloud Mail (me)");
const people = syncItem("google-contacts", "Work@example.com", "Google Contacts (work)");

const ids = (items: { id: string }[]) => items.map((i) => i.id);

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetAllMocks();
  vi.mocked(ipc.driveSyncStatus).mockResolvedValue({ running: false } as never);
  vi.mocked(ipc.localFolderSyncStatus).mockResolvedValue({ running: false } as never);
  vi.mocked(ipc.mailOverview).mockResolvedValue([]);
  vi.mocked(ipc.syncContactsNow).mockResolvedValue([]);
});
afterEach(() => {
  resetSyncQueue();
  vi.useRealTimers();
});

describe("the sync queue", () => {
  it("runs calendars, contacts, mail and files side by side, one at a time in each but all the mailboxes", async () => {
    const calendars = held<number>();
    const files = held<number>();
    const mail = held<void>();
    vi.mocked(ipc.syncCalendar).mockReturnValue(calendars.promise);
    vi.mocked(ipc.syncDrive).mockReturnValue(files.promise);
    vi.mocked(ipc.syncMailbox).mockReturnValueOnce(mail.promise).mockResolvedValue(undefined);

    enqueueSync([work, drive, folder, gmail, inbox]);
    expect(ids(readSyncQueue().running)).toEqual(ids([work, drive, gmail, inbox]));
    expect(ids(readSyncQueue().waiting)).toEqual(ids([folder]));
    expect(syncPhase(readSyncQueue(), folder.id)).toBe("waiting");
    expect(ipc.syncLocalFolder).not.toHaveBeenCalled();

    files.end(0);
    await settle();
    expect(ipc.syncLocalFolder).toHaveBeenCalledWith("notes");
    expect(ipc.syncMailbox).toHaveBeenLastCalledWith("icloud:me@example.com");
    expect(syncPhase(readSyncQueue(), inbox.id)).toBeNull();
    mail.end();
    await settle();
    calendars.end(3);
    await settle();
    expect(readSyncQueue()).toMatchObject({
      running: [],
      waiting: [],
      failed: [],
      total: 5,
      done: 5,
    });
  });

  it("asks for all the calendars that wait in one go", async () => {
    vi.mocked(ipc.syncCalendar).mockResolvedValue(1);
    enqueueSync([work, home, link]);
    await settle();
    expect(ipc.syncCalendar).toHaveBeenCalledTimes(1);
    expect(ipc.syncCalendar).toHaveBeenCalledWith([
      "gcal:work@example.com",
      "gcal:home@example.com",
      "ics:1",
    ]);
  });

  it("doesn't add what runs or waits already", async () => {
    const files = held<number>();
    vi.mocked(ipc.syncDrive).mockReturnValue(files.promise);
    enqueueSync([drive, folder]);
    enqueueSync([drive, folder, folder]);
    expect(readSyncQueue().total).toBe(2);
    expect(ipc.syncDrive).toHaveBeenCalledTimes(1);
  });

  it("holds the files lane until the backend's own run has ended", async () => {
    // Asked for while another file sync runs, the command answers at once.
    vi.mocked(ipc.syncDrive).mockResolvedValue(0);
    vi.mocked(ipc.driveSyncStatus).mockResolvedValue({ running: true } as never);
    enqueueSync([drive, folder]);
    await vi.advanceTimersByTimeAsync(5000);
    expect(ids(readSyncQueue().running)).toEqual([drive.id]);
    vi.mocked(ipc.driveSyncStatus).mockResolvedValue({ running: false } as never);
    await vi.advanceTimersByTimeAsync(1000);
    expect(ipc.syncLocalFolder).toHaveBeenCalled();
  });

  it("goes on after a failure, and says which one and why", async () => {
    vi.mocked(ipc.syncDrive).mockRejectedValue("Google said no.");
    enqueueSync([drive, folder]);
    await settle();
    expect(ipc.syncLocalFolder).toHaveBeenCalled();
    expect(readSyncQueue().failed).toEqual([{ ...drive, why: "Google said no." }]);
    // Tried again, it is no longer a failure.
    vi.mocked(ipc.syncDrive).mockResolvedValue(0);
    enqueueSync([drive]);
    await settle();
    expect(readSyncQueue().failed).toEqual([]);
  });

  it("blames the calendars that failed, not the whole batch", async () => {
    vi.mocked(ipc.syncCalendar).mockRejectedValue("The link answered 404.");
    vi.mocked(ipc.calendarOverview).mockResolvedValue({
      accounts: [
        { id: "gcal:work@example.com", state: "ok" },
        { id: "ics:1", state: "unreachable" },
      ],
    } as never);
    enqueueSync([work, link]);
    await settle();
    expect(readSyncQueue().failed).toEqual([{ ...link, why: "The link answered 404." }]);
  });

  it("reads what became of a mailbox and of an account's contacts", async () => {
    vi.mocked(ipc.syncMailbox).mockResolvedValue(undefined);
    vi.mocked(ipc.mailOverview).mockResolvedValue([
      { source_id: "gmail:work@example.com", needs_reconnect: true, live: {} },
    ] as never);
    vi.mocked(ipc.syncContactsNow).mockResolvedValue([
      { provider: "microsoft", account: "work@example.com", signed_out: true },
      { provider: "google", account: "work@example.com", signed_out: false, offline: true },
    ] as never);
    enqueueSync([gmail, people]);
    await settle();
    expect(readSyncQueue().failed.map((f) => [f.id, f.why])).toEqual(
      expect.arrayContaining([
        [gmail.id, "PM is signed out of it."],
        [people.id, "PM couldn't reach it."],
      ]),
    );
  });

  it("skips the rest and lets what runs finish", async () => {
    const files = held<number>();
    vi.mocked(ipc.syncDrive).mockReturnValue(files.promise);
    enqueueSync([drive, folder]);
    skipWaitingSyncs();
    expect(readSyncQueue()).toMatchObject({ waiting: [], total: 1 });
    files.end(0);
    await settle();
    expect(ipc.syncLocalFolder).not.toHaveBeenCalled();
    expect(readSyncQueue()).toMatchObject({ running: [], done: 1, total: 1 });
    dismissSyncResult();
    expect(readSyncQueue().total).toBe(0);
  });

  it("hears nothing from a sync that outlived the queue", async () => {
    const files = held<number>();
    vi.mocked(ipc.syncDrive).mockReturnValue(files.promise);
    enqueueSync([drive]);
    resetSyncQueue();
    files.fail("too late");
    await settle();
    expect(readSyncQueue()).toMatchObject({ failed: [], done: 0, total: 0 });
  });
});
