// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The wording and the pure decisions of the "not working" card, in one reviewable file. What depends
// on the failure itself (the reason line, the reassurance, the offers and their data notes) is built
// in Rust (`offers.rs`) from the typed failure; what does not (the buttons, the lines around them,
// the announcement, what "from now on" changes) lives here.

import { limitUsd } from "./dailyLimit";
import { inOllamaCloud, OLLAMA_CLOUD } from "./ollamaCloud";
import type { EntryRef, NotWorkingInfo, NotWorkingLimit, NotWorkingOffer } from "./types";
import { say, sayCount } from "../kit/lib/words";

/** The line above the buttons. A refusal is told differently: the same prompt would be refused
 *  again, so the person is asked to change the prompt or ask another model, and PM never re-sends it
 *  by itself. */
export function introLine(info: Pick<NotWorkingInfo, "class" | "offers">): string | null {
  if (info.offers.length === 0) return null;
  return info.class === "refused"
    ? say("Rephrase it, or ask another model:")
    : say("Use something else for this reply:");
}

/** Who answers an offer, for the button's name: "Google, your key", "OpenRouter", "this computer". */
/** A copy of a model under a name without the tag: only the server's list knows it runs in Ollama's
 *  cloud, and Rust, which built the offer, reads the tag alone. */
function copiedToCloud(offer: Pick<NotWorkingOffer, "provider" | "model">): boolean {
  return offer.provider === "local" && inOllamaCloud(offer.model);
}

function offerCompany(offer: Pick<NotWorkingOffer, "provider" | "model" | "company">): string {
  return copiedToCloud(offer) ? OLLAMA_CLOUD : offer.company;
}

/** The note under an offer: where the reply goes first, then whatever else Rust added. */
export function offerNote(
  offer: Pick<NotWorkingOffer, "provider" | "model" | "data_note">,
): string {
  return copiedToCloud(offer)
    ? `${say("Goes to {company}.", { company: OLLAMA_CLOUD })}${offer.data_note.replace(/^[^.]*\./, "")}`
    : offer.data_note;
}

export function offerVia(
  offer: Pick<NotWorkingOffer, "kind" | "company" | "provider" | "model">,
): string {
  switch (offer.kind) {
    case "same_key":
    case "other_company":
      return say("{company}, your key", { company: offer.company });
    case "openrouter":
      return offer.company;
    case "local":
      // "this computer", or "your Local AI server" when the server is another machine.
      return offerCompany(offer);
  }
}

/** A button's name: the model and who gets the reply. */
export function offerName(offer: NotWorkingOffer): string {
  return `${offer.label} (${offerVia(offer)})`;
}

/** The name of the quiet "from now on" button beside an offer. */
export function fromNowOnName(offer: Pick<NotWorkingOffer, "label">): string {
  return say("Use {label} from now on", { label: offer.label });
}

/** What "from now on" does, said once for the button's description: the company is named because it
 *  is the heaviest button on the card (every later Chat reply goes there). */
export function fromNowOnNote(
  offer: Pick<NotWorkingOffer, "company" | "provider" | "model">,
): string {
  return say("Chat will use {offer} from now on.", { offer: offerCompany(offer) });
}

/** The polite announcement when the card appears. It follows the headline: a refusal is not "not
 *  working", and no options is not "0 options". */
export function announcement(info: Pick<NotWorkingInfo, "headline" | "offers" | "class">): string {
  const n = info.offers.length;
  const options = n === 0 ? "" : ` ${sayCount(n, "{n} option.", "{n} options.")}`;
  if (info.class === "refused") {
    return `${info.headline}.${options}`;
  }
  const subject = info.headline.replace(/ isn't working right now$/, "");
  return say("{subject} isn't working.{options}", { subject, options });
}

/** The standing line for a reply stopped by the person's own daily limit. "At least" is the same
 *  honest floor the limit's own card uses: PM counts only what it logged. The figures print the way
 *  every other limit line prints them (`limitUsd`), so a limit under a cent never reads "$0.00". */
export function limitLine(limit: NotWorkingLimit): string {
  return say(
    "PM has logged at least {spentTodayUsd} of your {limitUsd} limit. It starts again at midnight (your day), or sooner if you raise the limit.",
    { spentTodayUsd: limitUsd(limit.spent_today_usd), limitUsd: limitUsd(limit.limit_usd) },
  );
}

/** Where "Raise your limit" lands in Settings → AI & Models: the block that holds that key's limit
 *  field. OpenRouter's sits with its key at the top; every other provider's is on its own card under
 *  "Your own keys". */
export function raiseLimitSection(limit: NotWorkingLimit | null | undefined): string {
  return limit?.provider === "openrouter" ? "sec-ai-keys" : "sec-ai-direct";
}

/** What a click on an offer asks the backend: the provider and the model the offer carried. */
export function entryOf(offer: NotWorkingOffer): EntryRef {
  return { provider: offer.provider, model: offer.model };
}

// "Use X from now on" is ONE list edit: `promoteEntry("chat", provider, model)` puts the offered row
// first in Chat's list (inserted, or moved there), after the same checks any list write gets. The
// card is only ever shown for a chat reply, so Background is never touched. Nothing here chooses the
// order of several settings any more: the list is the one truth.
