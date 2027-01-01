// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What PM can see in Notion, by what lies at the top: everything is ticked at first, since somebody who
// leaves Notion wants all of it.

import { useState } from "react";
import { rootWords } from "../../lib/notion";
import type { NotionRoot } from "../../lib/types";
import { Button, Input } from "../ui";
import { say, sayCount } from "../../kit/lib/words";

/** From how many on there is a search over the list. */
const SEARCH_FROM = 9;

export function NotionPick({
  roots,
  folder,
  busy,
  onFolder,
  onBring,
}: {
  roots: NotionRoot[];
  folder: string | null;
  busy: boolean;
  onFolder: () => void;
  onBring: (ids: string[], again: boolean) => void;
}) {
  // What was unticked, so that a page found later is ticked as the others are.
  const [off, setOff] = useState<ReadonlySet<string>>(new Set());
  const [again, setAgain] = useState(false);
  const [find, setFind] = useState("");

  if (roots.length === 0)
    return (
      <p className="mt-3 text-sm text-ink2">
        {say(
          "PM can’t see any page yet. Choose some under Content access on Notion’s page, then look again.",
        )}
      </p>
    );

  const title = (root: NotionRoot) => root.title || say("Untitled");
  const wanted = find.trim().toLocaleLowerCase();
  const shown = roots.filter((r) => title(r).toLocaleLowerCase().includes(wanted));
  const ticked = roots.filter((r) => !off.has(r.id));
  const pages = ticked.reduce((n, r) => n + r.pages, 0);
  const deleted = ticked.reduce((n, r) => n + r.deleted, 0);
  const tick = (ids: string[], on: boolean) =>
    setOff((was) => {
      const now = new Set(was);
      for (const id of ids) {
        if (on) now.delete(id);
        else now.add(id);
      }
      return now;
    });
  const all = shown.length > 0 && shown.every((r) => !off.has(r.id));

  return (
    <div className="mt-3 rounded-md border border-rule p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-ink">{say("What to bring")}</p>
        {shown.length > 1 && (
          <Button
            variant="tertiary"
            size="sm"
            onClick={() =>
              tick(
                shown.map((r) => r.id),
                !all,
              )
            }
          >
            {all ? say("Untick all") : say("Tick all")}
          </Button>
        )}
      </div>
      {roots.length >= SEARCH_FROM && (
        <Input
          type="search"
          className="mt-2"
          aria-label={say("Find a page")}
          placeholder={say("Find a page")}
          value={find}
          onChange={(e) => setFind(e.target.value)}
        />
      )}
      <ul className="mt-2 max-h-72 space-y-1.5 overflow-y-auto">
        {shown.map((root) => (
          <li key={root.id}>
            <label className="flex items-start gap-2">
              <input
                type="checkbox"
                className="mt-0.5 accent-[var(--accent)]"
                checked={!off.has(root.id)}
                disabled={busy}
                onChange={(e) => tick([root.id], e.target.checked)}
              />
              <span className="min-w-0">
                <span className="block break-words text-sm text-ink">{title(root)}</span>
                <span className="block text-xs text-ink3">{rootWords(root)}</span>
              </span>
            </label>
          </li>
        ))}
      </ul>
      {shown.length === 0 && (
        <p className="mt-2 text-xs text-ink3">{say("No page is called that.")}</p>
      )}
      {deleted > 0 && (
        <label className="mt-3 flex items-start gap-2 text-sm text-ink">
          <input
            type="checkbox"
            className="mt-0.5 accent-[var(--accent)]"
            checked={again}
            disabled={busy}
            onChange={(e) => setAgain(e.target.checked)}
          />
          {sayCount(
            deleted,
            "Also bring back {n} page you deleted in PM",
            "Also bring back {n} pages you deleted in PM",
          )}
        </label>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-ink3">
        <p className="min-w-0 break-all">
          {folder === null
            ? say("Files that aren’t pictures have no folder to go to yet.")
            : say("Files that aren’t pictures go to {folder}", { folder })}
        </p>
        <Button variant="tertiary" size="sm" disabled={busy} onClick={onFolder}>
          {folder === null ? say("Choose a folder…") : say("Change…")}
        </Button>
      </div>
      <Button
        className="mt-3"
        variant="primary"
        disabled={busy || ticked.length === 0}
        onClick={() =>
          onBring(
            ticked.map((r) => r.id),
            again && deleted > 0,
          )
        }
      >
        {ticked.length === 0
          ? say("Bring into PM")
          : sayCount(pages, "Bring {n} page into PM", "Bring {n} pages into PM")}
      </Button>
    </div>
  );
}
