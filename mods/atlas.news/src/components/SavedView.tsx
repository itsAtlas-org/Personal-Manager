// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The saved stories. A story taken out keeps its place, with Undo on the button just pressed, until
// the person looks at another view: one slip shouldn't lose a story whose feed has long moved on.

import { useState } from "react";
import { Button, Callout, VisuallyHidden } from "../../../../src/kit";
import { isSourceId } from "../news/sources";
import type { NewsState, NewsStore } from "../news/types";
import { Credits } from "./Credits";
import { StoryRow } from "./StoryRow";
import { say } from "../../../../src/kit/lib/words";

export function SavedView({
  store,
  state,
  now,
}: {
  store: NewsStore;
  state: NewsState;
  now: number;
}) {
  const { saved, locked } = state;
  // The list as it was when the view opened, which is what holds the places.
  const [before] = useState(saved);
  // `n` makes each message a new one: a reader says nothing for text that didn't change.
  const [said, setSaid] = useState({ text: "", n: 0 });

  if (locked.saved) {
    return (
      <Callout tone="warning" size="md">
        {say(
          "News couldn't read your saved stories, so it has left them as they are. Nothing new can be saved for now. Open this tab again, or update News, to try again.",
        )}
      </Callout>
    );
  }

  const known = new Set(before.map((s) => s.id));
  const rows = [...saved.filter((s) => !known.has(s.id)), ...before];
  if (rows.length === 0) {
    return (
      <div className="space-y-1 py-6">
        <p className="font-head text-lg font-semibold text-ink">{say("Nothing saved yet.")}</p>
        <p className="text-sm leading-relaxed text-ink3">
          {say("Press Save beside a story to keep it here after its week is over.")}
        </p>
      </div>
    );
  }

  const kept = new Set(saved.map((s) => s.id));
  return (
    <>
      <VisuallyHidden role="status">
        <span key={said.n}>{said.text}</span>
      </VisuallyHidden>
      <ul className="pm-stories divide-y divide-rule">
        {rows.map((story) => {
          const removed = !kept.has(story.id);
          const word = removed ? say("Undo") : say("Remove");
          return (
            <StoryRow
              key={story.id}
              story={story}
              source={story.sourceName}
              now={now}
              removed={removed}
              action={
                <Button
                  variant={removed ? "secondary" : "tertiary"}
                  size="xs"
                  className={removed ? undefined : "-mr-1.5"}
                  aria-label={say("{name}: {text}", { name: word, text: story.title })}
                  onClick={() => {
                    if (removed) store.save(story);
                    else store.unsave(story.id);
                    const text = removed
                      ? say("Saved again.")
                      : say("Removed. Press again to undo.");
                    setSaid({ text, n: said.n + 1 });
                  }}
                >
                  {word}
                </Button>
              }
            />
          );
        })}
      </ul>
      <Credits shown={new Set(saved.map((s) => s.source).filter(isSourceId))} />
    </>
  );
}
