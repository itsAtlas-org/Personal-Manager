// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// One story, as every list draws it: the headline, who it is from and when, the publisher's own words,
// and the other sources that cover it. The button at the end of the line is the list's own (Save, or
// Remove and Undo).

import type { ReactNode, Ref } from "react";
import { cn } from "../../../../src/kit";
import { sourceOf } from "../news/sources";
import type { Story } from "../news/types";
import { whenText } from "../news/when";
import { OutLink, QUIET_LINK } from "./OutLink";
import { say } from "../../../../src/kit/lib/words";

export function StoryRow({
  story,
  source,
  others = [],
  now,
  headline,
  removed = false,
  action,
}: {
  story: Story;
  /** The source's name. A saved story's source may have left the catalogue, so the list says it. */
  source: string;
  others?: readonly Story[];
  now: number;
  headline?: Ref<HTMLAnchorElement>;
  /** Taken out of Saved a moment ago: only enough of it is left to know it by. */
  removed?: boolean;
  action: ReactNode;
}) {
  return (
    <li className="pm-story py-4">
      <h3 className="pm-story-title break-words font-head text-[1.05rem] font-semibold leading-snug">
        <OutLink
          ref={headline}
          href={story.url}
          className={cn(
            "underline decoration-ink4/50 decoration-1 underline-offset-4 hover:text-accent-text hover:decoration-accent-text",
            removed ? "text-ink3" : "text-ink",
          )}
        >
          {story.title}
        </OutLink>
      </h3>
      <div className="mt-1 flex items-start justify-between gap-3 text-xs text-ink3">
        <p className="min-w-0 flex-1 break-words py-1">
          {removed ? (
            say("Removed")
          ) : (
            <>
              <span className="text-ink2">{source}</span>
              {story.author !== "" && ` · ${story.author}`}
              {" · "}
              <span className="whitespace-nowrap">{whenText(story, now)}</span>
            </>
          )}
        </p>
        {action}
      </div>
      {story.excerpt !== "" && !removed && (
        <p className="pm-story-text mt-1 break-words text-sm leading-relaxed text-ink3">
          {story.excerpt}
        </p>
      )}
      {others.length > 0 && (
        <p className="mt-2 break-words text-xs text-ink3">
          {say("Also in")}{" "}
          {others.map((other, i) => {
            const name = sourceOf(other.source).name;
            return (
              <span key={other.id}>
                {i > 0 && ", "}
                <OutLink
                  href={other.url}
                  label={say("{name}: {text}", { name, text: other.title })}
                  title={other.title}
                  className={QUIET_LINK}
                >
                  {name}
                </OutLink>
              </span>
            );
          })}
        </p>
      )}
    </li>
  );
}
