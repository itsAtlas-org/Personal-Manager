// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";
import { flat, folderNodes, unreadIn } from "./mailFolders";
import type { MailAccount, MailFolder } from "./types";

const account = (
  names: (string | [string, MailFolder["role"]])[],
  provider: MailAccount["provider"] = "gmail",
): MailAccount => ({
  source_id: "gmail:mia",
  provider,
  owner: "mia@example.org",
  address: "Mia@example.org",
  folders: names.map((n, i) => {
    const [name, role] = typeof n === "string" ? [n, "other" as const] : n;
    return { id: i + 1, name, role, unread: 1 };
  }),
  last_synced_at: null,
  needs_reconnect: false,
  can_file: true,
  can_mark: true,
  can_send: false,
  can_rule: false,
  assistant: null,
  live: { reading: false, more: false, offline: false, error: null },
});
const drawn = (a: MailAccount, hidden: string[] = []) => {
  const lines = (nodes: ReturnType<typeof folderNodes>, deep = 0): string[] =>
    nodes.flatMap((n) => ["  ".repeat(deep) + n.name, ...lines(n.inside, deep + 1)]);
  return lines(folderNodes(a, new Set(hidden)));
};

describe("an account's folders", () => {
  it("have the usual ones first, in the order mail apps use", () => {
    const usual: [string, MailFolder["role"]][] = [
      ["Inbox", "inbox"],
      ["Sent", "sent"],
      ["All mail", "all"],
      ["Drafts", "drafts"],
      ["Spam", "junk"],
      ["Bin", "trash"],
    ];
    expect(drawn(account([...usual, "Boat"]))).toEqual([
      "Starred",
      "Drafts",
      "Sent",
      "All mail",
      "Spam",
      "Bin",
      "Boat",
    ]);
    expect(drawn(account([["Inbox", "inbox"]], "icloud"))).toEqual(["Flagged"]);
    expect(drawn(account([]))).toEqual([]);
  });

  it("stand in one another by the slashes in their names", () => {
    const a = account(["Boat", "Work", "Work/2026", "Work/2026/May", "House/Roof", "a//b", "/c"]);
    expect(drawn(a)).toEqual([
      "Starred",
      "Boat",
      "Work",
      "  2026",
      "    May",
      "House",
      "  Roof",
      "a//b",
      "/c",
    ]);
    const by = (path: string) => flat(folderNodes(a)).find((n) => n.path === path)!;
    // Gmail has no label House: it only holds the other one.
    expect(by("House").scope).toBeNull();
    expect(by("Work/2026").scope).toEqual({ kind: "folder", id: 3 });
    expect([unreadIn(by("Work")), unreadIn(by("House"))]).toEqual([3, 1]);
  });

  it("find their place whichever is listed first", () => {
    const a = account(["Work/2026", "Work"]);
    expect(drawn(a)).toEqual(["Starred", "Work", "  2026"]);
    expect(folderNodes(a)[1].scope).toEqual({ kind: "folder", id: 2 });
  });

  it("go with the one they stand in", () => {
    const a = account(["Work", "Work/2026", "House/Roof"]);
    expect(drawn(a, ["folder:mia@example.org/Work"])).toEqual(["Starred", "House", "  Roof"]);
    // Nothing left in it: it goes too.
    expect(drawn(a, ["folder:mia@example.org/House/Roof"])).toEqual(["Starred", "Work", "  2026"]);
  });
});
