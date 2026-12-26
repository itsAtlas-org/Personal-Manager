// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The words of Settings → Developer's kit that are the page's own: what a section says while developer
// mode is off, and each limit's label with how its number is said. The figures are PM's (`devKitInfo`).

import { formatBytes } from "../../lib/format";
import type { KitLimits } from "../../lib/modsTypes";

/** What a kit section says while developer mode is off (the backend refuses the read then). */
export const OFF_HINT = "Turn developer mode on above to see this.";

/** What a developer must know about a mod page's scripts, said whether or not developer mode is on:
 *  the sealed frame's scheme sends no cross-origin headers, so only classic scripts load. */
export const CLASSIC_SCRIPT_NOTE =
  "A mod's page runs in a sealed frame that loads classic scripts only. A module script (type=\"module\") or a crossorigin attribute will not load there, so build the page as one classic bundle (an IIFE), as PM's own mods are.";

const count = (n: number) => String(n);

/** A figure the backend gives in milliseconds, said in whole seconds when it is one ("30 s"). */
const seconds = (ms: number) => (ms % 1000 === 0 ? `${ms / 1000} s` : `${ms} ms`);

/** A limit's label and how its number is said. Every key of `KitLimits` has one (a compile error
 *  otherwise), so a limit the backend adds can't ship unlabelled. */
export const LIMIT_ROWS: Record<keyof KitLimits, { label: string; say: (n: number) => string }> = {
  callsPerSecond: { label: "Calls per second, sustained", say: count },
  callBurst: { label: "Calls at once after a quiet spell", say: count },
  maxInFlight: { label: "Calls running at the same time", say: count },
  maxArgsBytes: { label: "Largest call, as sent", say: formatBytes },
  maxResultBytes: { label: "Largest answer", say: formatBytes },
  maxBinaryResultBytes: { label: "Largest binary answer", say: formatBytes },
  maxDocsPerCall: { label: "Documents one call may name or return", say: count },
  storageQuotaBytes: { label: "A mod's own storage", say: formatBytes },
  storageGrowthPerSecond: { label: "Storage-growing writes per second", say: count },
  storageGrowthBurst: { label: "Storage-growing writes after a quiet spell", say: count },
  eventWindow: { label: "Events sent and not yet acknowledged", say: count },
  maxEventBytes: { label: "Largest event", say: formatBytes },
  maxIdsPerEvent: { label: "Ids in one deletion event", say: count },
  eventCoalesceMs: { label: "Wait before announcing a burst", say: (n) => `${n} ms` },
  maxPendingIds: { label: "Ids held while a burst settles", say: count },
  callTimeoutMs: { label: "Longest a call may wait before it is stopped", say: seconds },
  aiMaxInFlight: { label: "AI requests running at the same time", say: count },
  aiCallsPerMinute: { label: "AI requests per minute, sustained", say: count },
  aiCallBurst: { label: "AI requests at once after a quiet spell", say: count },
  maxAiPromptBytes: { label: "Largest AI prompt", say: formatBytes },
  maxAiMessages: { label: "Messages in one AI request", say: count },
  maxAiOutputTokens: { label: "Most an AI answer may be asked to write, in tokens", say: count },
  netMaxInFlight: { label: "Web requests running at the same time", say: count },
  netFetchesPerSecond: { label: "Web requests per second, sustained", say: count },
  netFetchBurst: { label: "Web requests at once after a quiet spell", say: count },
  maxFetchRequestBytes: { label: "Largest web request body", say: formatBytes },
  maxFetchResponseBytes: { label: "Largest web answer", say: formatBytes },
  fetchConnectTimeoutMs: { label: "Longest wait to connect to a website", say: seconds },
  fetchTotalTimeoutMs: { label: "Longest a whole web request may take", say: seconds },
  maxFetchRedirects: { label: "Redirects a web request follows", say: count },
  notifyMaxChars: { label: "Longest notice, in characters", say: count },
  notifyPerDay: { label: "Notices per mod per day", say: count },
  secretAsksPerSession: { label: "Times a mod may ask for a key in one session", say: count },
  giftMaxInFlight: { label: "Additions to your lists running at the same time", say: count },
  giftsPerSecond: { label: "Additions to your lists per second, sustained", say: count },
  giftBurst: { label: "Additions to your lists at once after a quiet spell", say: count },
  maxGiftsPerMod: { label: "Tasks and milestones one mod may ever make", say: count },
  embedMaxInFlight: { label: "Document saves running at the same time", say: count },
  embedsPerMinute: { label: "Document saves per minute, sustained", say: count },
  embedBurst: { label: "Document saves at once after a quiet spell", say: count },
  linksMaxInFlight: { label: "Links being opened at the same time", say: count },
  linksPerMinute: { label: "Links opened per minute, sustained", say: count },
  linkBurst: { label: "Links opened at once after a quiet spell", say: count },
  confirmTimeoutMs: { label: "How long PM's question to you stays open", say: seconds },
  mapMaxInFlight: { label: "Squares of the map asked for at the same time", say: count },
  mapTilesPerSecond: { label: "Squares of the map per second, sustained", say: count },
  mapTileBurst: { label: "Squares of the map at once after a quiet spell", say: count },
};

/** The limits in the order the page lists them. */
export const LIMIT_KEYS = Object.keys(LIMIT_ROWS) as (keyof KitLimits)[];
