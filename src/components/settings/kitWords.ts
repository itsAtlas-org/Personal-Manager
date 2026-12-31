// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The words of Settings → Developer's kit that are the page's own: what a section says while developer
// mode is off, and each limit's label with how its number is said. The figures are PM's (`devKitInfo`).

import { formatBytes } from "../../lib/format";
import type { KitLimits } from "../../lib/modsTypes";
import { say } from "../../kit/lib/words";

/** What a kit section says while developer mode is off (the backend refuses the read then). */
export const OFF_HINT = say("Turn on developer mode to see this.");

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
  callsPerSecond: { label: say("Calls per second, sustained"), say: count },
  callBurst: { label: say("Calls at once after a quiet spell"), say: count },
  maxInFlight: { label: say("Calls running at the same time"), say: count },
  maxArgsBytes: { label: say("Largest call, as sent"), say: formatBytes },
  maxResultBytes: { label: say("Largest answer"), say: formatBytes },
  maxBinaryResultBytes: { label: say("Largest binary answer"), say: formatBytes },
  maxDocsPerCall: { label: say("Documents one call may name or return"), say: count },
  storageQuotaBytes: { label: say("A mod's own storage"), say: formatBytes },
  storageGrowthPerSecond: { label: say("Storage-growing writes per second"), say: count },
  storageGrowthBurst: { label: say("Storage-growing writes after a quiet spell"), say: count },
  eventWindow: { label: say("Events sent and not yet acknowledged"), say: count },
  maxEventBytes: { label: say("Largest event"), say: formatBytes },
  maxIdsPerEvent: { label: say("Ids in one deletion event"), say: count },
  eventCoalesceMs: { label: say("Wait before announcing a burst"), say: (n) => `${n} ms` },
  maxPendingIds: { label: say("Ids held while a burst settles"), say: count },
  callTimeoutMs: { label: say("Longest a call may wait before it is stopped"), say: seconds },
  aiMaxInFlight: { label: say("AI requests running at the same time"), say: count },
  aiCallsPerMinute: { label: say("AI requests per minute, sustained"), say: count },
  aiCallBurst: { label: say("AI requests at once after a quiet spell"), say: count },
  maxAiPromptBytes: { label: say("Largest AI prompt"), say: formatBytes },
  maxAiMessages: { label: say("Messages in one AI request"), say: count },
  maxAiOutputTokens: {
    label: say("Most an AI answer may be asked to write, in tokens"),
    say: count,
  },
  netMaxInFlight: { label: say("Web requests running at the same time"), say: count },
  netFetchesPerSecond: { label: say("Web requests per second, sustained"), say: count },
  netFetchBurst: { label: say("Web requests at once after a quiet spell"), say: count },
  maxFetchRequestBytes: { label: say("Largest web request body"), say: formatBytes },
  maxFetchResponseBytes: { label: say("Largest web answer"), say: formatBytes },
  fetchConnectTimeoutMs: { label: say("Longest wait to connect to a website"), say: seconds },
  fetchTotalTimeoutMs: { label: say("Longest a whole web request may take"), say: seconds },
  maxFetchRedirects: { label: say("Redirects a web request follows"), say: count },
  notifyMaxChars: { label: say("Longest notice, in characters"), say: count },
  notifyPerDay: { label: say("Notices per mod per day"), say: count },
  secretAsksPerSession: { label: say("Times a mod may ask for a key in one session"), say: count },
  giftMaxInFlight: { label: say("Additions to your lists running at the same time"), say: count },
  giftsPerSecond: { label: say("Additions to your lists per second, sustained"), say: count },
  giftBurst: { label: say("Additions to your lists at once after a quiet spell"), say: count },
  maxGiftsPerMod: { label: say("Tasks and milestones one mod may ever make"), say: count },
  embedMaxInFlight: { label: say("Document saves running at the same time"), say: count },
  embedsPerMinute: { label: say("Document saves per minute, sustained"), say: count },
  embedBurst: { label: say("Document saves at once after a quiet spell"), say: count },
  linksMaxInFlight: { label: say("Links being opened at the same time"), say: count },
  linksPerMinute: { label: say("Links opened per minute, sustained"), say: count },
  linkBurst: { label: say("Links opened at once after a quiet spell"), say: count },
  confirmTimeoutMs: { label: say("How long PM's question to you stays open"), say: seconds },
  mapMaxInFlight: { label: say("Squares of the map asked for at the same time"), say: count },
  mapTilesPerSecond: { label: say("Squares of the map per second, sustained"), say: count },
  mapTileBurst: { label: say("Squares of the map at once after a quiet spell"), say: count },
};

/** The limits in the order the page lists them. */
export const LIMIT_KEYS = Object.keys(LIMIT_ROWS) as (keyof KitLimits)[];
