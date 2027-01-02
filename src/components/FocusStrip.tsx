// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The line along the top of Focus: PM's own pick of the day (#1514), or else one of a mod's own list
// (#1272). Which one it is was chosen in the backend (`commands::focus_line`). Whatever it is, its words are
// outside text and drawn as plain text. It is mounted while there is no line too, for the Undo of the last one.

import { useState } from "react";
import { focusPickTask, sendFocusLineAway } from "../lib/ipc";
import { openLink } from "../lib/linkFailure";
import { useModRows } from "../lib/modRows";
import type { ModView } from "../lib/nav";
import { openTarget } from "../lib/targets";
import type { AssistantProposed, FocusStripLine } from "../lib/types";
import { ChangePrompt } from "./assistant/ChangePrompt";
import { ModName } from "./mods/ModName";
import { UndoStrip, useUndoNotices } from "./people/UndoStrip";
import { Button, Callout } from "./ui";
import { useOpenFocusLine } from "./useOpenFocusLine";
import { say, sayWith } from "../kit/lib/words";

type Going = "later" | "for_good";
const AWAY: { going: Going; label: string }[] = [
  { going: "later", label: say("Later") },
  { going: "for_good", label: say("Don't show again") },
];

export function FocusStrip({
  shown,
  onOpenMod,
}: {
  shown: FocusStripLine | null;
  onOpenMod?: (view: ModView) => void;
}) {
  const undo = useUndoNotices();
  const [error, setError] = useState<string | null>(null);

  async function goAway(key: string, going: Going) {
    setError(null);
    try {
      await sendFocusLineAway(key, going);
      undo.push(
        going === "later" ? say("It can come back in a week.") : say("It won't be shown again."),
        () => sendFocusLineAway(key, "back").catch((e) => setError(String(e))),
        undefined,
        "focus-strip",
      );
    } catch (e) {
      setError(String(e));
    }
  }

  return (
    <>
      {shown && <Strip key={shown.key} shown={shown} onOpenMod={onOpenMod} onAway={goAway} />}
      {error && <Callout className="mb-4">{error}</Callout>}
      <UndoStrip notices={undo.notices} onUndo={undo.undo} onDismiss={undo.dismiss} />
    </>
  );
}

function Strip({
  shown: { from, line, key, pick },
  onOpenMod,
  onAway,
}: {
  shown: FocusStripLine;
  onOpenMod?: (view: ModView) => void;
  onAway: (key: string, going: Going) => Promise<void>;
}) {
  const row = useModRows().rows.find((r) => r.id === from?.mod_id);
  const opener = useOpenFocusLine(from?.mod_id ?? null, from?.tab ?? null, onOpenMod);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [asked, setAsked] = useState<AssistantProposed | null>(null);

  const { link, document } = pick ?? { link: null, document: null };
  const openPick = link
    ? {
        act: () => openLink(link),
        title: line.site ? say("Open on {site}", { site: line.site }) : say("Open"),
      }
    : document
      ? { act: () => openTarget(document), title: say("Open {place}", { place: pick?.place }) }
      : undefined;
  const press = pick ? openPick : opener.press(line);

  async function run(work: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  const makeTask = () =>
    run(async () => {
      const proposed = await focusPickTask(key);
      if (proposed.entries.length === 0) setError(say("PM couldn't make a task of this."));
      else setAsked(proposed);
    });

  const facts = pick
    ? [
        pick.why && say("Why for me: {why}", { why: pick.why }),
        pick.check && say("Check: {check}", { check: pick.check }),
        pick.source && say("Source: {source}", { source: pick.source }),
        say("From {place}", { place: pick.place }),
      ].filter(Boolean)
    : [];
  const words = (
    <>
      {line.text}
      {line.detail && <span className="ml-2 inline-block text-xs text-ink3">{line.detail}</span>}
    </>
  );
  const away = AWAY.map(({ going, label }) => (
    <Button
      key={going}
      size="sm"
      variant="tertiary"
      disabled={busy}
      onClick={() => void run(() => onAway(key, going))}
    >
      {label}
    </Button>
  ));
  return (
    <section
      className="pm-focus-strip group"
      aria-label={say("Line of the day")}
      data-help="focus-strip"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        {press ? (
          <button
            type="button"
            onClick={press.act}
            disabled={opener.working}
            title={press.title}
            className="min-w-0 text-left [overflow-wrap:anywhere] hover:text-accent-text"
          >
            {words}
          </button>
        ) : (
          <p className="min-w-0 [overflow-wrap:anywhere]">{words}</p>
        )}
        {/* Whose words these are. One of Atlas's own mods is the person's own list. */}
        {from && row?.tier !== "first" && (
          <span className="text-xs text-ink3">
            {sayWith("From {mod}", { mod: <ModName name={row?.name ?? from.mod_id} /> })}
          </span>
        )}
        {/* A mod's line stays calm until it is pointed at. */}
        {!pick && (
          <div className="ml-auto flex gap-1 opacity-0 transition focus-within:opacity-100 group-hover:opacity-100">
            {away}
          </div>
        )}
      </div>
      {facts.length > 0 && (
        <p className="mt-1 text-xs text-ink3 [overflow-wrap:anywhere]">{facts.join(" · ")}</p>
      )}
      {pick && (
        <div className="-ml-2 mt-1 flex flex-wrap gap-1">
          {press && (
            <Button size="sm" variant="tertiary" title={press.title} onClick={press.act}>
              {say("Open")}
            </Button>
          )}
          {!asked && (
            <Button size="sm" variant="tertiary" disabled={busy} onClick={() => void makeTask()}>
              {say("Make it a task")}
            </Button>
          )}
          {away}
        </div>
      )}
      {asked && (
        <div className="mt-2">
          <ChangePrompt key={asked.entries[0].id} proposed={asked} onDone={() => setAsked(null)} />
        </div>
      )}
      {(error ?? opener.error) && (
        <Callout as="p" className="mt-2">
          {error ?? opener.error}
        </Callout>
      )}
      {opener.question}
    </section>
  );
}
