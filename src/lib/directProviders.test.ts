// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { describe, expect, it } from "vitest";

import appSource from "../App.tsx?raw";

import {
  adoptRoles,
  chatUpgradeApplies,
  DIRECT_PROVIDERS,
  directInfo,
  directNames,
  orList,
  directPickerRows,
  directReady,
  effortAfterModelChange,
  effortCaption,
  effortCoercedLine,
  effortLabel,
  effortOptions,
  effortToWrite,
  eligibleProviders,
  footerRow,
  isEligible,
  flippedLine,
  keyVerdict,
  modelWarning,
  movedLine,
  namesAnthropicMythos,
  notThereLine,
  offersRecheck,
  offersRecheckFor,
  pausedText,
  readsFree,
  recheckStores,
  refusalText,
  routeLabel,
  routeTitle,
  termsFor,
  tierBadge,
  pickerCaption,
  providerName,
  providerOptionLabel,
  recheckVerdict,
  roleDefaultEffort,
  roleIssue,
  roleIssueLine,
  routeNote,
  storedVerdict,
  unavailableLabel,
  wizardModelsLine,
} from "./directProviders";
import {
  anthropicView,
  directState,
  FABLE,
  FLASH,
  FLASH_LITE,
  geminiView,
  HAIKU,
  LUNA,
  openaiView,
  OPUS,
  PRO,
  settingsFor,
  SOL,
  SONNET,
  stateWith,
  TERRA,
} from "./directProvidersFixture";
import { claudeRow, geminiRow, localRow, orRow, routeView } from "./routeFixture";
import type { RegionRefusal } from "./types";

describe("effort levels", () => {
  it("names every level the catalogue can carry, and Title-cases one it has not met", () => {
    for (const [level, label] of [
      ["none", "Off"],
      ["minimal", "Minimal"],
      ["low", "Low"],
      ["medium", "Medium"],
      ["high", "High"],
      ["xhigh", "Extra high"],
      ["max", "Max"],
    ] as const) {
      expect(effortLabel(level)).toBe(label);
    }
    // A catalogue row from a newer PM can ship a level this version has no word for: never a throw.
    expect(effortLabel("ultra_deep")).toBe("Ultra deep");
    expect(effortLabel("")).toBe("");
    // Not the object's own prototype keys either.
    expect(effortLabel("constructor")).toBe("Constructor");
  });

  it("starts chat on the model's default and background on Low, or the lowest level it has", () => {
    expect(roleDefaultEffort("chat", SOL)).toBeNull();
    expect(roleDefaultEffort("background", LUNA)).toBe("low");
    expect(roleDefaultEffort("background", TERRA)).toBe("medium");
    expect(roleDefaultEffort("background", undefined)).toBeNull();
  });

  it("offers Model default to chat only, and marks background's own default", () => {
    expect(effortOptions("chat", SOL).map((o) => o.label)).toEqual([
      "Model default",
      "Low",
      "Medium",
      "High",
      "Extra high",
      "Max",
    ]);
    const bg = effortOptions("background", LUNA);
    expect(bg.map((o) => o.label)).toEqual(["Off", "Low (PM's default)", "Medium", "High"]);
    expect(bg.some((o) => o.value === "")).toBe(false);
    expect(effortOptions("chat", undefined)).toEqual([]);
  });

  it("keeps OpenAI's chat option worded as it always was, even for a row with its own default", () => {
    expect(TERRA.effort_default).toBe("medium");
    expect(effortOptions("chat", TERRA)[0]).toEqual({ value: "", label: "Model default" });
  });

  it("writes the role default as null, so a role on its default keeps tracking it", () => {
    expect(effortToWrite("chat", SOL, "")).toBeNull();
    expect(effortToWrite("chat", SOL, "high")).toBe("high");
    expect(effortToWrite("background", LUNA, "low")).toBeNull();
    expect(effortToWrite("background", LUNA, "high")).toBe("high");
  });

  it("keeps a chosen level the new model offers, and reports one it does not", () => {
    expect(effortAfterModelChange("chat", "high", SOL, LUNA)).toEqual({
      effort: "high",
      coercedFrom: null,
    });
    expect(effortAfterModelChange("chat", "max", SOL, LUNA)).toEqual({
      effort: null,
      coercedFrom: "max",
    });
    // A role on its default stays on it, and says nothing.
    expect(effortAfterModelChange("background", "low", LUNA, TERRA)).toEqual({
      effort: null,
      coercedFrom: null,
    });
    expect(effortAfterModelChange("chat", null, SOL, LUNA)).toEqual({
      effort: null,
      coercedFrom: null,
    });
    expect(effortCoercedLine("chat", LUNA, "max")).toBe(
      "Effort is now Model default. GPT-6 Luna doesn't have Max.",
    );
    expect(effortCoercedLine("background", TERRA, "low")).toBe(
      "Effort is now Medium. GPT-6.1 Terra doesn't have Low.",
    );
  });
});

// Bobby (3.221): Sonnet showed "Model default (High)" for Chat but "Low (PM's default)" and no
// Model default for Background, with nothing saying why. The line under the row says it.
describe("the effort line under a row", () => {
  const WHAT = "Effort is how hard the model thinks.";

  it("Chat on its default names the model's own level, the one in the option's brackets", () => {
    expect(effortCaption("chat", SONNET, null)).toBe(
      `${WHAT} Chat uses the model's own default, High, unless you pick one.`,
    );
    for (const model of [SONNET, OPUS, FABLE, HAIKU, FLASH, PRO]) {
      const named = /\((.+)\)/.exec(effortOptions("chat", model)[0].label)?.[1];
      expect(named, model.name).toBeTruthy();
      expect(effortCaption("chat", model, null), model.name).toBe(
        `${WHAT} Chat uses the model's own default, ${named}, unless you pick one.`,
      );
    }
  });

  it("OpenAI's bare Model default names no level", () => {
    expect(effortOptions("chat", LUNA)[0].label).toBe("Model default");
    for (const model of [SOL, LUNA, TERRA]) {
      expect(effortCaption("chat", model, null), model.name).toBe(
        `${WHAT} Chat uses the model's own default unless you pick one.`,
      );
    }
  });

  it("Background on PM's default says why Low, and which level is the model's own", () => {
    expect(effortCaption("background", SONNET, "low")).toBe(
      `${WHAT} Background work runs on Low to stay quick and cheap. Pick High for the model's own default.`,
    );
    expect(effortCaption("background", OPUS, "low")).toBe(
      `${WHAT} Background work runs on Low to stay quick and cheap. Pick Medium for the model's own default.`,
    );
    // The backend stores Background's default by name; a row that somehow holds none reads the same.
    expect(effortCaption("background", SONNET, null)).toBe(
      effortCaption("background", SONNET, "low"),
    );
    expect(effortCaption("background", FLASH, "low")).toBe(
      `${WHAT} Background work runs on Low to stay quick and cheap. Pick Medium for the model's own default.`,
    );
    // Flash-Lite's own default (Minimal) is below PM's, and still named.
    expect(effortCaption("background", FLASH_LITE, "low")).toBe(
      `${WHAT} Background work runs on Low to stay quick and cheap. Pick Minimal for the model's own default.`,
    );
    // OpenAI's own default isn't named anywhere, so nothing to point at; a model with no Low starts
    // on its lowest level.
    expect(effortCaption("background", LUNA, "low")).toBe(
      `${WHAT} Background work runs on Low to stay quick and cheap.`,
    );
    expect(effortCaption("background", TERRA, "medium")).toBe(
      `${WHAT} Background work runs on Medium to stay quick and cheap.`,
    );
  });

  it("a level the person chose is named, for either role", () => {
    // The model's own level, picked by name: said to be its default, which is what Model default
    // would have meant.
    expect(effortCaption("chat", SONNET, "high")).toBe(
      `${WHAT} Chat uses High, your choice, which is also the model's own default.`,
    );
    expect(effortCaption("chat", SOL, "xhigh")).toBe(`${WHAT} Chat uses Extra high, your choice.`);
    expect(effortCaption("background", SONNET, "medium")).toBe(
      `${WHAT} Background work uses Medium, your choice.`,
    );
    expect(effortCaption("background", FLASH_LITE, "minimal")).toBe(
      `${WHAT} Background work uses Minimal, your choice, which is also the model's own default.`,
    );
    expect(effortCaption("background", SONNET, "high")).toBe(
      `${WHAT} Background work uses High, your choice, which is also the model's own default.`,
    );
  });

  it("folds in Haiku's thinking-off line, for Background only, whatever the level", () => {
    expect(effortCaption("background", HAIKU, "low")).toBe(
      `${WHAT} Background work runs on Low to stay quick and cheap. Pick Medium for the model's own default. Low also switches Haiku's thinking off.`,
    );
    expect(effortCaption("background", HAIKU, "high")).toBe(
      `${WHAT} Background work uses High, your choice. Low also switches Haiku's thinking off.`,
    );
    expect(effortCaption("chat", HAIKU, null)).not.toMatch(/thinking off/);
    expect(effortCaption("background", SONNET, "low")).not.toMatch(/thinking off/);
  });

  it("never names one provider on another's rows, and says nothing without levels", () => {
    for (const model of [FLASH, FLASH_LITE, PRO, SOL, LUNA, TERRA]) {
      for (const [role, level] of [
        ["chat", null],
        ["chat", "high"],
        ["background", "low"],
        ["background", "high"],
      ] as const) {
        expect(effortCaption(role, model, level)).not.toMatch(/Claude|Anthropic|Haiku|Sonnet/);
      }
    }
    expect(effortCaption("chat", undefined, null)).toBeNull();
    expect(effortCaption("background", { ...SONNET, effort_levels: [] }, "low")).toBeNull();
  });
});

describe("provider words", () => {
  it("names a provider, and falls back to the raw word for one it has no card for", () => {
    expect(providerName("openrouter")).toBe("OpenRouter");
    expect(providerName("openai")).toBe("OpenAI");
    expect(providerName("gemini")).toBe("Google Gemini");
    expect(providerName("anthropic")).toBe("Anthropic");
    // A provider this version has no card for is still shown as its own word.
    expect(providerName("cohere")).toBe("cohere");
    expect(providerOptionLabel("openrouter")).toBe("OpenRouter (asks for zero data retention)");
    expect(providerOptionLabel("openai")).toBe("OpenAI, direct (no zero data retention)");
  });
});

describe("what a key check says", () => {
  it("words every outcome, and counts models", () => {
    expect(keyVerdict("ok", 4, "OpenAI")).toEqual({
      tone: "ok",
      text: "Key works. 4 OpenAI models are ready to use.",
    });
    expect(keyVerdict("ok", 1, "OpenAI").text).toContain(
      "Key works. 1 OpenAI model is ready to use.",
    );
    expect(keyVerdict("restricted", 0, "OpenAI")).toMatchObject({ tone: "warn" });
    expect(keyVerdict("restricted", 0, "OpenAI").text).toMatch(/^Saved\. This key is restricted/);
    for (const o of ["rejected", "region_blocked", "malformed", "unreachable"] as const) {
      const v = keyVerdict(o, 0, "OpenAI");
      expect(v.tone).toBe("refused");
      expect(v.text).toMatch(/^Not saved\./);
    }
    expect(keyVerdict("rejected", 0, "OpenAI").text).toContain("Admin key");
    expect(keyVerdict({ unexpected: 418 }, 0, "OpenAI").text).toBe(
      "Not saved. OpenAI answered with an error (418). Try again shortly.",
    );
  });

  it("says a key with no credit is saved, and what to do", () => {
    expect(keyVerdict("no_credit", 4, "OpenAI")).toEqual({
      tone: "warn",
      text: "Saved. Your OpenAI account is out of credit or at a spend limit, so chats won't work until you add credit or raise the limit at platform.openai.com. Then press Check again.",
    });
  });

  it("words a key that lists models but can't chat, and one that can do neither", () => {
    expect(keyVerdict("restricted", 4, "OpenAI", "read_only")).toEqual({
      tone: "warn",
      text: "Saved. This key can list models but can't chat. Give it access to chat in your OpenAI project, then press Check again.",
    });
    expect(keyVerdict("restricted", 0, "OpenAI", "no_access").text).toMatch(
      /^Saved\. This key can't list models or chat\..*press Check again\.$/,
    );
  });

  it("keeps OpenAI's and Gemini's own 'models and chat endpoints' wording, word for word", () => {
    // These two sentences predate Anthropic; only Anthropic's say "the models and chat" alone.
    expect(keyVerdict("restricted", 0, "OpenAI", "no_access").text).toBe(
      "Saved. This key can't list models or chat. Give it access to the models and chat endpoints in your OpenAI project, then press Check again.",
    );
    expect(keyVerdict("restricted", 0, "OpenAI").text).toBe(
      "Saved. This key is restricted, so PM can't see which models it can use. If a chat fails, give the key access to the models and chat endpoints in your OpenAI project.",
    );
    expect(keyVerdict("restricted", 0, "Google Gemini", "no_access").text).toBe(
      "Saved. This key can't list models or chat. Give it access to the models and chat endpoints in your Google Gemini project, then press Check again.",
    );
    expect(keyVerdict("restricted", 0, "Google Gemini").text).toBe(
      "Saved. This key is restricted, so PM can't see which models it can use. If a chat fails, give the key access to the models and chat endpoints in your Google Gemini project.",
    );
  });

  it("adds the chat-not-tried note to the listing's verdict, never a failure or no credit", () => {
    const v = keyVerdict("ok", 4, "OpenAI", "chat_untried");
    // A caveat is drawn as a warning, not a green tick.
    expect(v.tone).toBe("warn");
    expect(keyVerdict("ok", 4, "OpenAI").tone).toBe("ok");
    expect(v.text).toBe(
      "Key works. 4 OpenAI models are ready to use. PM couldn't try a chat just now.",
    );
    expect(keyVerdict("restricted", 0, "OpenAI", "chat_untried").text).toMatch(
      /PM couldn't try a chat just now\.$/,
    );
    expect(v.text).not.toMatch(/credit/);
  });

  it("offers Check again for no credit, a restricted key and an untried chat, not a plain working key", () => {
    expect(offersRecheck("no_credit")).toBe(true);
    expect(offersRecheck("restricted")).toBe(true);
    expect(offersRecheck("ok", "chat_untried")).toBe(true);
    expect(offersRecheck("ok")).toBe(false);
    expect(offersRecheck("ok", null)).toBe(false);
    expect(offersRecheck(undefined)).toBe(false);
  });

  it("drops 'Saved.' when a key that is already saved is checked again", () => {
    expect(recheckVerdict("no_credit", 4, "OpenAI").text).toMatch(
      /^Your OpenAI account is out of credit or at a spend limit/,
    );
    expect(recheckVerdict("restricted", 4, "OpenAI", "read_only").text).toMatch(
      /^This key can list models/,
    );
    expect(keyVerdict("no_credit", 4, "OpenAI").text).toMatch(/^Saved\. /);
  });

  it("says which answers a re-check stores, so trouble reaching the provider keeps the old verdict", () => {
    for (const o of ["ok", "restricted", "no_credit", "rejected", "region_blocked"] as const) {
      expect(recheckStores(o), o).toBe(true);
    }
    for (const o of ["unreachable", "malformed", { unexpected: 502 }] as const) {
      expect(recheckStores(o)).toBe(false);
    }
  });

  it("tells a refusal of a SAVED key without saying 'Not saved'", () => {
    for (const o of ["rejected", "region_blocked", "unreachable"] as const) {
      const v = recheckVerdict(o, 0, "OpenAI");
      expect(v.tone).toBe("refused");
      expect(v.text).not.toMatch(/Not saved/);
    }
    expect(recheckVerdict("ok", 4, "OpenAI")).toEqual(keyVerdict("ok", 4, "OpenAI"));
  });

  it("keeps a key with no credit eligible, and the picker's list from its listing", () => {
    const noCredit = openaiView({
      key_check: {
        at: "x",
        outcome: "no_credit",
        listed: ["openai/gpt-6.2-sol"],
        listed_total: 90,
      },
    });
    expect(isEligible(noCredit)).toBe(true);
    expect(directPickerRows(noCredit).find((r) => r.id === "openai/gpt-6-luna")?.unlisted).toBe(
      true,
    );
    expect(pickerCaption(noCredit)).toBe("Models your OpenAI key can use.");
    // A no-credit answer reached through a refused listing has no list to show.
    const blind = openaiView({
      key_check: { at: "x", outcome: "no_credit", listed: [], listed_total: 0 },
    });
    expect(directPickerRows(blind).some((r) => r.unlisted)).toBe(false);
    expect(pickerCaption(blind)).toBe("PM couldn't check which of these your key can use.");
  });

  it("names a role on a key with no credit, as its own issue", () => {
    const state = directState({
      view: openaiView({
        key_check: { at: "x", outcome: "no_credit", listed: [], listed_total: 0 },
      }),
      chat: "openai",
    });
    expect(roleIssue(state, "chat")).toBe("no_credit");
    expect(roleIssue(state, "background")).toBeNull();
    expect(roleIssueLine("no_credit", "chat", "OpenAI")).toBe(
      "Your OpenAI account is out of credit or at a spend limit, so this won't answer until you add credit or raise the limit.",
    );
  });

  it("shows an outcome it has no sentence for as itself, and counts it as not saved", () => {
    const v = keyVerdict("tier_blocked" as never, 0, "OpenAI");
    expect(v.tone).toBe("refused");
    expect(v.text).toContain("tier_blocked");
  });

  it("draws a stored verdict only beside a key that is really there", () => {
    expect(storedVerdict(openaiView(), "OpenAI")?.tone).toBe("ok");
    // A verdict carried in a backup, on a device with no key.
    expect(storedVerdict(openaiView({ key: "absent" }), "OpenAI")).toBeNull();
    expect(storedVerdict(openaiView({ key: "unreadable" }), "OpenAI")).toBeNull();
    expect(storedVerdict(openaiView({ key_check: null }), "OpenAI")).toBeNull();
  });
});

describe("who can be chosen, and what is wrong with a stored choice", () => {
  it("offers a provider only when it is on, keyed and not turned away", () => {
    expect(eligibleProviders(directState())).toHaveLength(1);
    expect(eligibleProviders(directState({ view: openaiView({ opted_in: false }) }))).toHaveLength(
      0,
    );
    expect(eligibleProviders(directState({ view: openaiView({ key: "absent" }) }))).toHaveLength(0);
    expect(
      eligibleProviders(
        directState({
          view: openaiView({
            key_check: { at: "x", outcome: "rejected", listed: [], listed_total: 0 },
          }),
        }),
      ),
    ).toHaveLength(0);
  });

  it("finds the reason a role cannot be answered, and words it", () => {
    expect(roleIssue(directState(), "chat")).toBeNull();
    expect(roleIssue(directState({ chat: "openai" }), "chat")).toBeNull();
    const off = directState({ chat: "openai", chatEffective: "openrouter" });
    expect(roleIssue(off, "chat")).toBe("turned_off");
    expect(roleIssueLine("turned_off", "chat", "OpenAI")).toBe("OpenAI is turned off above.");
    const missing = directState({ chat: "openai", view: openaiView({ key: "absent" }) });
    expect(roleIssue(missing, "chat")).toBe("key_missing");
    expect(roleIssueLine("key_missing", "chat", "OpenAI")).toBe(
      "Your OpenAI key is missing on this device. Add it above, or move Chat back to OpenRouter.",
    );
    const unreadable = directState({
      background: "openai",
      view: openaiView({ key: "unreadable" }),
    });
    expect(roleIssue(unreadable, "background")).toBe("key_unreadable");
    expect(roleIssueLine("key_unreadable", "background", "OpenAI")).toBe(
      "Background is set to OpenAI, but PM can't read your OpenAI key right now. Background won't answer until it can, or until you pick another provider.",
    );
  });

  it("labels the stored option when it cannot be chosen", () => {
    expect(
      unavailableLabel(
        "openai",
        directState({ chat: "openai", chatEffective: "openrouter" }),
        "chat",
      ),
    ).toBe("OpenAI (turned off)");
    expect(
      unavailableLabel(
        "openai",
        directState({ chat: "openai", view: openaiView({ key: "absent" }) }),
        "chat",
      ),
    ).toBe("OpenAI (no key)");
    expect(
      unavailableLabel(
        "openai",
        directState({ chat: "openai", view: openaiView({ key: "unreadable" }) }),
        "chat",
      ),
    ).toBe("OpenAI (key unreadable)");
  });
});

describe("what moved, and where a role's route goes", () => {
  const move = (role: "chat" | "background") => ({
    role,
    from: "openai" as const,
    to: "openrouter" as const,
  });

  it("says which roles went back, and warns when there is no OpenRouter key to land on", () => {
    const withKey = { chat: true, background: true };
    expect(movedLine([], withKey)).toBeNull();
    expect(movedLine([move("chat"), move("background")], withKey)).toBe(
      "Chat and Background are back on OpenRouter.",
    );
    expect(movedLine([move("chat")], withKey)).toBe("Chat is back on OpenRouter.");
    expect(movedLine([move("background")], withKey)).toBe("Background is back on OpenRouter.");
    expect(movedLine([move("chat")], { chat: false, background: true })).toBe(
      "Chat is back on OpenRouter, but there's no OpenRouter key yet. Add one above, or choose another provider.",
    );
  });

  it("says 'removed', not 'back on OpenRouter', for a role whose list kept other rows", () => {
    const withKey = { chat: true, background: true };
    const kept = (role: "chat" | "background") => ({ ...move(role), restored_default: false });
    expect(movedLine([kept("chat")], withKey, "Claude")).toBe("Removed Claude from Chat.");
    // Never the OpenRouter key warning for a list that did not go back to OpenRouter.
    expect(movedLine([kept("chat")], { chat: false, background: false }, "Claude")).toBe(
      "Removed Claude from Chat.",
    );
    expect(movedLine([kept("chat"), kept("background")], withKey, "Claude")).toBe(
      "Removed Claude from Chat and Background.",
    );
    // Mixed: one went back to OpenRouter, the other only lost the provider.
    expect(
      movedLine(
        [{ ...move("chat"), restored_default: true }, kept("background")],
        withKey,
        "Claude",
      ),
    ).toBe("Chat is back on OpenRouter. Removed Claude from Background.");
  });

  it("words the note under a direct role by its routing", () => {
    expect(routeNote("chat", "OpenAI", "cloud")).toBe(
      "Chat goes straight to OpenAI with your key. It isn't zero data retention.",
    );
    expect(routeNote("background", "OpenAI", "cloud")).toContain("sends parts of your documents");
    expect(routeNote("chat", "OpenAI", "local-then-cloud")).toBe(
      "OpenAI answers if your local model can't. That isn't zero data retention.",
    );
    expect(routeNote("background", "OpenAI", "local-then-cloud")).toContain(
      "answers background work if your local model can't",
    );
    expect(routeNote("chat", "OpenAI", "local")).toBe(
      "This job runs on your local model. OpenAI is only used if you switch it to a cloud routing.",
    );
  });
});

describe("the picker's rows", () => {
  it("turns per-million prices into per-token, and flags what the key's list leaves out", () => {
    const rows = directPickerRows(openaiView());
    const sol = rows.find((r) => r.id === SOL.id)!;
    expect(sol.prompt_price).toBeCloseTo(2 / 1_000_000, 12);
    expect(sol.completion_price).toBeCloseTo(10 / 1_000_000, 12);
    expect(sol.unlisted).toBe(false);
    expect(rows.find((r) => r.id === TERRA.id)!.unlisted).toBe(true);
    expect(sol.tip).toContain("cached input $0.10 per million tokens");
    expect(sol.tip).toContain("26-11-2026");
  });

  it("flags nothing when the key's list was never read, and says so in the caption", () => {
    const restricted = openaiView({
      key_check: { at: "x", outcome: "restricted", listed: [], listed_total: 0 },
    });
    expect(directPickerRows(restricted).some((r) => r.unlisted)).toBe(false);
    expect(pickerCaption(restricted)).toBe("PM couldn't check which of these your key can use.");
    expect(pickerCaption(openaiView())).toBe("Models your OpenAI key can use.");
  });

  it("shows a retirement date as DD-MM-YYYY", () => {
    const v = openaiView({ models: [{ ...SOL, retires_on: "2027-03-09" }] });
    expect(directPickerRows(v)[0].retires).toBe("09-03-2027");
  });
});

describe("the first-run wizard", () => {
  it("is ready with only a direct key once both roles resolve to a provider with a key", () => {
    expect(directReady(directState({ chat: "openai", background: "openai" }), false)).toBe(true);
    // A role still on OpenRouter with no OpenRouter key is a dead role.
    expect(directReady(directState({ chat: "openai" }), false)).toBe(false);
    expect(directReady(directState({ chat: "openai" }), true)).toBe(true);
    expect(directReady(null, true)).toBe(false);
    expect(
      directReady(
        directState({
          chat: "openai",
          background: "openai",
          view: openaiView({ opted_in: false }),
        }),
        false,
      ),
    ).toBe(false);
  });

  it("names the models that will answer", () => {
    const v = openaiView();
    expect(wizardModelsLine(v, true, true)).toBe(
      "PM will use GPT-6.2 Sol for chat and GPT-6 Luna for background work. You can change that later in Settings > AI & Models.",
    );
    expect(wizardModelsLine(v, true, false)).toContain("GPT-6.2 Sol for chat");
    expect(wizardModelsLine(v, false, false)).toBeNull();
  });
});

describe("the sidebar footer", () => {
  it("names the model that answers, not the head of OpenRouter's list, for a direct role", () => {
    const s = settingsFor({
      chat_provider: "openai",
      chat_cloud_model: "openai/gpt-6.2-sol",
    });
    // chat_models[0] is still Claude: the footer must not say so.
    expect(footerRow(s, "chat")).toEqual({
      id: "openai/gpt-6.2-sol",
      fallbacks: 0,
      via: "OpenAI direct",
      viaTitle: null,
      viaDue: false,
    });
    // The other role is untouched.
    expect(footerRow(s, "background")).toEqual({
      id: "google/gemini-2.5-flash",
      fallbacks: 0,
      via: null,
      viaTitle: null,
      viaDue: false,
    });
  });

  it("counts auto-switch fallbacks on OpenRouter as it always did", () => {
    const none = { viaTitle: null, viaDue: false };
    expect(footerRow(settingsFor(), "chat")).toEqual({
      id: "anthropic/claude-sonnet-4.6",
      fallbacks: 1,
      via: null,
      ...none,
    });
    expect(footerRow(null, "chat")).toEqual({ id: null, fallbacks: 0, via: null, ...none });
  });

  it("counts the rows behind the head for every provider once the list is the person's own", () => {
    const down = { kind: "not_working" as const };
    const edited = (rows: ReturnType<typeof claudeRow>[]) =>
      settingsFor({
        chat_provider: "anthropic",
        chat_cloud_model: "anthropic/claude-sonnet-5-5",
        chat_route: routeView(rows, false),
      });
    expect(footerRow(edited([claudeRow(), geminiRow(), localRow()]), "chat").fallbacks).toBe(2);
    // A row that can't answer isn't a fallback, and a head that can't answer is stepped over.
    expect(footerRow(edited([claudeRow(), geminiRow({ status: down })]), "chat").fallbacks).toBe(0);
    expect(
      footerRow(edited([claudeRow({ status: down }), geminiRow(), orRow("a/one")]), "chat")
        .fallbacks,
    ).toBe(1);
    // A role nobody edited keeps the words it always had (auto-switch's models).
    // (the stepped-over head is covered by its own test below)
    const derived = settingsFor({ chat_route: routeView([claudeRow(), geminiRow()], true) });
    expect(footerRow(derived, "chat").fallbacks).toBe(1);
    expect(
      footerRow(
        settingsFor({ chat_auto_switch: false, chat_route: routeView([orRow("a/1")], true) }),
        "chat",
      ).fallbacks,
    ).toBe(0);
  });

  it("names the first row that can answer when the head is down, never a model that is down", () => {
    const down = { kind: "not_working" as const };
    const s = settingsFor({
      chat_provider: "anthropic",
      chat_cloud_model: "anthropic/claude-sonnet-5-5",
      chat_route: routeView([claudeRow({ status: down }), geminiRow(), orRow("a/one")], false),
    });
    const row = footerRow(s, "chat");
    expect(row.id).toBe("gemini/gemini-3.8-flash");
    // "+1" is the rows behind THAT row, so it belongs to the model beside it.
    expect(row.fallbacks).toBe(1);
    expect(row.via).not.toMatch(/Claude|Anthropic/);
    // Another company's terms are not the head's: never read as free or paid from the head's field.
    expect(row.viaDue).toBe(false);
    // A head that can answer is the one named, as before.
    const ok = settingsFor({
      chat_provider: "anthropic",
      chat_cloud_model: "anthropic/claude-sonnet-5-5",
      chat_route: routeView([claudeRow(), geminiRow()], false),
    });
    expect(footerRow(ok, "chat").id).toBe("anthropic/claude-sonnet-5-5");
  });

  it("names This computer when the head is down and this computer is the first row that can answer", () => {
    const down = { kind: "not_working" as const };
    const edited = (local: ReturnType<typeof localRow>) =>
      settingsFor({
        chat_provider: "anthropic",
        chat_cloud_model: "anthropic/claude-sonnet-5-5",
        chat_route: routeView([claudeRow({ status: down }), local, geminiRow()], false),
      });
    const here = footerRow(edited(localRow()), "chat");
    // Not the down head's model, and not a cloud route: the words the list's own rows use.
    expect(here).toEqual({
      id: "This computer",
      fallbacks: 1,
      via: null,
      viaTitle: null,
      viaDue: false,
    });
    // A server on another machine is never called this computer.
    expect(footerRow(edited(localRow({ local_elsewhere: true })), "chat").id).toBe(
      "Your Local AI server",
    );
    // A This-computer row that is itself down is stepped over, as any row is.
    expect(footerRow(edited(localRow({ status: down })), "chat").id).toBe(
      "gemini/gemini-3.8-flash",
    );
  });

  it("says a Gemini route's terms from Settings, due-tinted when it is free or paused", () => {
    const on = (terms: "paid" | "free" | "blocked" | null | undefined) =>
      footerRow(
        settingsFor({
          chat_provider: "gemini",
          chat_cloud_model: "gemini/gemini-3.8-flash",
          chat_route_terms: terms,
        }),
        "chat",
      );
    expect(on("paid")).toMatchObject({ via: "Gemini direct, paid", viaDue: false });
    expect(on("free")).toMatchObject({ via: "Gemini direct, free", viaDue: true });
    expect(on("blocked")).toMatchObject({ via: "Gemini paused", viaDue: true });
    // A Settings that predates the field reads as free: Unknown is free.
    expect(on(undefined)).toMatchObject({ via: "Gemini direct, free", viaDue: true });
    // Rust's `null` is a role on Gemini with no key: nothing is known about the terms, so the footer
    // says only where the route goes (never "free", never the due tint).
    expect(on(null)).toEqual({
      id: "gemini/gemini-3.8-flash",
      fallbacks: 0,
      via: "Gemini direct",
      viaTitle: null,
      viaDue: false,
    });
    expect(on("paid").viaTitle).toBe(
      "Chat goes straight to Google Gemini with your own key, on Google's paid terms. It isn't zero data retention. Change it in Settings > AI & Models.",
    );
    expect(on("free").viaTitle).toMatch(/train on what you send and people at Google may read it/);
    // The key may be paid and merely unchecked: the title says PM treats it as free.
    expect(on("free").viaTitle).toMatch(/a key PM treats as free\. If it is free/);
    expect(on("paid").viaTitle).not.toMatch(/free/i);
  });
});

describe("the context meter's larger-model switch", () => {
  it("rewrites chat's list only while chat is on OpenRouter", () => {
    expect(chatUpgradeApplies(settingsFor())).toBe(true);
    expect(chatUpgradeApplies(null)).toBe(true);
    expect(chatUpgradeApplies(settingsFor({ chat_provider: "openai" }))).toBe(false);
    // A word this version has no card for is not OpenRouter either.
    expect(chatUpgradeApplies(settingsFor({ chat_provider: "gemini" }))).toBe(false);
  });

  // The meter reads the row that answered, so a list whose head is a key of the person's own can be
  // answering from an OpenRouter row lower down: the switch applies once an edited list holds one.
  it("applies to an edited list with an OpenRouter row even when its head is the person's own key", () => {
    const own = { chat_provider: "anthropic" as const };
    const withOr = settingsFor({ ...own, chat_route: routeView([claudeRow(), orRow("a/one")]) });
    expect(chatUpgradeApplies(withOr)).toBe(true);
    const withoutOr = settingsFor({ ...own, chat_route: routeView([claudeRow(), geminiRow()]) });
    expect(chatUpgradeApplies(withoutOr)).toBe(false);
    // A list nobody edited keeps the head-only rule.
    const derived = settingsFor({ ...own, chat_route: routeView([orRow("a/one")], true) });
    expect(chatUpgradeApplies(derived)).toBe(false);
  });

  // `chat_provider` reads "openrouter" for an edited list with no cloud row at all (the inert value),
  // and the click would then ADD an OpenRouter row the person never listed.
  it("does not apply to an edited list with no OpenRouter row, whatever chat_provider reads", () => {
    const localOnly = settingsFor({
      chat_provider: "openrouter",
      chat_route: routeView([localRow()]),
    });
    expect(chatUpgradeApplies(localOnly)).toBe(false);
    const claudeOnly = settingsFor({
      chat_provider: "openrouter",
      chat_route: routeView([claudeRow()]),
    });
    expect(chatUpgradeApplies(claudeOnly)).toBe(false);
  });

  // R11: the guard moved out of App into `upgradeChatModel` (lib/roleRoute.ts), so the unused saved
  // models a first edit leaves out can be said; its behaviour is pinned in roleRoute.test.ts ("never
  // writes the OpenRouter list for a chat on a provider of the person's own"). What is left to pin
  // here is the wiring: App's handleUpgrade writes only through it, never with the one-model switch
  // itself.
  // R11 (audit S1): the write is now the ONE-model switch (`switchToLargerChatModel`), which moves a
  // single row and leaves the rest of the list where it is, not the whole OpenRouter set.
  it("is what App's handleUpgrade goes through before it writes anything", () => {
    const body = appSource.slice(appSource.indexOf("function handleUpgrade("));
    const handler = body.slice(0, body.indexOf("\n  }\n"));
    const call = "upgradeChatModel(settings, modelId, switchToLargerChatModel)";
    expect(handler).toContain(call);
    expect(handler.replace(call, "")).not.toContain("switchToLargerChatModel(");
  });
});

// ---- Google Gemini: the tier is a second axis, and the UI only words what Rust decided -----------

const UK: RegionRefusal = {
  kind: "uk",
  label: "the United Kingdom",
  zone: "Europe/London",
  basis: "free",
};
const UNPLACED: RegionRefusal = { kind: "unplaceable", label: "x", zone: "UTC", basis: "free" };
const gemini = () => directInfo("gemini")!;
const freeView = (over = {}) =>
  geminiView({
    tier: "free",
    key_check: {
      at: "x",
      outcome: "ok",
      listed: [FLASH.id],
      listed_total: 49,
      tier: "free",
      flipped_free_at: null,
    },
    ...over,
  });

// The same table as Rust's `anthropic_mythos_on_openrouter_is_matched_by_naming_not_by_a_word`
// (direct_models.rs): the picker's wall and the engine's refusal must agree on every id.
describe("Anthropic's Mythos on OpenRouter", () => {
  it("is matched by Anthropic's own naming, never by a word another vendor's model carries", () => {
    for (const yes of [
      "anthropic/claude-mythos-5-2",
      "Anthropic/Claude-MYTHOS-preview",
      "~anthropic/claude-mythos-latest",
      "anthropic/mythos",
      "anthropic/claude-mythos-5-2:thinking",
      "  anthropic/claude-mythos-5-2  ",
      "claude-mythos-5-2",
    ]) {
      expect(namesAnthropicMythos(yes), yes).toBe(true);
    }
    for (const no of [
      "gryphe/mythomax-l2-13b",
      "gryphe/mythalion-13b",
      "anthropic/claude-sonnet-5-5",
      "anthropic/claude-haiku-5-5",
      "openai/mythos",
      "someone/mythos-8b",
      "",
    ]) {
      expect(namesAnthropicMythos(no), no).toBe(false);
    }
  });
});

describe("Gemini's warning, by verdict", () => {
  it("says the free-tier rule before any key is pasted, and never claims zero data retention", () => {
    const t = termsFor(gemini(), geminiView({ key: "absent", key_check: null, tier: null }));
    expect(t.tone).toBe("warning");
    expect(t.headline).toBe("This isn't zero data retention.");
    expect(t.points.join(" ")).toMatch(/free Gemini key lets Google train/);
    expect(t.points.join(" ")).toMatch(
      /UK, the EU, Iceland, Liechtenstein, Norway and Switzerland/,
    );
  });

  it("words paid, free, unknown and unchecked differently, danger for all but paid", () => {
    const paid = termsFor(gemini(), geminiView());
    expect(paid.tone).toBe("warning");
    expect(paid.points[0]).toMatch(/doesn't use what you send to improve its products/);
    const free = termsFor(gemini(), freeView());
    expect(free.tone).toBe("danger");
    expect(free.headline).toMatch(/train on what you send, and people at Google may read it/);
    const unknown = termsFor(gemini(), geminiView({ tier: "unknown" }));
    expect(unknown.tone).toBe("danger");
    expect(unknown.points[0]).toMatch(/couldn't tell whether this key is free or paid/);
    // A key with NO usable verdict says nothing was asked, which is not "couldn't tell".
    const none = termsFor(gemini(), geminiView({ tier: null }));
    expect(none.tone).toBe("danger");
    expect(none.headline).toBe("PM hasn't checked this key, so it treats it as free.");
    expect(JSON.stringify(none)).not.toMatch(/couldn't tell/);
    for (const t of [paid, free, unknown, none]) {
      expect(JSON.stringify(t)).not.toMatch(/sends zero data retention/);
    }
  });

  it("keeps OpenAI's one warning and its shared headline", () => {
    const o = directInfo("openai")!;
    expect(termsFor(o, openaiView()).headline).toBe("This isn't zero data retention.");
    expect(termsFor(o, openaiView({ shares_data: true })).headline).toBe(
      "OpenAI may train on what you send.",
    );
  });
});

describe("the tier badge", () => {
  it("is real words with a decorative glyph, one per verdict", () => {
    expect(tierBadge(gemini(), geminiView())).toEqual({
      glyph: "✓",
      text: "Paid key",
      tone: "ok",
    });
    expect(tierBadge(gemini(), freeView())).toMatchObject({ glyph: "⚠", text: "Free key" });
    expect(tierBadge(gemini(), geminiView({ tier: "unknown" }))?.text).toBe(
      "Free key (PM couldn't tell)",
    );
    // A present key with no verdict for it is "not checked", never "couldn't tell".
    expect(tierBadge(gemini(), geminiView({ tier: null }))?.text).toBe(
      "Not checked yet (treated as free)",
    );
  });

  it("adds paused or out of credit, and is absent without a key or without tiers", () => {
    expect(tierBadge(gemini(), freeView({ blocked: UK }))?.text).toBe("Free key (paused)");
    const empty = geminiView({
      key_check: { at: "x", outcome: "no_credit", listed: [], listed_total: 0, tier: "paid" },
    });
    expect(tierBadge(gemini(), empty)?.text).toBe("Paid key (out of credit)");
    expect(tierBadge(gemini(), geminiView({ key: "absent" }))).toBeNull();
    expect(tierBadge(directInfo("openai")!, openaiView())).toBeNull();
  });
});

describe("what a Gemini key check says", () => {
  const v = (outcome: Parameters<typeof keyVerdict>[0], tier?: "paid" | "free" | "unknown") =>
    keyVerdict(outcome, 3, "Google Gemini", undefined, { info: gemini(), tier });

  it("words a paid key as working and on paid terms", () => {
    expect(v("ok", "paid")).toEqual({
      tone: "ok",
      text: "Key works. It's on Google's paid terms. 3 Gemini models are ready to use.",
    });
    expect(
      keyVerdict("ok", 1, "Google Gemini", undefined, { info: gemini(), tier: "paid" }).text,
    ).toContain("1 Gemini model is ready to use.");
    expect(
      keyVerdict("ok", 0, "Google Gemini", undefined, { info: gemini(), tier: "paid" }).text,
    ).toMatch(/none of the models PM knows are in its list/);
  });

  it("warns on a free or unknown key outside the region, and never draws a tick", () => {
    expect(v("ok", "free")).toEqual({
      tone: "warn",
      text: `Saved. This key is on Google's free tier, so Google may train on what you send. 3 Gemini models are ready, but models marked "Needs a paid key" won't work on it.`,
    });
    expect(v("ok", "unknown")).toEqual({
      tone: "warn",
      text: "Saved. PM couldn't tell whether this key is free or paid, so it treats it as free: Google may train on what you send.",
    });
    // A tier that never arrived reads as Unknown.
    expect(v("ok").text).toMatch(/couldn't tell/);
  });

  it("words an empty prepay balance with the word the backend uses, no_credit", () => {
    expect(v("no_credit").text).toBe(
      "Saved. This key is paid, but its prepay balance is empty, so Google has stopped it. Add credit at aistudio.google.com/billing, then press Check again.",
    );
    // And OpenAI's own sentence is unchanged.
    expect(keyVerdict("no_credit", 3, "OpenAI").text).toMatch(/platform\.openai\.com/);
  });

  it("refuses with Google's reasons, and says busy is not a connection problem", () => {
    expect(v("needs_verification")).toEqual({
      tone: "refused",
      text: "Not saved. Google wants this project verified in AI Studio before the key can be used. Verify it, then press Save and check again.",
    });
    expect(v("rejected").text).toMatch(/^Not saved\. Google says this key isn't right\./);
    expect(v("rejected").text).toMatch(/leaked keys, old keys with no restrictions/);
    expect(v("region_blocked").text).toMatch(/doesn't offer free Gemini keys where you are/);
    const busy = v("busy");
    expect(busy.tone).toBe("refused");
    expect(busy.text).toBe(
      "Google was busy or limiting requests, so PM couldn't check the key. Nothing was decided. Wait a minute and press Save and check again.",
    );
    expect(busy.text).not.toMatch(/connection/);
    expect(v("unreachable").text).toBe(
      "Not saved. PM couldn't reach Google to check it. Check your connection and try again.",
    );
    expect(v("free_key_refused")).toEqual({
      tone: "refused",
      text: "Not saved. It's a free key and PM only uses paid keys where you are.",
    });
  });

  it("shows a word it has no sentence for as itself", () => {
    expect(v("brand_new_word" as never).text).toContain("brand_new_word");
  });

  it("keeps a re-check neutral beside a pause, and drops 'Saved.' otherwise", () => {
    const r = recheckVerdict("ok", 3, "Google Gemini", undefined, {
      info: gemini(),
      tier: "free",
      refusal: UK,
    });
    expect(r).toEqual({ tone: "warn", text: "Checked: this key still reads as free." });
    expect(r.text).not.toMatch(/Saved/);
    const plain = recheckVerdict("ok", 3, "Google Gemini", undefined, {
      info: gemini(),
      tier: "free",
    });
    expect(plain.text).toMatch(/^This key is on Google's free tier/);
    expect(recheckVerdict("busy", 0, "Google Gemini", undefined, { info: gemini() }).text).toMatch(
      /press Check again\.$/,
    );
  });

  it("stores a verification answer on re-check and never a busy one", () => {
    expect(recheckStores("needs_verification")).toBe(true);
    expect(recheckStores("busy")).toBe(false);
  });

  it("hides a stored verdict that isn't about THIS key", () => {
    // A carried row beside a different key reads as no verdict: no "Key works" about another key.
    expect(storedVerdict(geminiView({ tier: null }), "Google Gemini")).toBeNull();
    expect(storedVerdict(geminiView(), "Google Gemini")?.text).toMatch(/paid terms/);
    expect(storedVerdict(freeView({ blocked: UK }), "Google Gemini")?.text).toBe(
      "Checked: this key still reads as free.",
    );
  });
});

describe("the paused and refused sentences", () => {
  it("names where PM thinks you are and what it read", () => {
    expect(pausedText(gemini(), UK, "free")).toBe(
      "Gemini is paused. Your key reads as free, and PM thinks you're in the United Kingdom (it read your computer's time zone as Europe/London). Google's terms only allow paid keys there, so PM won't use it. Make the project paid in AI Studio, then press Check again.",
    );
    expect(pausedText(gemini(), UNPLACED, "free")).toBe(
      "Gemini is paused. Your key reads as free, and PM can't tell where this computer is (its time zone reads as UTC), so it only uses paid keys. Set your computer's time zone, or make the project paid in AI Studio, then press Check again.",
    );
    expect(pausedText(gemini(), { ...UNPLACED, zone: "" }, "free")).toContain("reads as unknown");
  });

  it("leads with Google's own word when it told PM the project is free", () => {
    expect(pausedText(gemini(), UK, "free", "2026-11-26T10:00:00Z")).toMatch(
      /^Google told PM on 26-11-2026 that this project is on the free tier\. Gemini is paused\./,
    );
    expect(flippedLine("2026-11-26T10:00:00Z")).toBe(
      "Google told PM on 26-11-2026 that this project is now on the free tier, so Google may use what you send to improve its products. Make the project paid in AI Studio, then press Check again.",
    );
  });

  it("says 'hasn't checked' for no verdict and 'couldn't tell' for an unknown one", () => {
    const unknown: RegionRefusal = { ...UK, basis: "unknown" };
    expect(pausedText(gemini(), unknown, null)).toContain(
      "PM hasn't checked your key, so it treats it as free, and PM thinks you're in",
    );
    expect(pausedText(gemini(), unknown, "unknown")).toContain(
      "PM couldn't tell whether your key is free or paid, so it treats it as free, and",
    );
  });

  it("tells a typed free key it wasn't saved, with the zone and the way out", () => {
    expect(refusalText(UK)).toMatch(
      /^It's a free key, and PM thinks you're in the United Kingdom: it read your computer's time zone as Europe\/London\./,
    );
    expect(refusalText(UK)).toMatch(
      /link billing to the key's project in AI Studio and add prepay credit/,
    );
    expect(refusalText({ ...UK, basis: "unknown" })).toMatch(
      /^PM couldn't tell whether it's free or paid, so it treats it as free, and PM thinks/,
    );
    expect(refusalText(UNPLACED)).toMatch(
      /can't tell where this computer is \(its time zone reads as UTC\)/,
    );
    expect(notThereLine(UK)).toBe(
      "Not in the United Kingdom? Set your computer's time zone to where you really are, then press Check again.",
    );
    expect(notThereLine(UNPLACED)).toBeNull();
  });
});

describe("who Gemini can be picked for, and what is wrong with a role on it", () => {
  const paused = freeView({ blocked: UK });
  const empty = geminiView({
    key_check: { at: "x", outcome: "no_credit", listed: [], listed_total: 0, tier: "paid" },
  });

  it("never offers a paused or out-of-credit Gemini, but still offers OpenAI with no credit", () => {
    expect(isEligible(geminiView())).toBe(true);
    expect(isEligible(paused)).toBe(false);
    expect(isEligible(empty)).toBe(false);
    expect(
      isEligible(
        openaiView({ key_check: { at: "x", outcome: "no_credit", listed: [], listed_total: 0 } }),
      ),
    ).toBe(true);
  });

  it("gives a role already on a paused Gemini its own issue and label", () => {
    const state = stateWith([paused], { chat: "gemini" });
    expect(roleIssue(state, "chat")).toBe("blocked");
    expect(
      roleIssueLine("blocked", "chat", "Google Gemini", {
        id: "gemini",
        blocked: UK,
        tier: "free",
      }),
    ).toBe(
      "Chat is set to Google Gemini, but Gemini is paused (your key reads as free and PM thinks you're in the United Kingdom). Chat won't answer until the project is paid, or until you pick another provider.",
    );
    expect(unavailableLabel("gemini", state, "chat")).toBe("Google Gemini (paused)");
  });

  it("gives a role on an empty prepaid Gemini its own line and label", () => {
    const state = stateWith([empty], { background: "gemini" });
    expect(roleIssue(state, "background")).toBe("no_credit");
    expect(roleIssueLine("no_credit", "background", "Google Gemini", { id: "gemini" })).toBe(
      "Background is set to Google Gemini, but its prepay balance is empty. Background won't answer until you add credit in AI Studio, or you pick another provider.",
    );
    expect(unavailableLabel("gemini", state, "background")).toBe("Google Gemini (out of credit)");
  });

  it("makes the wizard unable to finish on a paused provider", () => {
    expect(directReady(stateWith([paused], { chat: "gemini", background: "gemini" }), false)).toBe(
      false,
    );
    expect(
      directReady(stateWith([geminiView()], { chat: "gemini", background: "gemini" }), false),
    ).toBe(true);
  });

  it("adopts a paid key for both roles and a free or unknown one for chat only", () => {
    expect(adoptRoles(geminiView())).toEqual(["chat", "background"]);
    expect(adoptRoles(freeView())).toEqual(["chat"]);
    expect(adoptRoles(geminiView({ tier: "unknown" }))).toEqual(["chat"]);
    expect(adoptRoles(geminiView({ tier: null }))).toEqual(["chat"]);
    // Nothing that can't be picked is adopted.
    expect(adoptRoles(freeView({ blocked: UK }))).toEqual([]);
    expect(adoptRoles(openaiView())).toEqual(["chat", "background"]);
    expect(adoptRoles(undefined)).toEqual([]);
  });

  it("offers Check again for everything but a known-paid, working key", () => {
    const ok = { outcome: "ok" as const };
    expect(offersRecheckFor(gemini(), ok, "paid", null)).toBe(false);
    expect(offersRecheckFor(gemini(), ok, "free", null)).toBe(true);
    expect(offersRecheckFor(gemini(), ok, "unknown", null)).toBe(true);
    expect(offersRecheckFor(gemini(), ok, null, null)).toBe(true);
    expect(offersRecheckFor(gemini(), ok, "paid", UK)).toBe(true);
    expect(offersRecheckFor(gemini(), { outcome: "needs_verification" }, "paid", null)).toBe(true);
    // OpenAI has no tiers: only its own verdicts offer it.
    expect(offersRecheckFor(directInfo("openai")!, ok, null, null)).toBe(false);
  });
});

describe("the picker's Gemini rows", () => {
  it("flags a paid-only model against a key that reads as free, and only then", () => {
    const flag = (v: ReturnType<typeof geminiView>) =>
      directPickerRows(v).find((r) => r.id === PRO.id)?.note;
    expect(flag(geminiView())).toBeNull();
    expect(flag(freeView())).toBe("Needs a paid key");
    expect(flag(geminiView({ tier: null }))).toBe("Needs a paid key");
    // A model with a free allowance is never flagged.
    expect(directPickerRows(freeView()).find((r) => r.id === FLASH.id)?.note).toBeNull();
    expect(readsFree(freeView())).toBe(true);
    expect(readsFree(openaiView())).toBe(false);
  });

  it("says when a price rises", () => {
    const flash = directPickerRows(geminiView()).find((r) => r.id === FLASH.id);
    expect(flash?.tip).toContain(
      "Rises to $1.50 in and $7.50 out per million tokens on 01-01-2027.",
    );
    expect(directPickerRows(geminiView()).find((r) => r.id === PRO.id)?.tip).not.toMatch(/Rises/);
  });

  it("names the model's own default effort in chat's first option", () => {
    expect(effortOptions("chat", FLASH)[0]).toEqual({ value: "", label: "Model default (Medium)" });
    // 3.8 Flash has no Minimal.
    expect(effortOptions("chat", FLASH).map((o) => o.label)).not.toContain("Minimal");
    expect(effortOptions("background", FLASH_LITE).map((o) => o.label)).toEqual([
      "Minimal",
      "Low (PM's default)",
      "Medium",
      "High",
    ]);
  });
});

describe("the route labels", () => {
  it("says the terms for Gemini and the one label for OpenAI", () => {
    expect(routeLabel(gemini(), "paid")).toBe("Gemini direct, paid");
    expect(routeLabel(gemini(), "free")).toBe("Gemini direct, free");
    expect(routeLabel(gemini(), "blocked")).toBe("Gemini paused");
    expect(routeLabel(directInfo("openai")!, null)).toBe("OpenAI direct");
    expect(routeLabel(directInfo("openai")!, null, true)).toBe("OpenAI direct, shared");
  });

  it("titles a paused route with where PM thinks you are, when it knows", () => {
    expect(routeTitle(gemini(), "chat", "blocked", UK)).toBe(
      "Chat is set to Google Gemini, but your key reads as free and PM thinks you're in the United Kingdom. Chat can't answer until you fix this. Open Settings > AI & Models.",
    );
  });
});

// ---- Anthropic (PR 3) ---------------------------------------------------------------------------

/** Every string a descriptor says, including the one its function builds. */
function wordsOf(id: "openai" | "anthropic"): string {
  const info = DIRECT_PROVIDERS[id];
  return `${JSON.stringify(info)} ${info.noCredit.role("Chat")}`;
}

describe("the Anthropic descriptor", () => {
  const a = DIRECT_PROVIDERS.anthropic;

  it("has the card words, the help id and no data-sharing tick-box or tiers", () => {
    expect(a.name).toBe("Anthropic");
    expect(a.toggleLabel).toBe("Use my own Anthropic key");
    expect(a.keyHint).toBe("sk-ant-...");
    expect(a.keyUrl).toBe("https://platform.claude.com/settings/keys");
    expect(a.helpId).toBe("settings-anthropic-key");
    expect(a.chipLabel).toBe("Anthropic direct");
    expect(a.sharesDataOption).toBeUndefined();
    expect(a.sharedHeadline).toBeUndefined();
    expect(a.chipSharedLabel).toBeUndefined();
    expect(a.tiers).toBeUndefined();
    expect(a.workspaceWord).toBe("workspace");
    expect(a.billingPlace).toBe("platform.claude.com");
    expect(a.headline).toBe("This isn't zero data retention.");
    expect(a.points).toHaveLength(3);
  });

  it("names Fable in the unfolded points and the folded details, and never Mythos", () => {
    expect(a.points.join(" ")).toMatch(/Claude Fable always needs 30-day retention/);
    expect(a.details.join(" ")).toMatch(/Claude Fable 5\.2/);
    expect(wordsOf("anthropic")).not.toMatch(/mythos/i);
  });

  it("keeps each provider's words out of the other's copy", () => {
    expect(wordsOf("anthropic")).not.toMatch(/OpenAI|GPT|platform\.openai/i);
    expect(wordsOf("openai")).not.toMatch(/Anthropic|Claude|Fable|sk-ant/i);
  });

  it("lists the cards in the order Rust does, and joins their names", () => {
    expect(directNames()).toEqual(["OpenAI", "Google Gemini", "Anthropic"]);
    expect(orList(["OpenAI", "Anthropic"])).toBe("OpenAI or Anthropic");
    expect(orList(["OpenAI"])).toBe("OpenAI");
    expect(orList(["OpenAI", "Google Gemini", "Anthropic"])).toBe(
      "OpenAI, Google Gemini or Anthropic",
    );
    expect(orList([])).toBe("");
  });

  it("says the retention and the route in one plain label", () => {
    // 30 days is the usual; the flagged-request case is the longer one, so the figure is no hard cap.
    expect(a.retention.paid).toBe(
      "Anthropic keeps requests for up to 30 days, or up to 2 years if it flags one for breaking its usage policy.",
    );
    expect(routeLabel(a, null)).toBe("Anthropic direct");
    expect(routeLabel(a, "paid", true)).toBe("Anthropic direct");
    expect(
      footerRow(settingsFor({ chat_provider: "anthropic", chat_cloud_model: SONNET.id }), "chat"),
    ).toEqual({
      id: SONNET.id,
      fallbacks: 0,
      via: "Anthropic direct",
      viaTitle: null,
      viaDue: false,
    });
  });
});

describe("what a key check says, for each provider's own words", () => {
  it("words the shared no-credit sentence with the provider's name and billing place", () => {
    expect(keyVerdict("no_credit", 4, "Anthropic").text).toBe(
      "Saved. Your Anthropic account is out of credit or at a spend limit, so chats won't work until you add credit or raise the limit at platform.claude.com. Then press Check again.",
    );
    expect(keyVerdict("no_credit", 4, "OpenAI").text).toContain("at platform.openai.com.");
    expect(DIRECT_PROVIDERS.anthropic.noCredit.role("Chat")).toBe(
      "Your Anthropic account is out of credit or at a spend limit, so this won't answer until you add credit or raise the limit.",
    );
  });

  it("says workspace for Anthropic and project for OpenAI in the restricted sentences", () => {
    expect(keyVerdict("restricted", 4, "Anthropic", "read_only").text).toBe(
      "Saved. This key can list models but can't chat. Give it access to chat in your Anthropic workspace, then press Check again.",
    );
    expect(keyVerdict("restricted", 0, "Anthropic", "no_access").text).toBe(
      "Saved. This key can't list models or chat. Give it access to the models and chat in your Anthropic workspace, then press Check again.",
    );
    expect(keyVerdict("restricted", 0, "Anthropic").text).toBe(
      "Saved. This key is restricted, so PM can't see which models it can use. If a chat fails, give the key access to the models in your Anthropic workspace.",
    );
    expect(keyVerdict("restricted", 0, "OpenAI").text).toContain("in your OpenAI project.");
    expect(keyVerdict("restricted", 0, "OpenAI", "read_only").text).toContain(
      "your OpenAI project,",
    );
  });

  it("counts Anthropic's models, and adds the chat-not-tried note", () => {
    expect(keyVerdict("ok", 4, "Anthropic")).toEqual({
      tone: "ok",
      text: "Key works. 4 Anthropic models are ready to use.",
    });
    expect(keyVerdict("ok", 1, "Anthropic").text).toBe(
      "Key works. 1 Anthropic model is ready to use.",
    );
    const v = keyVerdict("ok", 4, "Anthropic", "chat_untried");
    expect(v.tone).toBe("warn");
    expect(v.text).toBe(
      "Key works. 4 Anthropic models are ready to use. PM couldn't try a chat just now.",
    );
  });

  it("refuses with Anthropic's own hint, and says a key from another provider isn't a key", () => {
    expect(keyVerdict("rejected", 0, "Anthropic").text).toBe(
      "Not saved. Anthropic says this key isn't right. Check you copied the whole key from your Anthropic Console workspace (Anthropic keys start with sk-ant-). If it's an Admin key, make a normal API key instead.",
    );
    expect(keyVerdict("malformed", 0, "Anthropic").text).toBe(
      "Not saved. That doesn't look like a key. Paste the whole key, with no spaces.",
    );
    expect(keyVerdict("unreachable", 0, "Anthropic").text).toBe(
      "Not saved. PM couldn't reach Anthropic to check it. Check your connection and try again.",
    );
    expect(keyVerdict({ unexpected: 500 }, 0, "Anthropic").text).toBe(
      "Not saved. Anthropic answered with an error (500). Try again shortly.",
    );
  });

  it("shows an outcome it has no sentence for as itself", () => {
    expect(keyVerdict("brand_new" as never, 0, "Anthropic").text).toContain("brand_new");
    expect(recheckVerdict("brand_new" as never, 0, "Anthropic").text).toContain("brand_new");
  });

  it("drops 'Saved.' on a re-check and offers Check again for no credit, restricted and untried", () => {
    expect(recheckVerdict("no_credit", 4, "Anthropic").text).toMatch(/^Your Anthropic account/);
    expect(offersRecheck("no_credit")).toBe(true);
    expect(offersRecheck("restricted")).toBe(true);
    expect(offersRecheck("ok", "chat_untried")).toBe(true);
    expect(offersRecheck("ok")).toBe(false);
    expect(offersRecheckFor(DIRECT_PROVIDERS.anthropic, { outcome: "ok" }, null, null)).toBe(false);
    expect(offersRecheckFor(DIRECT_PROVIDERS.anthropic, { outcome: "no_credit" }, null, null)).toBe(
      true,
    );
  });

  it("words a role on an Anthropic key with no credit as its own issue, and still offers it", () => {
    const v = anthropicView({
      key_check: { at: "2026-11-26T10:00:00Z", outcome: "no_credit", listed: [], listed_total: 0 },
    });
    expect(isEligible(v)).toBe(true);
    const s = stateWith([v], { chat: "anthropic" });
    expect(roleIssue(s, "chat")).toBe("no_credit");
    expect(roleIssueLine("no_credit", "chat", "Anthropic", { id: "anthropic" })).toBe(
      "Your Anthropic account is out of credit or at a spend limit, so this won't answer until you add credit or raise the limit.",
    );
    expect(unavailableLabel("anthropic", s, "chat")).toBe("Anthropic");
  });
});

describe("Anthropic's models in the pickers and the wizard", () => {
  it("draws Fable's note on its row and no other row's, and never a Mythos row", () => {
    const rows = directPickerRows(anthropicView());
    expect(rows.map((r) => r.id)).toEqual([FABLE.id, OPUS.id, SONNET.id, HAIKU.id]);
    expect(rows.find((r) => r.id === FABLE.id)?.note).toBe(
      "Anthropic keeps what you send to Fable for 30 days.",
    );
    expect(rows.filter((r) => r.note).length).toBe(1);
    expect(JSON.stringify(rows)).not.toMatch(/mythos/i);
  });

  it("converts per-million prices to per-token and never flags a listed model", () => {
    const rows = directPickerRows(anthropicView());
    expect(rows.find((r) => r.id === HAIKU.id)?.prompt_price).toBeCloseTo(0.0000001, 12);
    expect(rows.every((r) => !r.unlisted)).toBe(true);
    expect(pickerCaption(anthropicView())).toBe("Models your Anthropic key can use.");
  });

  it("names Model default with the model's own level in chat's first option", () => {
    expect(effortOptions("chat", SONNET)[0]).toEqual({ value: "", label: "Model default (High)" });
    expect(effortOptions("chat", FABLE)[0].label).toBe("Model default (High)");
    expect(effortOptions("chat", OPUS)[0].label).toBe("Model default (Medium)");
    expect(effortOptions("chat", HAIKU)[0].label).toBe("Model default (Medium)");
    // OpenAI's keeps the wording it always had, even for a row with its own default.
    expect(effortOptions("chat", LUNA)[0].label).toBe("Model default");
  });

  it("offers Low to Max for Opus, with the labels people read, and Low as background's default", () => {
    expect(effortOptions("chat", OPUS).map((o) => o.label)).toEqual([
      "Model default (Medium)",
      "Low",
      "Medium",
      "High",
      "Extra high",
      "Max",
    ]);
    expect(effortOptions("background", HAIKU).map((o) => o.label)).toEqual([
      "Low (PM's default)",
      "Medium",
      "High",
      "Extra high",
      "Max",
    ]);
  });

  it("takes both roles for a good Anthropic key, and words the Sonnet and Haiku models line", () => {
    const v = anthropicView();
    expect(adoptRoles(v)).toEqual(["chat", "background"]);
    expect(wizardModelsLine(v, true, true)).toBe(
      "PM will use Claude Sonnet 5.5 for chat and Claude Haiku 5.5 for background work. You can change that later in Settings > AI & Models.",
    );
    expect(wizardModelsLine(v, true, true)).not.toMatch(/Fable/);
  });

  it("drops a Mythos row from the picker even if one got into the list (Bobby, 2026-11-26: never offered)", () => {
    const base = anthropicView();
    const injected = {
      ...SONNET,
      id: "anthropic/claude-mythos-5-2",
      name: "Claude Mythos 5.2",
    };
    const byName = { ...SONNET, id: "anthropic/something-else", name: "Mythos Preview" };
    const rows = directPickerRows({ ...base, models: [...base.models, injected, byName] });
    expect(rows.map((r) => r.id)).toEqual([FABLE.id, OPUS.id, SONNET.id, HAIKU.id]);
    expect(JSON.stringify(rows)).not.toMatch(/mythos/i);
  });

  it("warns about a model only for a provider whose notes are warnings", () => {
    // Anthropic's note on Fable is a retention warning: a standing line, a link, an announcement.
    expect(modelWarning("anthropic", FABLE)).toBe(
      "Anthropic keeps what you send to Fable for 30 days.",
    );
    expect(modelWarning("anthropic", SONNET)).toBeNull();
    expect(modelWarning("anthropic", undefined)).toBeNull();
    // A Gemini note is a catalogue fact (price tier, preview), shown in the open picker only.
    const note = "Gemini 4. Paid keys only. Thinks at medium by default.";
    expect(modelWarning("gemini", { note })).toBeNull();
    expect(modelWarning("openai", { note })).toBeNull();
    expect(modelWarning("openrouter", { note })).toBeNull();
  });

  it("leaves the first provider's roles alone when a second one is saved afterwards", () => {
    // Only the fixture's facts: OpenAI first, Anthropic eligible after it. That the wizard then
    // adopts no role already on OpenAI is proved by OnboardingDirectKey.anthropic.test.tsx.
    const s = stateWith([openaiView(), anthropicView()], { chat: "openai", background: "openai" });
    expect(eligibleProviders(s).map((p) => p.provider)).toEqual(["openai", "anthropic"]);
    expect(s.roles.chat.effective).toBe("openai");
    expect(roleModel2(s)).toBe(SONNET.id);
  });

  it("says the role's route by Anthropic's name", () => {
    expect(routeNote("chat", "Anthropic", "cloud")).toBe(
      "Chat goes straight to Anthropic with your key. It isn't zero data retention.",
    );
    expect(routeNote("background", "Anthropic", "cloud")).toBe(
      "Background work goes straight to Anthropic with your key and sends parts of your documents. It isn't zero data retention.",
    );
  });
});

function roleModel2(s: ReturnType<typeof stateWith>): string | undefined {
  return s.providers.find((p) => p.provider === "anthropic")?.roles.chat.model;
}
