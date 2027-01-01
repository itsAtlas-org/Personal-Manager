// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import {
  copyingNow,
  dayHeading,
  filedWords,
  foldersFor,
  statusLine,
  textPieces,
  whereWords,
} from "./mail";
import type { MailAccount, MailFolder } from "./types";

const account = (over: Partial<MailAccount> = {}): MailAccount => ({
  source_id: "mail:a",
  provider: "icloud",
  owner: "a@icloud.com",
  address: "a@icloud.com",
  folders: [],
  last_synced_at: "2026-12-29T09:00:00Z",
  needs_reconnect: false,
  can_file: true,
  can_mark: true,
  can_send: false,
  can_rule: false,
  assistant: null,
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

describe("how far the copying is", () => {
  const at = (have: number, of: number, minutes_left: number | null, reading = true) =>
    account({
      live: {
        reading,
        more: true,
        offline: false,
        error: null,
        copying: { have, of, minutes_left },
      },
    });
  it("gives no time until every mailbox has one", () => {
    expect(copyingNow([at(10, 100, 3), at(0, 100, null)])?.words).toBe("10 of 200 mails copied");
    expect(copyingNow([at(10, 100, 300)])?.words).toBe(
      "10 of 100 mails copied, about 5 hours left",
    );
    expect(copyingNow([at(10, 100, 1)])?.words).toMatch(/about a minute left$/);
  });
  it("says nothing of one that is done, or that stands still", () => {
    expect(copyingNow([account(), at(100, 100, 0), at(5, 100, 2, false)])).toBeNull();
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

describe("finding a folder", () => {
  const names = ["Travel", "Work/Travel", "Bills 10", "Bills 9", "Unravel"];
  const folders = names.map((name, i): MailFolder => ({ id: i, name, role: "other", unread: 0 }));
  const found = (typed: string, likely: number[] = []) =>
    foldersFor(folders, typed, likely).map((f) => f.name);

  it("starts with where mail like it went, then goes by name", () => {
    expect(found("", [1])).toEqual(["Work/Travel", "Bills 9", "Bills 10", "Travel", "Unravel"]);
  });

  it("has the inbox after the likely ones, to get out of a wrong folder", () => {
    const inbox: MailFolder = { id: 9, name: "Inbox", role: "inbox", unread: 0 };
    expect(foldersFor([...folders, inbox], "", [1]).map((f) => f.name)[1]).toBe("Inbox");
  });

  it("puts a name that begins that way before one that only has it", () => {
    expect(found(" TRAV")).toEqual(["Travel", "Work/Travel"]);
    expect(found("ravel", [4])).toEqual(["Unravel", "Travel", "Work/Travel"]);
    expect(found("nothing")).toEqual([]);
  });
});

describe("what a press on a folder did", () => {
  const done = { press: 1, moved: [1], missing: 0, stopped: null };
  it("says how many went where, and what didn't", () => {
    expect(filedWords(done, "Trips")).toBe("Moved to Trips.");
    expect(filedWords(done, "All mail", "archived")).toBe("Archived.");
    expect(filedWords(done, null, "binned")).toBe("Moved to the bin.");
    expect(filedWords({ ...done, moved: [1, 2] }, null, "binned")).toBe(
      "Moved 2 mails to the bin.",
    );
    expect(filedWords({ ...done, moved: [1, 2] }, "Trips")).toBe("Moved 2 mails to Trips.");
    expect(filedWords({ ...done, moved: [1, 2], missing: 1 }, null)).toBe(
      "Moved 2 mails. 1 mail had already been moved somewhere else.",
    );
    expect(filedWords({ ...done, moved: [], stopped: "Offline." }, "Trips")).toBe("Offline.");
  });
});
