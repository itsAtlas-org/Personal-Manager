// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The money prompt's final wording (Bobby's, 2026-11-17), and the facts that pick each sentence.
// The model sentence names the whole Background list, local models included.

import { describe, expect, it } from "vitest";

import type { AiOwnKey, AiPromptInfo } from "../../lib/modsTypes";
import { MONEY_PROMPT_WORDS as W } from "./aiMoneyWords";

const info = (extra: Partial<AiPromptInfo> = {}): AiPromptInfo => ({
  route: "cloud",
  paid: true,
  unpriced: false,
  cloudModels: ["a/cheap", "b/dear"],
  localModel: null,
  suggestedCapUsd: 1,
  ownKey: null,
  capUsd: null,
  ...extra,
});

const own = (extra: Partial<AiPromptInfo> = {}, key: Partial<AiOwnKey> = {}) =>
  info({
    cloudModels: ["openai/gpt-6-luna"],
    ownKey: { provider: "openai", terms: "paid", countsNothing: false, aiAllowed: true, ...key },
    ...extra,
  });

const WHERE = "Settings → AI & Models";

describe("the money prompt's wording", () => {
  it("ships no placeholder mark on any sentence", () => {
    const all: string[] = [
      W.checking(),
      W.failed(),
      W.intro(),
      W.sends(),
      W.standingAuto(),
      W.capLabel(),
      W.capHelp(),
      W.capInvalid(),
      ...(["cloud", "local", "local-then-cloud", "cloud-for-power", "none"] as const).map((route) =>
        W.models(info({ route, localModel: "llama" })),
      ),
      W.cost(info()),
      W.cost(info({ paid: false })),
      W.cost(info({ paid: false, unpriced: true })),
      W.models(own()),
      W.sends(own()),
      W.cost(own()),
      W.cost(own({}, { countsNothing: true })),
      W.limit(1),
      W.ownLead("openai"),
      W.ownNo(own(), "openai"),
      W.ownSaid("gemini", true),
    ];
    expect(all.length).toBeGreaterThan(10);
    for (const s of all) {
      expect(s, s).not.toMatch(/pending|\[|\]|—|–/);
      expect(s.trim(), s).not.toBe("");
    }
  });

  it("states the final texts of the fixed sentences", () => {
    expect(W.intro()).toBe("This mod wants to ask an AI model to do things for it.");
    expect(W.sends()).toBe(
      "PM sends the text the mod writes to that model and nothing else of yours, and sends it only to providers that keep nothing.",
    );
    expect(W.capLabel()).toBe("Monthly limit");
    expect(W.capHelp()).toBe("You can change it any time in the Mods tab.");
    expect(W.cost(info())).toBe("It can cost real money.");
    expect(W.cost(info({ paid: false }))).toBe("A local model costs nothing.");
  });

  it("names the whole Background list, local included, and says a later change applies", () => {
    expect(W.models(info({ route: "local-then-cloud", localModel: "llama" }))).toBe(
      `It uses your Background models (${WHERE}), local ones included: a/cheap, b/dear and your local model llama. It tries your local model first. If you change them, it uses the new ones.`,
    );
    expect(W.models(info())).toBe(
      `It uses your Background models (${WHERE}): a/cheap and b/dear. If you change them, it uses the new ones.`,
    );
    expect(W.models(info({ cloudModels: ["a/cheap"] }))).toBe(
      `It uses your Background model (${WHERE}): a/cheap. If you change it, it uses the new one.`,
    );
    expect(
      W.models(info({ route: "local", paid: false, cloudModels: [], localModel: "llama" })),
    ).toBe(
      `It uses your Background model (${WHERE}): your local model llama. If you change it, it uses the new one.`,
    );
  });

  it("on battery says the list, then what applies now", () => {
    const said = W.models(info({ route: "cloud-for-power", localModel: "llama" }));
    expect(said).toContain("a/cheap, b/dear and your local model llama");
    expect(said).toContain("You are on battery, so right now it uses only the cloud ones.");
    expect(said.indexOf("local model llama")).toBeLessThan(said.indexOf("on battery"));
  });

  it("says plainly when there is no Background model a mod can use", () => {
    const none = info({ route: "none", paid: false, cloudModels: [], localModel: null });
    expect(W.models(none)).toBe(
      `PM has no Background model a mod can use, so its requests fail until you set one up in ${WHERE}.`,
    );
    expect(W.cost(none)).toBe("PM asks for a monthly limit before it first costs real money.");
  });

  it("says whether it can cost money from the facts, not from the route's name", () => {
    expect(W.cost(info({ paid: true }))).toContain("real money");
    expect(W.cost(info({ paid: false }))).toContain("costs nothing");
    expect(W.cost(info({ paid: false, unpriced: true }))).toContain("refused");
  });
});

describe("the words for your own key", () => {
  it("names the model and the key, then what applies now", () => {
    const head = `It uses your Background model (${WHERE}): openai/gpt-6-luna, on your own OpenAI key.`;
    const tail = " PM asks you again before this mod uses another company's key.";
    expect(W.models(own())).toBe(head + tail);
    expect(W.models(own({ route: "local-then-cloud", localModel: "llama" }))).toBe(
      `${head} It tries your local model llama first.${tail}`,
    );
    expect(W.models(own({ route: "cloud-for-power", localModel: "llama" }))).toBe(
      `${head} You are on battery, so right now it uses only your OpenAI key.${tail}`,
    );
  });

  it("says where the text goes and what each kind of key keeps", () => {
    expect(W.sends(own())).toBe(
      "What the mod writes for the model goes to OpenAI on your own key, under OpenAI's terms, not the zero data retention PM asks for on OpenRouter. It can include anything of yours this mod is allowed to read. OpenAI keeps requests for up to 30 days.",
    );
    expect(W.sends(own({}, { terms: "shared" }))).toContain(
      "You told PM your OpenAI project shares data, so OpenAI may train on it.",
    );
    const free = W.sends(own({}, { provider: "gemini", terms: "free" }));
    expect(free).toContain("goes to Google on your own key, under Google's terms");
    expect(free).toContain("may train on requests, and people at Google may read them.");
    const paid = W.sends(own({}, { provider: "gemini", terms: "paid" }));
    expect(paid).toContain("doesn't use them to improve its products");
    expect(W.sends(own({}, { provider: "anthropic" }))).toContain("up to 2 years");
    expect(W.sends(own({ route: "local-then-cloud", localModel: "llama" }))).toMatch(
      /^If your local model can't answer, what the mod writes for the model goes to OpenAI/,
    );
    for (const said of [free, paid]) expect(said).not.toContain("providers that keep nothing");
  });

  it("says who bills it, or that PM counts nothing for a known free key", () => {
    expect(W.cost(own())).toBe("It can cost real money, which OpenAI bills to you.");
    expect(W.cost(own({}, { provider: "gemini", terms: "free" }))).toBe(
      "It can cost real money, which Google bills to you.",
    );
    expect(W.cost(own({}, { provider: "gemini", terms: "free", countsNothing: true }))).toContain(
      "PM counts nothing for an answer on a free Gemini key.",
    );
    expect(W.cost(own({ unpriced: true, paid: false }))).toContain("refused");
  });

  it("says what No does, on battery too", () => {
    expect(W.ownNo(own(), "openai")).toBe(
      "No keeps this mod off your OpenAI key and changes nothing else.",
    );
    expect(W.ownNo(own({ route: "cloud-for-power" }), "openai")).toBe(
      "No keeps this mod off your OpenAI key. While you are on battery it then gets no AI.",
    );
  });
});
