// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { dayHeading, statusLine, textPieces, whereWords } from "./mail";
import type { MailAccount } from "./types";

const account = (over: Partial<MailAccount> = {}): MailAccount => ({
  source_id: "mail:a",
  provider: "icloud",
  owner: "a@icloud.com",
  address: "a@icloud.com",
  folders: [],
  last_synced_at: "2026-12-29T09:00:00Z",
  needs_reconnect: false,
  live: { reading: false, more: false, offline: false, error: null },
  ...over,
});

describe("a mail's text", () => {
  it("links a web address to exactly itself, and leaves the sentence's own marks out", () => {
    expect(
      textPieces("See https://pier4.example/a?b=1. Then (http://x.example/y) and go."),
    ).toEqual([
      { text: "See ", href: null },
      { text: "https://pier4.example/a?b=1", href: "https://pier4.example/a?b=1" },
      { text: ". Then (", href: null },
      { text: "http://x.example/y", href: "http://x.example/y" },
      { text: ") and go.", href: null },
    ]);
  });

  it("keeps a bracket that is part of the address", () => {
    expect(textPieces("https://x.example/a_(b)")[0].href).toBe("https://x.example/a_(b)");
  });

  it("makes a link of nothing but a web address", () => {
    const text = "javascript:alert(1) file:///etc/passwd <b>x</b> data:text/html,x";
    expect(textPieces(text)).toEqual([{ text, href: null }]);
    expect(textPieces("")).toEqual([]);
  });

  it("loses no word", () => {
    const text = "a https://x.example, b\nhttps://y.example/z?;! c";
    expect(
      textPieces(text)
        .map((p) => p.text)
        .join(""),
    ).toBe(text);
  });
});

describe("the day a mail stands under", () => {
  const now = new Date(2026, 11, 29, 9, 0);
  it("is today, yesterday or a date", () => {
    expect(dayHeading(new Date(2026, 11, 29, 0, 5).toISOString(), now)).toBe("Today");
    expect(dayHeading(new Date(2026, 11, 28, 23, 59).toISOString(), now)).toBe("Yesterday");
    expect(dayHeading(new Date(2025, 0, 3, 12, 0).toISOString(), now)).toBe("03-01-2025");
  });
  it("is today for a mail from a clock that runs ahead", () => {
    expect(dayHeading(new Date(2026, 11, 30, 1, 0).toISOString(), now)).toBe("Today");
  });
});

describe("the status line", () => {
  const live = (over: Partial<MailAccount["live"]>) =>
    account({ live: { reading: false, more: false, offline: false, error: null, ...over } });
  it("says what PM is doing, the first copy apart from a check", () => {
    expect(statusLine([account(), live({ reading: true, more: true })])).toBe("Copying your mail…");
    expect(statusLine([live({ reading: true })])).toBe("Checking for new mail…");
    expect(statusLine([live({ offline: true })])).toBe("Offline");
    expect(statusLine([live({ error: "iCloud Mail is busy." })])).toBe(
      "The last check didn’t finish",
    );
  });
  it("gives the time of the mailbox that waits longest", () => {
    const late = account({ last_synced_at: "2026-12-28T09:00:00Z" });
    expect(statusLine([account(), late])).toBe(statusLine([late]));
    expect(statusLine([account(), account({ last_synced_at: null })])).toBe("Not read yet");
  });
  it("leaves an account that needs a password to its own notice", () => {
    expect(statusLine([account({ needs_reconnect: true })])).toBe("");
  });
});

describe("which inbox a mail came to", () => {
  const two = [account(), account({ source_id: "mail:b", address: "b@me.com" })];
  const row = { source_id: "mail:b", folder: "Travel" };
  it("is said whenever there is more than one, with the folder in a search", () => {
    expect(whereWords(row, two, false)).toBe("b@me.com");
    expect(whereWords(row, two, true)).toBe("b@me.com, Travel");
    expect(whereWords(row, [two[1]], false)).toBe("");
    expect(whereWords(row, [two[1]], true)).toBe("Travel");
  });
});
