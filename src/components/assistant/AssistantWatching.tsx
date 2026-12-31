// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The documents and folders PM watches (#1513) and what was added to them. It is here whether the assistant
// is on or off, so that what is kept can always be looked at and ended. What a document says is outside text,
// drawn as plain text; a link shows the site it goes to.

import { useEffect, useState } from "react";
import { siteOf, SORTINGS } from "../../lib/entryFiling";
import { formatDate, formatDateTime } from "../../lib/format";
import { onWatchChanged, readWatched, setWatchSorting, watchedEntries } from "../../lib/ipc";
import type { Watch, WatchedEntry, WatchSorting } from "../../lib/types";
import { useWatching, type WatchAsk } from "../../lib/watching";
import { Button, Callout, SectionLabel, Select, Skeleton } from "../ui";
import { WatchDialog } from "../WatchDialog";
import { say, sayCount, sayWith } from "../../kit/lib/words";

export function AssistantWatching() {
  const watching = useWatching();
  const [open, setOpen] = useState<number | null>(null);
  const [ask, setAsk] = useState<WatchAsk | null>(null);
  const [reading, setReading] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  // With nothing to end, it is a part of the assistant like the others.
  if (!watching || (!watching.on && watching.watches.length === 0)) return null;

  async function read(id: number) {
    setReading(id);
    setError(null);
    try {
      await readWatched(id);
    } catch (e) {
      setError(String(e));
    } finally {
      setReading(null);
    }
  }

  async function sort(id: number, sorting: WatchSorting) {
    setError(null);
    try {
      await setWatchSorting(id, sorting);
    } catch (e) {
      setError(String(e));
    }
  }

  return (
    <section
      id="sec-assistant-watching"
      data-settings-section
      aria-labelledby="assistant-watching"
      data-help="assistant-watching"
    >
      <SectionLabel id="assistant-watching">{say("Watching")}</SectionLabel>
      {watching.watches.length === 0 && (
        <p className="mt-2 text-sm text-ink3">
          {say("Nothing yet. Right-click a document in Documents to be told what is added to it.")}
        </p>
      )}
      {!watching.on && (
        <p className="mt-2 text-sm text-ink3">
          {say("PM reads these again once the assistant is on.")}
        </p>
      )}
      {error && <Callout className="mt-3">{error}</Callout>}
      {watching.watches.length > 0 && (
        <div className="mt-3">
          <ul className="divide-y divide-rule">
            {watching.watches.map((watch) => (
              <li key={watch.id} className="py-3">
                <div className="flex flex-wrap items-start gap-x-3 gap-y-2">
                  <div className="min-w-48 flex-1">
                    <p className="text-sm font-medium text-ink [overflow-wrap:anywhere]">
                      {watch.name}
                    </p>
                    <Standing watch={watch} />
                    <label
                      className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-ink3"
                      data-help="assistant-watching-file"
                    >
                      {say("New entries")}
                      <Select
                        compact
                        value={watch.sorting}
                        onChange={(e) => void sort(watch.id, e.target.value as WatchSorting)}
                      >
                        {SORTINGS.map(({ value, label }) => (
                          <option key={value} value={value}>
                            {label}
                          </option>
                        ))}
                      </Select>
                    </label>
                  </div>
                  <div className="flex gap-1">
                    {watch.entries > 0 && (
                      <Button
                        size="sm"
                        variant="tertiary"
                        aria-expanded={open === watch.id}
                        onClick={() => setOpen(open === watch.id ? null : watch.id)}
                      >
                        {open === watch.id ? say("Hide entries") : say("Show entries")}
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="tertiary"
                      disabled={reading !== null}
                      onClick={() => void read(watch.id)}
                    >
                      {reading === watch.id ? say("Reading…") : say("Read now")}
                    </Button>
                    <Button
                      size="sm"
                      variant="tertiary"
                      disabled={reading === watch.id}
                      onClick={() => setAsk({ stop: watch })}
                    >
                      {say("Stop…")}
                    </Button>
                  </div>
                </div>
                {watch.error && (
                  <Callout className="mt-2">
                    {watch.kind === "folder"
                      ? say("PM couldn't read a document in it the last time. {error}", {
                          error: watch.error,
                        })
                      : say("PM couldn't read it the last time. {error}", { error: watch.error })}
                  </Callout>
                )}
                {open === watch.id && (
                  <Entries watch={watch.id} inFolder={watch.kind === "folder"} />
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
      {ask && <WatchDialog ask={ask} on={watching.on} onClose={() => setAsk(null)} />}
    </section>
  );
}

function Standing({ watch }: { watch: Watch }) {
  const parts = [
    watch.kind === "folder" &&
      say("Folder, {documents}", {
        documents: sayCount(watch.documents, "{n} document", "{n} documents"),
      }),
    sayCount(watch.entries, "{n} entry", "{n} entries"),
    watch.fresh > 0 && say("{fresh} new this week", { fresh: watch.fresh }),
    watch.unread > 0 &&
      (watch.kind === "folder"
        ? say("{unread} still to read", { unread: watch.unread })
        : say("not read yet")),
    watch.kind === "document" && watch.document === null && say("no longer in PM"),
  ].filter(Boolean);
  return (
    <p className="mt-0.5 text-xs text-ink3">
      {parts.join(" · ")}
      {watch.read_at && (
        <>
          {" "}
          {sayWith("· Checked <span>{readAt}</span>", {
            span: (c) => <span className="font-num">{c}</span>,
            readAt: formatDateTime(watch.read_at),
          })}
        </>
      )}
    </p>
  );
}

const DETAILS = [
  ["why", say("Why for me")],
  ["check", say("Check")],
  ["source", say("Source")],
] as const;

const FRESH_MS = 7 * 24 * 60 * 60 * 1000;
/** Found in the last seven days, as the count above says it. */
const isFresh = (e: WatchedEntry) => !!e.found_at && Date.now() - Date.parse(e.found_at) < FRESH_MS;

function Entries({ watch, inFolder }: { watch: number; inFolder: boolean }) {
  const [entries, setEntries] = useState<WatchedEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let here = true;
    const read = () =>
      watchedEntries(watch)
        .then((now) => here && setEntries(now))
        .catch((e) => here && setError(String(e)));
    void read();
    const stop = onWatchChanged(() => void read());
    return () => {
      here = false;
      void stop.then((off) => off());
    };
  }, [watch]);

  if (error) return <Callout className="mt-2">{error}</Callout>;
  if (!entries) return <Skeleton className="mt-2 h-24 w-full" />;
  return (
    <ul className="mt-2 max-h-96 divide-y divide-rule overflow-y-auto border-t border-rule">
      {entries.map((e) => (
        <li key={e.id} className="py-2 text-xs text-ink3 [overflow-wrap:anywhere]">
          <p className="text-sm text-ink2">
            {isFresh(e) && (
              <span className="mr-1.5 font-medium text-accent-text">{say("New")}</span>
            )}
            {e.title}
          </p>
          {e.says && <p className="mt-0.5 text-ink2">{e.says}</p>}
          {DETAILS.map(
            ([part, label]) =>
              e[part] && (
                <p key={part} className="mt-0.5">
                  {label}: {e[part]}
                </p>
              ),
          )}
          <p className="mt-0.5">
            {[
              e.found_at && say("Found {foundAt}", { foundAt: formatDate(e.found_at) }),
              e.day && say("Dated {day}", { day: formatDate(e.day) }),
              e.kind,
              inFolder && e.document,
            ]
              .filter(Boolean)
              .join(" · ")}
            {e.link && (
              <>
                {" "}
                <a
                  href={e.link}
                  target="_blank"
                  rel="noreferrer"
                  className="underline hover:text-ink"
                >
                  {say("Open {link}", { link: siteOf(e.link) })}
                </a>
              </>
            )}
          </p>
        </li>
      ))}
    </ul>
  );
}
