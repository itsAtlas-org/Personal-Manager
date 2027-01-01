// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the two pages say to each other about documents: a kind, sometimes a library, then bytes.

import { LIB_IDS, type LibId } from "./libs";

/** The link as a page sees it. The engine has one for real, a test makes two of its own. */
export interface Carrier {
  /** Refused while the link isn't open. */
  send(channel: "live" | "bulk", body: Uint8Array): Promise<void>;
  onMessage(hear: (body: Uint8Array) => void): void;
}

export type Message =
  /** "This is what I have of it." Empty: nothing yet. */
  | { kind: "version"; lib: LibId; bytes: Uint8Array }
  | { kind: "change"; lib: LibId; bytes: Uint8Array }
  /** The answer to a version: everything that side didn't have. Empty if it had it all. */
  | { kind: "missing"; lib: LibId; bytes: Uint8Array }
  | { kind: "start"; lib: LibId; bytes: Uint8Array }
  /** The same three for the measurement, which has documents of its own. */
  | { kind: "m-version"; lib: LibId; bytes: Uint8Array }
  | { kind: "m-change"; lib: LibId; bytes: Uint8Array }
  | { kind: "m-start"; lib: LibId; bytes: Uint8Array }
  | { kind: "live-note"; note: unknown }
  | { kind: "m-note"; note: unknown }
  /** The measurement's results, for the side that followed. */
  | { kind: "results"; note: unknown };

const KINDS = [
  "version",
  "change",
  "start",
  "m-version",
  "m-change",
  "m-start",
  "live-note",
  "m-note",
  "results",
  "missing",
] as const;

export function pack(message: Message): Uint8Array {
  const kind = KINDS.indexOf(message.kind);
  if ("note" in message) {
    const text = new TextEncoder().encode(JSON.stringify(message.note));
    return join(Uint8Array.of(kind, 0), text);
  }
  return join(Uint8Array.of(kind, LIB_IDS.indexOf(message.lib)), message.bytes);
}

/** Null for something a later version may send. */
export function unpack(body: Uint8Array): Message | null {
  const kind = KINDS[body[0]];
  const bytes = body.slice(2);
  if (!kind) return null;
  if (kind === "live-note" || kind === "m-note" || kind === "results") {
    try {
      return { kind, note: JSON.parse(new TextDecoder().decode(bytes)) as unknown };
    } catch {
      return null;
    }
  }
  const lib = LIB_IDS[body[1]];
  return lib ? { kind, lib, bytes } : null;
}

function join(head: Uint8Array, rest: Uint8Array): Uint8Array {
  const out = new Uint8Array(head.length + rest.length);
  out.set(head);
  out.set(rest, head.length);
  return out;
}
