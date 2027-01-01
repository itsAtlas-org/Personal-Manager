// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A company's list of speech models in Settings → Voice, to listen or to read aloud: who makes each, what it
// costs, and the one in use, which stays in the list whatever becomes of it there.

import { useCallback, useEffect, useState, type ReactNode } from "react";

import { formatDateOnly } from "../../lib/format";
import { say, sayCount } from "../../kit/lib/words";
import { Button, Callout } from "../ui";
import { ModelChoice } from "./VoiceParts";

/** So many are shown until all are asked for. */
const FIRST = 4;

interface Listed {
  id: string;
  name: string;
  maker: string | null;
  /** The day the company takes it away, `YYYY-MM-DD`. */
  ends: string | null;
}

/** What a company answers, and a way to ask again. `list` is null until it has. */
export function useOnlineList<T>(ask: () => Promise<T[]>) {
  const [list, setList] = useState<T[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const again = useCallback(() => {
    setFailed(null);
    ask()
      .then(setList)
      .catch((e) => setFailed(String(e)));
  }, [ask]);
  useEffect(again, [again]);
  return { list, failed, again };
}

/** Why the list didn't come, with a way to ask again. */
export function ListFailed({ why, onAgain }: { why: string; onAgain: () => void }) {
  return (
    <Callout tone="warning" size="sm" role="alert">
      {why}{" "}
      <Button variant="tertiary" size="xs" onClick={onAgain}>
        {say("Try again")}
      </Button>
    </Callout>
  );
}

/** The one PM would take is the first of the list. */
export function OnlineModels<T extends Listed>({
  group,
  label,
  heading,
  explain,
  from: { list, failed, again },
  chosen,
  onChoose,
  price,
  about,
  none,
}: {
  /** The name of the radio group. */
  group: string;
  label: string;
  heading: string;
  explain: ReactNode;
  from: ReturnType<typeof useOnlineList<T>>;
  chosen: string | null;
  onChoose: (model: T) => void;
  /** What an hour of speech costs, where the company says so. */
  price: (model: T) => string | null;
  about: (model: T) => string | undefined;
  /** Said of an empty list. */
  none: string;
}) {
  const [all, setAll] = useState(false);
  const models = list ?? [];
  const own = models.find((m) => m.id === chosen);
  // One more is no reason for a button.
  const short = !all && models.length > FIRST + 1;
  const shown = short ? models.slice(0, FIRST) : models;
  // The one in use is always there, also when it is further down the list.
  const rows = own && !shown.includes(own) ? [own, ...shown] : shown;
  const facts = (m: T) =>
    [
      m.maker && say("By {maker}", { maker: m.maker }),
      price(m),
      m.ends && say("until {day}", { day: formatDateOnly(m.ends) }),
    ]
      .filter(Boolean)
      .join(" · ");
  return (
    <>
      <div role="radiogroup" aria-label={label}>
        <div className="flex items-center gap-1 px-2 text-xs font-medium text-ink3">
          {heading}
          {explain}
        </div>
        {!list && !failed && (
          <p role="status" className="px-2 py-1.5 text-xs text-ink3">
            {say("Loading…")}
          </p>
        )}
        {/* It stays in use when the list didn't come, and when OpenRouter no longer has it. */}
        {chosen && !own && (list || failed) && (
          <ModelChoice
            id={chosen}
            name={chosen}
            facts={list ? say("OpenRouter no longer offers it.") : say("In use")}
            choice={{ group, chosen: true, onChoose: () => {} }}
          />
        )}
        {rows.map((m) => (
          <ModelChoice
            key={m.id}
            id={m.id}
            name={m.name}
            mark={m === models[0] && !m.ends ? say("PM’s choice") : undefined}
            facts={facts(m)}
            about={about(m)}
            choice={{ group, chosen: m.id === chosen, onChoose: () => onChoose(m) }}
          />
        ))}
      </div>
      {short && (
        <Button variant="tertiary" size="sm" onClick={() => setAll(true)}>
          {sayCount(models.length, "Show the {n} model", "Show all {n} models")}
        </Button>
      )}
      {failed && <ListFailed why={failed} onAgain={again} />}
      {list?.length === 0 && <p className="px-2 text-xs text-ink3">{none}</p>}
    </>
  );
}
