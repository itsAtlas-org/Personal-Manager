// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// PM's own list of the person's documents, for a mod that asked for it (`ui.pickDocuments`). The person ticks some
// and presses the button, and only then is the mod told, of the ticked ones alone and by title. It is told
// nothing when the window is closed.
//
// The mod may say what they are for: a trip's booking references and towns. The documents that have one of those
// come first, each with the word it has (`document_picks.rs`). That is for the person: the mod isn't told. As with
// the other lists the mod's frame never sees any of this, and its button waits a moment (`useHold`).
//
// With `text` it is for one document, and the mod gets what is written in it (`ui.pickDocumentText`). The window says
// so above the list, and only one can be ticked at a time.

import { useEffect, useMemo, useRef, useState } from "react";

import { formatDateOnly, formatNumber } from "../../lib/format";
import { modDocuments, modHandDocuments, modHandDocumentText } from "../../lib/ipc";
import type { DocumentsWanted, ModDocument } from "../../lib/modsTypes";
import { sourceLabel } from "../../lib/sourceLabel";
import { useHold } from "../mapData/useHold";
import { Button, Callout, Dialog, Input } from "../ui";
import { DOCUMENTS_MAX, type ModSource } from "./modPageHooks";
import { modText } from "./modText";
import { RunHint, TickRow } from "./TickRow";
import { useTickRun } from "../../kit/lib/useTickRun";
import { say } from "../../kit/lib/words";

/** From how many on the list can be searched. */
const SEARCH_FROM = 10;
/** How many are drawn at first, and with each press for more. */
const PAGE = 50;

/** "12-05-2026 · Google Drive · sam@example.org · Tickets", and the word it was put first for. */
function about({ day, source_type, source_id, folder, has }: ModDocument): string {
  const from = sourceLabel({ source_id });
  return [
    formatDateOnly(day),
    ...(source_type === "photo" ? [say("Photo")] : []),
    ...(from === null ? [] : [from]),
    ...(folder ? [folder] : []),
    ...(has === null ? [] : [say("Has “{has}”", { has: modText(has) })]),
  ].join(" · ");
}

export function PickDocumentsWindow({
  from,
  session,
  wanted,
  text = false,
  onClose,
}: {
  from: ModSource;
  /** The frame that asked, which is the one that is told. */
  session: string;
  wanted: DocumentsWanted;
  /** One document, and the mod gets its text. */
  text?: boolean;
  onClose: () => void;
}) {
  const name = modText(from.name);
  const [all, setAll] = useState<ModDocument[] | null>(null);
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [search, setSearch] = useState("");
  const [most, setMost] = useState(PAGE);
  const [handing, setHanding] = useState(false);
  const [wrong, setWrong] = useState<string | null>(null);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    modDocuments(wanted).then(
      (found) => {
        if (alive.current) setAll(found);
      },
      (e: unknown) => {
        if (alive.current) setWrong(String(e));
      },
    );
    return () => {
      alive.current = false;
    };
  }, [wanted]);

  const shown = useMemo(() => {
    const words = search.trim().toLowerCase();
    return (all ?? []).filter((d) => `${d.title} ${d.folder ?? ""}`.toLowerCase().includes(words));
  }, [all, search]);
  const fits = shown.filter((d) => d.has !== null);
  const others = shown.slice(fits.length);
  const groups: [string, ModDocument[]][] = [
    [say("These may be the ones"), fits.slice(0, most)],
    [fits.length > 0 ? say("Your other documents") : say("Your documents"), others.slice(0, most)],
  ];

  const held = useHold(all !== null);
  const tooMany = ticked.size > DOCUMENTS_MAX;

  const { tick } = useTickRun(
    groups.flatMap(([, of]) => of.map((d) => d.key)),
    (keys, on) =>
      setTicked((was) => {
        if (text) return new Set(on ? keys.slice(-1) : []);
        const now = new Set(was);
        for (const key of keys) {
          if (on) now.add(key);
          else now.delete(key);
        }
        return now;
      }),
  );

  async function hand() {
    setHanding(true);
    setWrong(null);
    try {
      const keys = [...ticked];
      const told = text ? modHandDocumentText(session, keys[0]) : modHandDocuments(session, keys);
      if (await told) {
        onClose();
        return;
      }
      if (alive.current)
        setWrong(say("{name} isn't open any more. Open its tab and ask again.", { name }));
    } catch (e) {
      if (alive.current) setWrong(String(e));
    }
    if (alive.current) setHanding(false);
  }

  return (
    <Dialog
      open
      chrome="bar"
      widthClassName="max-w-lg"
      title={text ? say("Choose a document") : say("Choose documents")}
      closeLabel={say("Cancel")}
      onClose={onClose}
      footer={
        <Button
          variant="primary"
          disabled={held || handing || ticked.size === 0 || tooMany}
          onClick={() => void hand()}
        >
          {text || ticked.size === 0
            ? say("Hand over")
            : say("Hand over {n}", { n: formatNumber(ticked.size) })}
        </Button>
      }
    >
      <p className="text-sm text-ink2">
        {text
          ? say(
              "{name} gets the title of the one you tick here and what is written in it. It can't read your other documents.",
              { name },
            )
          : say(
              "{name} gets only the titles of the ones you tick here, and can open them in PM for you. It can't read what is in them.",
              { name },
            )}
      </p>
      {wrong && (
        <Callout tone="danger" className="mt-3">
          {wrong}
        </Callout>
      )}
      {all === null && !wrong && (
        <p role="status" className="mt-4 text-sm text-ink3">
          {say("Looking through your documents…")}
        </p>
      )}
      {all?.length === 0 && (
        <p role="status" className="mt-4 text-sm text-ink3">
          {say(
            "You have no documents in PM yet. Add a file in Documents, or connect Google Drive in Settings, under Connectors.",
          )}
        </p>
      )}
      {all !== null && all.length >= SEARCH_FROM && (
        <Input
          type="search"
          aria-label={say("Search by title or folder")}
          placeholder={say("Search by title or folder")}
          value={search}
          onChange={(e) => {
            setSearch(e.target.value);
            setMost(PAGE);
          }}
          className="mt-4 w-full px-3 py-1.5 text-sm"
        />
      )}
      {all !== null && all.length > 0 && shown.length === 0 && (
        <p role="status" className="mt-4 text-sm text-ink3">
          {say("None of them has those words.")}
        </p>
      )}
      {!text && <RunHint of={shown.length} />}
      {groups.map(
        ([title, of]) =>
          of.length > 0 && (
            <section key={title} aria-label={title} className="mt-4">
              <h3 className="text-xs font-medium text-ink2">{title}</h3>
              <ul className="mt-1 divide-y divide-border">
                {of.map((d) => (
                  <TickRow
                    key={d.key}
                    checked={ticked.has(d.key)}
                    onTick={(e, on) => tick(e, d.key, on)}
                    title={d.title}
                    about={about(d)}
                  />
                ))}
              </ul>
            </section>
          ),
      )}
      {Math.max(fits.length, others.length) > most && (
        <Button
          size="sm"
          variant="tertiary"
          className="mt-3"
          onClick={() => setMost((was) => was + PAGE)}
        >
          {say("Show more")}
        </Button>
      )}
      {tooMany && (
        <p role="status" className="mt-3 text-sm text-ink3">
          {say(
            "That is more than {documentsmax} in one go. Untick some, and ask again for the rest.",
            { documentsmax: DOCUMENTS_MAX },
          )}
        </p>
      )}
    </Dialog>
  );
}
