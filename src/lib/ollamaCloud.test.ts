// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// @vitest-environment jsdom

// The one rule for "this model runs in Ollama's cloud", and every place that words itself from it:
// such a model is never "This computer", "local" or saving power.

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { footerRow, localRowName } from "./directProviders";
import {
  acceptCloudModel,
  inOllamaCloud,
  localModelWords,
  namesACloudModel,
  needsCloudAsk,
  rememberServed,
} from "./ollamaCloud";
import { composerPowerTitle, consentText, powerDetail, powerSummary } from "./powerRoute";
import { INERT_POWER_VIEW } from "./powerRoute";
import {
  chipLabel,
  headDownNote,
  howParagraphs,
  localFailureLine,
  localLinkText,
  localPlaceLine,
  rowName,
  sectionFor,
} from "./roleRoute";
import { claudeRow, localRow, routeView } from "./routeFixture";
import type { ChatFallback, PowerRoleView, PowerView, Settings } from "./types";
import { viaLabel } from "./usageFormat";
import { MONEY_PROMPT_WORDS } from "../components/mods/aiMoneyWords";
import { fallbackCopy, listFallbackCopy } from "../components/FallbackStrip";
import { fromNowOnNote, offerNote, offerVia } from "./notWorking";

const ID = "gpt-oss:120b-cloud";
const cloudRow = localRow({ model: ID, name: ID });

afterEach(() => rememberServed([]));

describe("whether a model runs in Ollama's cloud", () => {
  // The cases of `names_a_cloud_model`'s tests in src-tauri/src/openai_compat.rs.
  it("reads the tag as Rust does", () => {
    for (const id of ["gpt-oss:120b-cloud", "deepseek-v3.1:671b-Cloud", "glm-4.6:cloud"])
      expect(namesACloudModel(id)).toBe(true);
    for (const id of ["cloud-writer:7b", "llama3.2", "registry.example.org:5000/x-cloud"])
      expect(namesACloudModel(id)).toBe(false);
  });

  it("takes the server's list for a copy under another name, and keeps it", () => {
    const served = [{ id: "mine:latest", embedding: false, cloud: true }];
    expect(inOllamaCloud("mine:latest")).toBe(false);
    expect(inOllamaCloud("mine:latest", served)).toBe(true);
    rememberServed(served);
    expect(inOllamaCloud("mine:latest")).toBe(true);
  });

  it("names the models in a sentence", () => {
    expect(localModelWords([ID, ID])).toBe("your model in Ollama's cloud");
    expect(localModelWords([ID, "llama3.2"])).toBe("your Local AI models");
    expect(localModelWords(["llama3.2", null])).toBe("your local model");
  });
});

describe("asking before a Local only job uses a cloud model", () => {
  beforeEach(() => localStorage.clear());

  it("asks until a yes, once for each model, and never for a model on the computer", () => {
    expect(needsCloudAsk("llama3.2")).toBe(false);
    expect(needsCloudAsk(null)).toBe(false);
    expect(needsCloudAsk(ID)).toBe(true);
    expect(
      needsCloudAsk("mine:latest", [{ id: "mine:latest", embedding: false, cloud: true }]),
    ).toBe(true);
    acceptCloudModel(ID);
    expect(needsCloudAsk(ID)).toBe(false);
    expect(needsCloudAsk("glm-4.6:cloud")).toBe(true);
    acceptCloudModel("glm-4.6:cloud");
    expect(needsCloudAsk(ID)).toBe(false);
    expect(needsCloudAsk("glm-4.6:cloud")).toBe(false);
  });

  it("counts a stored value it can't read as no yes yet, and can still keep one", () => {
    for (const bad of ["not json", '{"a":1}', `"${ID}"`]) {
      localStorage.setItem("pm.ollamaCloud.accepted", bad);
      expect(needsCloudAsk(ID)).toBe(true);
    }
    acceptCloudModel(ID);
    expect(needsCloudAsk(ID)).toBe(false);
  });
});

describe("a model in Ollama's cloud is never called this computer's", () => {
  // A copy under a name without the tag, which only the server's list knows about.
  const COPY = "mine:latest";
  const served = [{ id: COPY, embedding: false, cloud: true }];

  it("is found in the remembered list when the list given doesn't have it", () => {
    rememberServed(served);
    expect(inOllamaCloud(COPY, [{ id: "llama3.2", embedding: false, cloud: false }])).toBe(true);
  });

  it("in the strip for a role's list, a copy under another name too", () => {
    const step = (label: string) => ({
      label,
      company: "this computer",
      why: "your local model timed out",
      how: "failed" as const,
    });
    const strip = (label: string) =>
      listFallbackCopy({
        kind: "list",
        steps: [step(label)],
        answered: { label: "openai/gpt-x", via: "OpenRouter" },
      } as unknown as ChatFallback);
    rememberServed(served);
    for (const id of [ID, COPY]) {
      expect(strip(id)).toContain("(your model in Ollama's cloud timed out)");
      expect(strip(id)).toContain("This reply went to OpenRouter, not Ollama's cloud.");
    }
    expect(strip("llama3.2")).toContain("(your local model timed out)");
    expect(strip("llama3.2")).toContain("not this computer.");
  });

  it("on the not-working card, a copy under another name", () => {
    const offer = {
      kind: "local" as const,
      provider: "local" as const,
      model: COPY,
      company: "this computer",
      data_note: "The reply is written on this computer. What you typed goes to Brave.",
    };
    expect(offerVia(offer)).toBe("this computer");
    expect(offerNote(offer)).toBe(offer.data_note);
    rememberServed(served);
    expect(offerVia(offer)).toBe("Ollama's cloud");
    expect(fromNowOnNote(offer)).toBe("Chat will use Ollama's cloud from now on.");
    expect(offerNote(offer)).toBe("Goes to Ollama's cloud. What you typed goes to Brave.");
  });

  it("in the order fold", () => {
    expect(howParagraphs(false, ID).join(" ")).toContain("because PM has no cost to count for it.");
  });

  it("in the role lists", () => {
    expect(chipLabel(cloudRow)).toBe("Ollama's cloud");
    expect(rowName(cloudRow)).toBe(`${ID} (runs in Ollama's cloud)`);
    expect(localFailureLine(true, false, ID)).toBe(
      "If Ollama's cloud can't answer, nothing else is tried.",
    );
    expect(howParagraphs(false, ID).join(" ")).not.toMatch(/this computer/i);
    expect(sectionFor("local", null, false, { on: true, model: ID }).title).toBe("Ollama's cloud");
    expect(localLinkText(false, ID)).toBe(
      "Where your model in Ollama's cloud sits in each list is set in AI & Models",
    );
    expect(localPlaceLine("chat", routeView([cloudRow]))).toBe(
      "Your model in Ollama's cloud is Chat's only row.",
    );
    const down = claudeRow({ status: { kind: "no_key" } });
    expect(headDownNote(routeView([down, cloudRow]))).toBe(
      "Claude isn't working, Ollama's cloud is next",
    );
    expect(localRowName(false, [ID])).toBe("Your model in Ollama's cloud");
    expect(localRowName(false, [ID, "llama3.2"])).toBe("Your Local AI row");
  });

  it("in the sidebar's footer, Usage, a mod's money question and the fallback strip", () => {
    const route = routeView([claudeRow({ status: { kind: "no_key" } }), cloudRow]);
    expect(footerRow({ chat_route: route } as Settings, "chat").id).toBe("Ollama's cloud");
    expect(viaLabel("local", ID)).toBe("Ollama's cloud");
    const info = {
      route: "local" as const,
      paid: false,
      unpriced: false,
      cloudModels: [],
      localModel: ID,
      suggestedCapUsd: 0,
      ownKey: null,
      capUsd: null,
    };
    expect(MONEY_PROMPT_WORDS.models(info)).toContain(`your model in Ollama's cloud ${ID}`);
    expect(MONEY_PROMPT_WORDS.sends(info)).toContain("except Ollama's cloud: what that keeps");
    expect(MONEY_PROMPT_WORDS.cost(info)).toBe("PM counts no cost for a model in Ollama's cloud.");
    expect(fallbackCopy("hard_failure:timeout", ID)).toBe("your model in Ollama's cloud timed out");
  });

  it("on battery, where moving it saves nothing", () => {
    const role: PowerRoleView = {
      route: "needs_consent",
      blocked: null,
      local_model: ID,
      effective: "local_then_cloud",
      cloud_key: "present",
      cloud_provider: "openrouter",
      route_terms: null,
    };
    const power: PowerView = {
      ...INERT_POWER_VIEW,
      percent: 40,
      has_battery: true,
      chat: role,
      background: role,
    };
    const asked = consentText(power);
    expect(asked).toContain("That saves no power");
    expect(asked).not.toMatch(/reduce power|graphics card|your local model/);
    // Where nothing is saved the text already leaves the machine: it changes company, no more.
    expect(asked).toContain("what you send goes to OpenRouter instead of Ollama's cloud and is");
    type Company = PowerRoleView["cloud_provider"];
    const on = (chat: Company, background: Company, terms: PowerRoleView["route_terms"]) =>
      consentText({
        ...power,
        chat: { ...role, cloud_provider: chat, route_terms: terms },
        background: { ...role, cloud_provider: background, route_terms: terms },
      });
    expect(on("anthropic", "anthropic", "paid")).toContain(
      "what you send goes straight to Anthropic instead of Ollama's cloud, and Anthropic isn't zero data retention.",
    );
    expect(on("gemini", "gemini", "free")).toContain(
      "what you send goes straight to Google Gemini instead of Ollama's cloud on a key PM treats as FREE",
    );
    expect(on("openrouter", "anthropic", "paid")).toContain(
      "what you send goes to OpenRouter and Anthropic instead of Ollama's cloud, and what goes to Anthropic goes straight there",
    );
    for (const text of [
      asked,
      on("anthropic", "anthropic", "paid"),
      on("gemini", "gemini", "free"),
    ])
      expect(text).not.toContain("leaves this machine");
    expect(powerSummary("no_key", power)).toBe(
      "On battery, PM stays on your model in Ollama's cloud — there's no cloud key to move to.",
    );
    expect(powerDetail(ID)).toContain(
      "Its own model runs in Ollama's cloud, so this saves no power.",
    );
    expect(composerPowerTitle(ID)).toContain("Its own model runs in Ollama's cloud");
  });
});
