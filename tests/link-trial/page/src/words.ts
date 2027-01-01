// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The engine's answers in plain words.

import type { Measured, Report, Status, WayId, WayResult, Why } from "./engine";
import type { LibId } from "./libs";

export const WAYS: Record<WayId, { name: string; about: string }> = {
  iroh: {
    name: "iroh",
    about: "A free public helper introduces the two computers, then it is out.",
  },
  iroh_alone: {
    name: "iroh, no helper",
    about: "The other computer calls this one at its own address.",
  },
  iroh_alone_turned: {
    name: "iroh, no helper, turned round",
    about: "The same, called from the other side.",
  },
  web_rtc: {
    name: "WebRTC",
    about: "What video calls use. A public server tells each side its address.",
  },
};

export const LIB_NAMES: Record<LibId, string> = {
  yjs: "Yjs",
  loro: "Loro",
  automerge: "Automerge",
};

const WHY: Record<Why, string> = {
  helper_unreachable: "The helper doesn't answer. Is this computer online?",
  other_away: "Waiting for the other computer. Its app has to be open.",
  no_direct_path:
    "You have met, but neither router lets the other through yet. Nothing is sent. Still trying.",
  direct_path_lost:
    "The direct connection went away. Nothing was sent another way. Looking for a new one.",
  dropped: "The connection ended. Calling again.",
  other_paused: "The other person went offline.",
  version: "The other computer has a different version of this app.",
  refused: "The other side didn't have the right code.",
  invite_expired: "This code is too old. Start again with a new one.",
};

export function phaseWords(status: Status): { title: string; text: string } {
  const why = status.why ? WHY[status.why] : "";
  switch (status.phase) {
    case "open":
      return status.route === "relay"
        ? {
            title: "Connected through the helper",
            text: "Encrypted. The helper passes it on and can't read it.",
          }
        : { title: "Connected directly", text: "Encrypted, straight from computer to computer." };
    case "met":
      return {
        title: "Looking for a direct way",
        text: why || "You have met. Opening a direct connection.",
      };
    case "looking":
      return { title: "Looking for the other computer", text: why };
    case "paused":
      return {
        title: "You are offline",
        text: "Nothing is sent or received. Your edits stay here.",
      };
    case "stopped":
      return { title: "Stopped", text: why };
  }
}

/** A way's fault in few words; the whole text goes in the results file. */
export function faultWords(result: WayResult): string {
  return result.way === "iroh" ? "No direct connection" : "Didn't connect";
}

/** The best way: only those that connected, by ping first and speed second. */
export function bestWay(ways: WayResult[]): WayId | null {
  const score = (m: Measured) =>
    2 * Math.log(Math.max(m.ping_usual, 1)) +
    Math.log(Math.max(m.ping_slow, 1)) -
    0.5 * Math.log(Math.max(Math.min(m.mbps_out, m.mbps_in), 0.1));
  const fit = ways.filter((w) => w.measured);
  fit.sort((a, b) => score(a.measured!) - score(b.measured!));
  return fit[0]?.way ?? null;
}

export function networkWords(report: Report): string[] {
  const one = (who: string, side: Report["host"]) => {
    const n = side.network;
    if (!n) return `${who}: not known.`;
    const bits = [
      n.ipv6 ? "has IPv6" : "no IPv6",
      n.udp ? "" : "blocks UDP, so no direct connection is possible",
      n.changing_doors
        ? "its router changes ports for each place, which makes direct connections hard"
        : "",
    ].filter(Boolean);
    return `${who}: ${bits.join(", ")}.`;
  };
  return [one("The computer that made the code", report.host), one("The other one", report.guest)];
}

export const ms = (n: number | null | undefined): string =>
  n === null || n === undefined ? "–" : n < 10 ? `${n.toFixed(1)} ms` : `${Math.round(n)} ms`;
export const seconds = (n: number | null | undefined): string =>
  n === null || n === undefined
    ? "–"
    : n < 9950
      ? `${(n / 1000).toFixed(1)} s`
      : `${Math.round(n / 1000)} s`;
export const size = (n: number): string =>
  n < 1000
    ? `${Math.round(n)} B`
    : n < 1e6
      ? `${(n / 1000).toFixed(1)} KB`
      : `${(n / 1e6).toFixed(1)} MB`;
export const speed = (n: number): string => `${n < 10 ? n.toFixed(1) : Math.round(n)} Mbit/s`;
