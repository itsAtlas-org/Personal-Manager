// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What Settings › Connectors was asked to sync, and what has come of it. One queue for every kind of
// connector: calendars, contacts, mail and files each have a lane, the lanes run side by side, and
// inside a lane one thing goes at a time, but for the mailboxes, which all go together. Two calendars syncs would wait for each other in the backend
// anyway, and two file syncs would share one indexer and take as long as one after the other.
//
// It lives in the window, not in the page: leaving Settings stops nothing, and coming back shows how far
// it got. Reloading the window (which switching vaults does) drops it. PM's own syncs in the background
// aren't in it.

import { useEffect, useRef, useSyncExternalStore } from "react";
import {
  calendarOverview,
  driveSyncStatus,
  googleHealthAccounts,
  localFolderSyncStatus,
  mailOverview,
  oneDriveSyncStatus,
  syncCalendar,
  syncContactsNow,
  syncDrive,
  syncGoogleHealth,
  syncIcloudContactsNow,
  syncLocalFolder,
  syncMailbox,
  syncOneDrive,
  syncOutlookContactsNow,
} from "./ipc";
import { onTeardown } from "./teardown";
import type { ContactsSyncStatus } from "./types";
import { say } from "../kit/lib/words";

export type SyncService =
  | "calendar"
  | "google-contacts"
  | "outlook-contacts"
  | "icloud-contacts"
  | "mail"
  | "health"
  | "drive"
  | "onedrive"
  | "folder";

/** One thing with a "Sync now": an account's calendars, a mailbox, a folder. */
export interface SyncItem {
  /** `<service>:<target>`, the target being what the backend calls it. */
  id: string;
  /** As the queue's line names it: "Google Calendar (me@example.com)". */
  name: string;
}

export interface SyncRunning extends SyncItem {
  /** When it began, epoch ms. */
  since: number;
}

export interface SyncFailure extends SyncItem {
  why: string;
}

export interface SyncQueueState {
  running: SyncRunning[];
  waiting: SyncItem[];
  /** What didn't work since the queue was last empty, or until it is tried again. */
  failed: SyncFailure[];
  /** Of this round: how many were asked for, and how many have ended. */
  total: number;
  done: number;
}

export type SyncLane = "calendar" | "contacts" | "mail" | "health" | "files";

const LANES: Record<SyncService, SyncLane> = {
  calendar: "calendar",
  "google-contacts": "contacts",
  "outlook-contacts": "contacts",
  "icloud-contacts": "contacts",
  mail: "mail",
  health: "health",
  drive: "files",
  onedrive: "files",
  folder: "files",
};

export const syncItem = (service: SyncService, target: string, name: string): SyncItem => ({
  id: `${service}:${target}`,
  name,
});

const serviceOf = (id: string) => id.slice(0, id.indexOf(":")) as SyncService;
const targetOf = (id: string) => id.slice(id.indexOf(":") + 1);
export const laneOf = (item: SyncItem) => LANES[serviceOf(item.id)];
/** What an item waits behind: another of its lane. Each mailbox has its own server and its own reading. */
const turnOf = (item: SyncItem) => (laneOf(item) === "mail" ? item.id : laneOf(item));

/** What went wrong, by target; nothing for the ones that worked. */
type Outcome = Record<string, string>;

/** How often a lane looks whether a file sync has ended. */
const LOOK_EVERY = 1000;

async function syncCalendars(targets: string[]): Promise<Outcome> {
  try {
    await syncCalendar(targets);
    return {};
  } catch (e) {
    const said = String(e);
    // One answer for all of them: which accounts it is about is in their states.
    const accounts = await calendarOverview().then(
      (o) => o.accounts,
      () => null,
    );
    const bad = targets.filter((t) => accounts?.find((a) => a.id === t)?.state !== "ok");
    const blamed = bad.length > 0 ? bad : targets;
    return Object.fromEntries(
      blamed.map((t) => [
        t,
        blamed.length === 1 ? said : say("PM couldn't read them all. {said}", { said }),
      ]),
    );
  }
}

async function syncContacts(
  read: (account: string) => Promise<ContactsSyncStatus[]>,
  provider: string,
  account: string,
): Promise<Outcome> {
  const all = await read(account);
  const now = all.find(
    (s) => s.provider === provider && s.account.toLowerCase() === account.toLowerCase(),
  );
  const why = now?.signed_out
    ? say("PM is signed out of it.")
    : (now?.error ?? (now?.offline ? say("PM couldn't reach it.") : null));
  return why ? { [account]: why } : {};
}

async function syncMail(sourceId: string): Promise<Outcome> {
  await syncMailbox(sourceId);
  const account = (await mailOverview()).find((a) => a.source_id === sourceId);
  const why = account?.needs_reconnect
    ? say("PM is signed out of it.")
    : (account?.live.error ?? (account?.live.offline ? say("PM couldn't reach it.") : null));
  return why ? { [sourceId]: why } : {};
}

async function syncHealth(email: string): Promise<Outcome> {
  await syncGoogleHealth(email);
  const account = (await googleHealthAccounts()).find((a) => a.email === email);
  const why = account?.needs_reconnect ? say("PM is signed out of it.") : account?.error;
  return why ? { [email]: why } : {};
}

/** A file sync that is asked for while another runs answers at once and joins that one's queue, so its
 *  end is when nothing runs any more. */
async function syncFiles(
  start: () => Promise<unknown>,
  status: () => Promise<{ running: boolean }>,
): Promise<Outcome> {
  await start();
  while ((await status()).running) await new Promise((r) => setTimeout(r, LOOK_EVERY));
  return {};
}

function run(service: SyncService, targets: string[]): Promise<Outcome> {
  const target = targets[0];
  switch (service) {
    case "calendar":
      return syncCalendars(targets);
    case "google-contacts":
      return syncContacts(syncContactsNow, "google", target);
    case "outlook-contacts":
      return syncContacts(syncOutlookContactsNow, "microsoft", target);
    case "icloud-contacts":
      return syncContacts(syncIcloudContactsNow, "icloud", target);
    case "mail":
      return syncMail(target);
    case "health":
      return syncHealth(target);
    case "drive":
      return syncFiles(() => syncDrive(target), driveSyncStatus);
    case "onedrive":
      return syncFiles(() => syncOneDrive(target), oneDriveSyncStatus);
    case "folder":
      return syncFiles(() => syncLocalFolder(target), localFolderSyncStatus);
  }
}

const EMPTY: SyncQueueState = { running: [], waiting: [], failed: [], total: 0, done: 0 };
let state = EMPTY;
/** Goes up when the queue is thrown away: what still runs then has nobody to tell. */
let round = 0;
const listeners = new Set<() => void>();

function put(next: Partial<SyncQueueState>) {
  state = { ...state, ...next };
  for (const listener of listeners) listener();
}

/** Start what can start: every mailbox, and the first in line of every other lane with nothing running. */
function advance() {
  const busy = new Set(state.running.map(turnOf));
  for (const first of state.waiting) {
    const lane = laneOf(first);
    if (busy.has(turnOf(first))) continue;
    busy.add(turnOf(first));
    // The calendars go together: the backend reads several at once by itself.
    const batch = lane === "calendar" ? state.waiting.filter((i) => laneOf(i) === lane) : [first];
    void start(batch);
  }
}

async function start(batch: SyncItem[]) {
  const ids = new Set(batch.map((i) => i.id));
  const mine = round;
  const since = Date.now();
  put({
    waiting: state.waiting.filter((i) => !ids.has(i.id)),
    running: [...state.running, ...batch.map((i) => ({ ...i, since }))],
  });
  const targets = batch.map((i) => targetOf(i.id));
  let outcome: Outcome;
  try {
    outcome = await run(serviceOf(batch[0].id), targets);
  } catch (e) {
    outcome = Object.fromEntries(targets.map((t) => [t, String(e)]));
  }
  if (mine !== round) return;
  put({
    running: state.running.filter((i) => !ids.has(i.id)),
    done: state.done + batch.length,
    failed: [
      ...state.failed,
      ...batch.flatMap((i) => {
        const why = outcome[targetOf(i.id)];
        return why ? [{ ...i, why }] : [];
      }),
    ],
  });
  advance();
}

/** Sync these, each as soon as its lane is free. One that runs or waits already isn't added twice. */
export function enqueueSync(items: SyncItem[]) {
  const there = new Set([...state.running, ...state.waiting].map((i) => i.id));
  const fresh = items
    .filter((i) => !there.has(i.id) && there.add(i.id))
    .map(({ id, name }) => ({ id, name }));
  if (fresh.length === 0) return;
  const again = new Set(fresh.map((i) => i.id));
  const idle = state.running.length + state.waiting.length === 0;
  put({
    waiting: [...state.waiting, ...fresh],
    failed: idle ? [] : state.failed.filter((f) => !again.has(f.id)),
    total: (idle ? 0 : state.total) + fresh.length,
    done: idle ? 0 : state.done,
  });
  advance();
}

/** Take out what hasn't begun. What runs goes on to its end. */
export function skipWaitingSyncs() {
  put({ waiting: [], total: state.total - state.waiting.length });
}

/** Forget how the last round went. */
export function dismissSyncResult() {
  if (state.running.length + state.waiting.length === 0) put(EMPTY);
}

/** Throw the queue away. */
export function resetSyncQueue() {
  round += 1;
  put(EMPTY);
}
onTeardown(resetSyncQueue);

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const readSyncQueue = () => state;

/** The queue, live. */
export const useSyncQueue = (): SyncQueueState => useSyncExternalStore(subscribe, readSyncQueue);

/** Call `onEnd` when a sync of `service` ends, however it went: its block reads its accounts again. */
export function useSyncEnd(service: SyncService, onEnd: () => void) {
  const { running } = useSyncQueue();
  const mine = running
    .filter((i) => serviceOf(i.id) === service)
    .map((i) => i.id)
    .join("\n");
  const before = useRef(mine);
  const latest = useRef(onEnd);
  useEffect(() => {
    latest.current = onEnd;
  });
  useEffect(() => {
    const had = before.current;
    before.current = mine;
    if (had !== "" && had !== mine) latest.current();
  }, [mine]);
}

/** Why the last sync of one of these didn't work, or null. */
export function useSyncFailure(service: SyncService, targets: string[]): string | null {
  const ids = targets.map((t) => `${service}:${t}`);
  return useSyncQueue().failed.find((f) => ids.includes(f.id))?.why ?? null;
}

/** What the queue is doing with one thing. */
export function syncPhase(queue: SyncQueueState, id: string): "running" | "waiting" | null {
  if (queue.running.some((i) => i.id === id)) return "running";
  return queue.waiting.some((i) => i.id === id) ? "waiting" : null;
}
