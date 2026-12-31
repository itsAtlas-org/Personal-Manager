// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Every user-facing sentence of the money prompt (the first-use question for `ai`), in one place, so
// the wording is a one-place change. The facts they are built from (the route, the Background
// models, whether it can cost money, the suggested limit) come from the backend
// (`mod_ai_prompt_info`), never from the mod. Every model name is the person's own setting and is
// drawn as plain text by the caller.
//
// The model sentence names the WHOLE Background list, local models included, rather than the one
// model the next call would try first, so it stays true if the person changes models later.
//
// A request that would go to the person's own provider key (`info.ownKey`) is worded apart: it
// names the company and what it keeps, because that key isn't zero data retention, and it is one
// model, never a list.

import { DIRECT_PROVIDERS, type DirectProviderId } from "../../lib/directProviders";
import { inOllamaCloud, localModelWords } from "../../lib/ollamaCloud";
import type { AiOwnKey, AiPromptInfo } from "../../lib/modsTypes";
import { MAX_AI_CAP_USD } from "../../lib/modsTypes";
import { formatUsd } from "./aiCap";
import { say, sayList } from "../../kit/lib/words";

/** Where the person sets the Background models. */
const WHERE = say("Settings → AI & Models");

const nameOf = (provider: DirectProviderId): string => DIRECT_PROVIDERS[provider].name;

/** The model sentence for a request on the person's own key. */
function ownModels(info: AiPromptInfo, key: AiOwnKey): string {
  const name = nameOf(key.provider);
  const local = info.localModel;
  const now =
    info.route === "local-then-cloud"
      ? ` ${say("It tries {localModelWords} {local} first.", { localModelWords: localModelWords([local]), local })}`
      : info.route === "cloud-for-power"
        ? ` ${say("You are on battery, so right now it uses only your {name} key.", { name })}`
        : "";
  return say(
    "It uses your Background model ({where}): {x}, on your own {name} key.{now} PM asks you again before this mod uses another company's key.",
    { where: WHERE, x: info.cloudModels[0], name, now },
  );
}

/** Where the text goes on the person's own key, and what that company keeps. */
function ownSends(info: AiPromptInfo, key: AiOwnKey): string {
  const { company, retention } = DIRECT_PROVIDERS[key.provider];

  const kept = key.terms === "free" ? retention.free : retention.paid;
  const shared =
    key.terms === "shared"
      ? ` ${say("You told PM your OpenAI project shares data, so OpenAI may train on it.")}`
      : "";
  const ollama = inOllamaCloud(info.localModel)
    ? ` ${say("Your local model runs in Ollama's cloud, and what that keeps is up to Ollama.")}`
    : "";
  const goes =
    info.route === "local-then-cloud"
      ? say(
          "If your local model can't answer, what the mod writes for the model goes to {company} on your own key, under {company}'s terms, not the zero data retention PM asks for on OpenRouter.",
          { company },
        )
      : say(
          "What the mod writes for the model goes to {company} on your own key, under {company}'s terms, not the zero data retention PM asks for on OpenRouter.",
          { company },
        );
  return `${goes} ${say("It can include anything of yours this mod is allowed to read.")} ${kept}${shared}${ollama}`;
}

/** "A", "A and B", "A, B and C". */
const list = (items: string[]): string => sayList(items);

export const MONEY_PROMPT_WORDS = {
  /** What the prompt says while it asks PM about the route. */
  checking: () => say("Checking which AI model this would use…"),

  /** The route could not be read; Allow stays off. */
  failed: () =>
    say("PM couldn't check which AI model this would use, so it can't ask about money."),

  intro: () => say("This mod wants to ask an AI model to do things for it."),

  /** Which models the mod's request may go to: the whole Background list, by the facts. */
  models: (info: AiPromptInfo): string => {
    const cloud = info.cloudModels;
    const local = info.localModel;
    const mine = localModelWords([local]);
    const names = [...cloud, ...(local ? [`${mine} ${local}`] : [])];
    if (info.route === "none" || names.length === 0) {
      return say(
        "PM has no Background model a mod can use, so its requests fail until you set one up in {where}.",
        { where: WHERE },
      );
    }
    if (info.ownKey) return ownModels(info, info.ownKey);
    const many = names.length > 1;
    const head = many
      ? local && !inOllamaCloud(local)
        ? say("It uses your Background models ({where}), local ones included: {names}.", {
            where: WHERE,
            names: list(names),
          })
        : say("It uses your Background models ({where}): {names}.", {
            where: WHERE,
            names: list(names),
          })
      : say("It uses your Background model ({where}): {x}.", { where: WHERE, x: names[0] });
    const change = many
      ? say("If you change them, it uses the new ones.")
      : say("If you change it, it uses the new one.");
    // What applies now, when it differs from the list.
    const now =
      info.route === "local-then-cloud"
        ? ` ${say("It tries {mine} first.", { mine })}`
        : info.route === "cloud-for-power"
          ? ` ${say("You are on battery, so right now it uses only the cloud ones.")}`
          : "";
    return `${head}${now} ${change}`;
  },

  /** Where the mod's text goes. */
  sends: (info?: AiPromptInfo): string => {
    if (info?.ownKey) return ownSends(info, info.ownKey);
    return inOllamaCloud(info?.localModel)
      ? say(
          "PM sends the text the mod writes to that model and nothing else of yours. It uses only providers that keep nothing, except Ollama's cloud: what that keeps is up to Ollama.",
        )
      : say(
          "PM sends the text the mod writes to that model and nothing else of yours, and sends it only to providers that keep nothing.",
        );
  },

  /** What it costs, by the facts. */
  cost: (info: AiPromptInfo): string => {
    // No route: nothing to say a price of, and a model on this computer is not what it would use.
    if (info.route === "none")
      return say("PM asks for a monthly limit before it first costs real money.");
    if (info.unpriced)
      return say("PM can't tell what this costs, so the mod's requests will be refused.");
    if (info.ownKey?.countsNothing)
      return say(
        "PM counts nothing for an answer on a free Gemini key. It holds the listed price against the limit while a request runs, and keeps it if the request fails in a way that may have cost money.",
      );
    if (info.ownKey)
      return say("It can cost real money, which {company} bills to you.", {
        company: DIRECT_PROVIDERS[info.ownKey.provider].company,
      });
    if (info.paid) return say("It can cost real money.");
    return inOllamaCloud(info.localModel)
      ? say("PM counts no cost for a model in Ollama's cloud.")
      : say("A local model costs nothing.");
  },

  /** The standing line of `ai` for a mod that needs no first-use question (first party): the
   *  table lets it ask, and the money question comes when a request would cost money. */
  standingAuto: () =>
    say(
      "It can use a local model for free. Before it first costs real money, PM asks you for a monthly limit, and before it first uses your own key, PM asks you by name.",
    ),

  /** Said in place of the limit field when the mod already has a limit. */
  limit: (capUsd: number) =>
    say("It counts against the monthly limit you set for this mod: ${capUsd}.", {
      capUsd: formatUsd(capUsd),
    }),

  /** The line above the permission, when the mod may already use AI and only the key is asked. */
  ownLead: (provider: DirectProviderId) =>
    say("This would use your own {provider} key. The mod is asking to:", {
      provider: nameOf(provider),
    }),

  /** What No does then. On battery there is no local model to fall back to. */
  ownNo: (info: AiPromptInfo, provider: DirectProviderId) =>
    info.route === "cloud-for-power"
      ? say(
          "No keeps this mod off your {provider} key. While you are on battery it then gets no AI.",
          { provider: nameOf(provider) },
        )
      : say("No keeps this mod off your {provider} key and changes nothing else.", {
          provider: nameOf(provider),
        }),

  /** The Mods tab's line for an answer, beside its button. */
  ownSaid: (provider: DirectProviderId, yes: boolean) =>
    yes
      ? say("Your {provider} key: you said yes.", { provider: nameOf(provider) })
      : say("Your {provider} key: you said no.", { provider: nameOf(provider) }),

  capLabel: () => say("Monthly limit"),
  capHelp: () => say("You can change it any time in the Mods tab."),
  capInvalid: () =>
    say("Type an amount from 0 to {maxaicapusd}, like 1.00.", {
      maxaicapusd: new Intl.NumberFormat("en-US").format(MAX_AI_CAP_USD),
    }),
} as const;
