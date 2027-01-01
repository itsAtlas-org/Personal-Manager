// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The two sides of a card, the same where it is asked and where it is made.

import { cn } from "../../../../src/kit";
import { say } from "../../../../src/kit/lib/words";
import {
  answerOf,
  hintsOf,
  hookOf,
  questionOf,
  shownOf,
  type Card,
  type Said,
} from "../recall/cards";
import { Picture } from "./Picture";

/** From so many letters on a question is read like a text, not like a title. */
const LONG = 120;

export const Lines = ({ lines, strong }: { lines: readonly Said[]; strong: boolean }) =>
  lines.length === 0 ? null : (
    <dl className={cn("space-y-1", strong ? "text-base text-ink" : "text-sm text-ink2")}>
      {lines.map(({ about, said }, at) => (
        <div key={at}>
          {about !== null && <dt className="text-xs text-ink3">{about}</dt>}
          <dd className="whitespace-pre-line break-words">{said}</dd>
        </div>
      ))}
    </dl>
  );

export function Question({
  card,
  open,
  small,
}: {
  card: Card;
  /** The answer is there too, so a part that is asked for isn't covered any more. */
  open: boolean;
  small: boolean;
}) {
  const before = shownOf(card, false);
  const after = shownOf(card, true);
  const shown = open && before?.id === after?.id ? after : before;
  const question = questionOf(card);
  return (
    <div className={small ? "space-y-2" : "space-y-4"}>
      <p className="text-xs text-ink3">{card.deck.title}</p>
      <h2
        className={cn(
          "whitespace-pre-line break-words font-head font-semibold text-ink",
          question.length > LONG ? "text-base" : small ? "text-lg" : "text-2xl",
        )}
      >
        {question}
      </h2>
      {shown !== null && <Picture shown={shown} low={small} />}
      <Lines lines={hintsOf(card)} strong={false} />
    </div>
  );
}

export function Answer({ card, small }: { card: Card; small: boolean }) {
  const before = shownOf(card, false);
  const after = shownOf(card, true);
  const hook = hookOf(card.item);
  return (
    <div className={cn("space-y-3 border-t border-rule", small ? "pt-3" : "pt-4")}>
      <Lines lines={answerOf(card)} strong />
      {after !== null && after.id !== before?.id && <Picture shown={after} low={small} />}
      {hook !== "" && (
        <p className="whitespace-pre-line break-words text-sm text-ink2">
          <span className="block text-xs text-ink3">{say("What helps it stick")}</span>
          {hook}
        </p>
      )}
    </div>
  );
}
