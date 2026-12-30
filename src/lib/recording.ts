// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The meeting PM records or writes down (#1271), one for the app: Rust has it (`speech/recorder.rs`) and
// tells every window. Followed only while the Meetings mod runs, so without it nothing is asked.

import { useEffect, useSyncExternalStore } from "react";

import { useMeetingsOn } from "./dictation/on";
import { meetingStatus, onMeeting, onVoiceInputChanged } from "./ipc";
import { subscribeUntilCleanup } from "./subscribe";
import type { Meeting } from "./types";

let now: Meeting | null = null;
const listeners = new Set<() => void>();

/** What a command answered, or an event brought. */
export function showMeeting(meeting: Meeting | null): void {
  now = meeting;
  listeners.forEach((l) => l());
}

function subscribe(l: () => void): () => void {
  listeners.add(l);
  return () => listeners.delete(l);
}

/** Null until PM has said, and while the mod is off. */
export function useMeeting(): Meeting | null {
  return useSyncExternalStore(subscribe, () => now);
}

/** Keeps {@link useMeeting} up to date in this window. Mounted once. */
export function useFollowMeeting(): void {
  const on = useMeetingsOn();
  useEffect(() => {
    // Also while it is off: a recording that was going on is still written down.
    const off = subscribeUntilCleanup(() => onMeeting(showMeeting));
    return off;
  }, []);
  useEffect(() => {
    if (!on) return;
    let left = false;
    // It also takes up what PM's end cut short, or what waits in a vault that has just been opened.
    const ask = () => {
      meetingStatus()
        .then((meeting) => !left && showMeeting(meeting))
        .catch(() => {});
    };
    ask();
    const off = subscribeUntilCleanup(() => onVoiceInputChanged(ask));
    return () => {
      left = true;
      off();
    };
  }, [on]);
}

/** `1:02:07`, or `2:07` in the first hour. */
export function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const two = (n: number) => String(n).padStart(2, "0");
  const [h, m] = [Math.floor(s / 3600), Math.floor(s / 60) % 60];
  return h > 0 ? `${h}:${two(m)}:${two(s % 60)}` : `${m}:${two(s % 60)}`;
}

let openTab: (() => void) | null = null;

/** The main window says how it opens the Meetings tab. Returns the way to take that back. */
export function offerMeetingsTab(open: () => void): () => void {
  openTab = open;
  return () => {
    if (openTab === open) openTab = null;
  };
}

export const meetingsTab = (): (() => void) | null => openTab;
