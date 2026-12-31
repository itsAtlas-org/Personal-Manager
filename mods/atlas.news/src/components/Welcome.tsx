// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The first run: pick topics, then start. Nothing is fetched and nothing is stored before the button,
// so the page says so.

import { useState } from "react";
import { Button } from "../../../../src/kit";
import { sourcesOf, TOPICS } from "../news/sources";
import type { NewsStore, TopicId } from "../news/types";
import { SwitchRow } from "./SwitchRow";
import { ABOUT_BRIEFINGS, listOf } from "./words";
import { say } from "../../../../src/kit/lib/words";

export function Welcome({
  onBegin,
}: {
  onBegin: (choice: Parameters<NewsStore["begin"]>[0]) => void;
}) {
  const [topics, setTopics] = useState<readonly TopicId[]>(TOPICS.map((t) => t.id));
  const [briefings, setBriefings] = useState(false);
  return (
    <div className="space-y-6">
      <section aria-labelledby="welcome">
        <h2 id="welcome" className="font-head text-xl font-semibold text-ink">
          {say("Choose what you want to follow")}
        </h2>
        <ul className="mt-2 divide-y divide-rule">
          {TOPICS.map(({ id, label }) => (
            <li key={id}>
              <SwitchRow
                label={label}
                about={listOf(sourcesOf(id).map((s) => s.name))}
                checked={topics.includes(id)}
                onChange={(on) =>
                  // In the page's own order, whichever was switched last.
                  setTopics(
                    TOPICS.map((t) => t.id).filter((t) => (t === id ? on : topics.includes(t))),
                  )
                }
              />
            </li>
          ))}
        </ul>
      </section>
      <div className="border-t border-rule">
        <SwitchRow
          label={say("AI briefings")}
          about={ABOUT_BRIEFINGS}
          checked={briefings}
          onChange={setBriefings}
        />
      </div>
      <div className="space-y-3">
        <Button
          variant="primary"
          size="lg"
          disabled={topics.length === 0}
          onClick={() => onBegin({ topics, briefings })}
        >
          {say("Start reading")}
        </Button>
        <p className="text-sm leading-relaxed text-ink3">
          {say(
            "Nothing is fetched until you press Start reading. You can change all of this later under Sources.",
          )}
        </p>
      </div>
    </div>
  );
}
