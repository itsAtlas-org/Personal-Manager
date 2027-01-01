// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the first-run setup and the Local AI cards do to a role's list. They are list edits, so each
// test runs them against a small fake of the list commands that keeps the lists the way Rust does
// (an add goes where it is told, a remove takes a row out, a promote puts a row first, the last row
// never goes) and reads what the lists look like after.

import { beforeEach, describe, expect, it, vi } from "vitest";

import { anthropicView, directState, geminiView, stateWith } from "./directProvidersFixture";
import { claudeRow, geminiRow, localRow, orRow } from "./routeFixture";
import type { DirectProvidersState, RoleName, RouteRow } from "./types";

const lists = vi.hoisted(() => ({ chat: [] as unknown[], background: [] as unknown[] }));
const calls = vi.hoisted(() => [] as string[]);
/** What `get_settings` says about each role's cloud answer (the role's older provider setting
 *  shows through for a list nobody edited; a stored list with no cloud row says OpenRouter, no
 *  model, and no saved OpenRouter models). */
const settings = vi.hoisted(() => ({
  chat_provider: "openrouter",
  chat_cloud_model: null as string | null,
  chat_models: [] as string[],
  background_provider: "openrouter",
  background_cloud_model: null as string | null,
  background_models: [] as string[],
}));
/** A fake add that writes nothing, to show the last-row guard decides by itself. */
const swallowAdd = vi.hoisted(() => ({ on: false }));
/** The person's own-provider side: whether an OpenRouter key is saved, and what the providers say. */
const own = vi.hoisted(() => ({ orKey: false, state: null as unknown }));

vi.mock("./ipc", () => ({
  hasOpenRouterKey: () => Promise.resolve(own.orKey),
  directProvidersState: () => Promise.resolve(own.state as DirectProvidersState),
  routeStatus: () =>
    Promise.resolve({
      chat: { entries: [...lists.chat], derived: false },
      background: { entries: [...lists.background], derived: false },
    }),
  getSettings: () => Promise.resolve({ ...settings }),
  routeAdd: (role: RoleName, provider: string, model: string, _e: unknown, at: number | null) => {
    calls.push(`add ${role} ${provider}:${model} at ${at}`);
    if (swallowAdd.on) return Promise.resolve();
    const list = lists[role];
    list.splice(at ?? list.length, 0, {
      kind: provider === "local" ? "local" : "cloud",
      provider,
      model,
      key: provider === "local" ? "local" : `${provider}:${model}`,
    });
    return Promise.resolve();
  },
  routeMove: (role: RoleName, from: number, to: number, key: string) => {
    calls.push(`move ${role} ${key} to ${to}`);
    const list = lists[role] as RouteRow[];
    if (list[from]?.key !== key) return Promise.reject(new Error("refused"));
    list.splice(to, 0, ...list.splice(from, 1));
    return Promise.resolve();
  },
  routeRemove: (role: RoleName, index: number, key: string) => {
    calls.push(`remove ${role} ${key}`);
    const list = lists[role] as RouteRow[];
    if (list.length <= 1 || list[index]?.key !== key) return Promise.reject(new Error("refused"));
    list.splice(index, 1);
    return Promise.resolve();
  },
  promoteEntry: (role: RoleName, provider: string, model: string) => {
    calls.push(`promote ${role} ${provider}`);
    const list = lists[role] as RouteRow[];
    const at = list.findIndex(
      (r) => r.provider === provider && (provider === "local" || r.model === model),
    );
    const row =
      at >= 0
        ? list.splice(at, 1)[0]
        : {
            kind: provider === "local" ? "local" : "cloud",
            provider,
            model,
            key: provider === "local" ? "local" : `${provider}:${model}`,
          };
    list.unshift(row as RouteRow);
    return Promise.resolve();
  },
}));

import { adoptProvider, placeThisComputer } from "./routeSteps";

const keys = (role: RoleName) => (lists[role] as RouteRow[]).map((r) => r.key);

beforeEach(() => {
  calls.length = 0;
  swallowAdd.on = false;
  own.orKey = true;
  own.state = directState({
    view: geminiView({ opted_in: false, key: "absent", key_check: null }),
  });
  Object.assign(settings, {
    chat_provider: "openrouter",
    chat_cloud_model: null,
    chat_models: [],
    background_provider: "openrouter",
    background_cloud_model: null,
    background_models: [],
  });
  lists.chat = [];
  lists.background = [];
});

describe("adoptProvider", () => {
  it("puts the provider's row where the first cloud row stood and takes the other cloud rows out", async () => {
    lists.chat = [localRow(), orRow("a/one"), orRow("a/two")];
    await adoptProvider("chat", "anthropic", "anthropic/claude-sonnet-5-5");
    // This computer keeps its place, ahead of the provider.
    expect(keys("chat")).toEqual(["local", "anthropic:anthropic/claude-sonnet-5-5"]);
  });

  it("keeps the place of a cloud row ahead of this computer: the provider stands where it stood", async () => {
    lists.chat = [orRow("a/one"), localRow()];
    await adoptProvider("chat", "anthropic", "anthropic/claude-sonnet-5-5");
    expect(keys("chat")).toEqual(["anthropic:anthropic/claude-sonnet-5-5", "local"]);
  });

  it("leaves the other role alone", async () => {
    lists.chat = [orRow("a/one")];
    lists.background = [orRow("a/bg")];
    await adoptProvider("chat", "gemini", "gemini/gemini-3.8-flash");
    expect(keys("background")).toEqual(["openrouter:a/bg"]);
  });

  it("takes another model of the same provider out and keeps the one asked for", async () => {
    lists.chat = [claudeRow({ model: "anthropic/old" }), claudeRow()];
    await adoptProvider("chat", "anthropic", "anthropic/claude-sonnet-5-5");
    expect(keys("chat")).toEqual(["anthropic:anthropic/claude-sonnet-5-5"]);
    // The row already there is not added again.
    expect(calls.filter((c) => c.startsWith("add"))).toEqual([]);
  });

  it("OpenRouter keeps every OpenRouter row the list holds and drops the direct rows", async () => {
    lists.chat = [geminiRow(), orRow("a/one"), orRow("a/two")];
    await adoptProvider("chat", "openrouter", "a/start");
    expect(keys("chat")).toEqual(["openrouter:a/one", "openrouter:a/two"]);
    expect(calls.filter((c) => c.startsWith("add"))).toEqual([]);
  });

  it("OpenRouter with none of its rows yet starts with the model it is given", async () => {
    lists.chat = [localRow(), claudeRow()];
    await adoptProvider("chat", "openrouter", "a/start");
    expect(keys("chat")).toEqual(["local", "openrouter:a/start"]);
  });

  it("never takes the last row out, whatever the add did: the guard decides by itself", async () => {
    // The add writes nothing here, so every row on the list is one to drop: only the guard keeps
    // the list from ending empty.
    swallowAdd.on = true;
    lists.chat = [claudeRow({ model: "anthropic/old-a" }), claudeRow({ model: "anthropic/old-b" })];
    await adoptProvider("chat", "gemini", "gemini/gemini-3.8-flash");
    expect(keys("chat")).toEqual(["anthropic:anthropic/old-a"]);
    expect(calls.filter((c) => c.startsWith("remove"))).toEqual([
      "remove chat anthropic:anthropic/old-b",
    ]);
  });
});

describe("placeThisComputer", () => {
  it("cloud: this computer's row goes, and the cloud rows stay", async () => {
    lists.chat = [localRow(), orRow("a/one")];
    await placeThisComputer("chat", "cloud");
    expect(keys("chat")).toEqual(["openrouter:a/one"]);
  });

  it("cloud: a list that is only this computer gets OpenRouter's default added, then this computer goes", async () => {
    lists.chat = [localRow()];
    await placeThisComputer("chat", "cloud");
    // The real route_reset writes nothing on this list, so the code must never lean on it: it adds
    // the row itself, ahead of taking the other out, so the list is never empty between the steps.
    expect(calls).toEqual([
      "add chat openrouter:inclusionai/ling-2.6-flash at null",
      "remove chat local",
    ]);
    expect(keys("chat")).toEqual(["openrouter:inclusionai/ling-2.6-flash"]);
  });

  it("cloud: the cloud row put back is the one the role reads as its cloud answer", async () => {
    lists.chat = [localRow()];
    Object.assign(settings, {
      chat_provider: "gemini",
      chat_cloud_model: "gemini/gemini-3.8-flash",
    });
    await placeThisComputer("chat", "cloud");
    expect(keys("chat")).toEqual(["gemini:gemini/gemini-3.8-flash"]);
    // OpenRouter's first saved model when that is what the role has.
    lists.background = [localRow()];
    Object.assign(settings, { background_models: ["a/saved", "a/other"] });
    await placeThisComputer("background", "cloud");
    expect(keys("background")).toEqual(["openrouter:a/saved"]);
  });

  it("cloud: a person with only a Gemini key gets Gemini back, not an OpenRouter row that cannot answer", async () => {
    // The setup gave both roles to Gemini; going to this computer alone took the row out.
    own.orKey = false;
    own.state = directState({ view: geminiView() });
    lists.chat = [localRow()];
    lists.background = [localRow()];
    await placeThisComputer("chat", "cloud");
    await placeThisComputer("background", "cloud");
    expect(keys("chat")).toEqual(["gemini:gemini/gemini-3.8-flash"]);
    expect(keys("background")).toEqual(["gemini:gemini/gemini-3.5-flash-lite"]);
  });

  it("cloud: a free Gemini key gets Chat back and never Background (documents are not sent to be trained on)", async () => {
    own.orKey = false;
    own.state = directState({ view: geminiView({ tier: "free" }) });
    lists.chat = [localRow()];
    lists.background = [localRow()];
    await placeThisComputer("chat", "cloud");
    await placeThisComputer("background", "cloud");
    expect(keys("chat")).toEqual(["gemini:gemini/gemini-3.8-flash"]);
    expect(keys("background")).toEqual(["openrouter:inclusionai/ling-2.6-flash"]);
  });

  it("cloud: with a free Gemini key and a paid Anthropic key, the paid one comes back, though Gemini sorts first", async () => {
    // Anthropic took both roles in the setup; a free Gemini key came later (it was not adopted).
    // Going to this computer and back must not hand Chat to the free key, whose content Google
    // may train on, and Background must not go there either.
    own.orKey = false;
    own.state = stateWith([geminiView({ tier: "free" }), anthropicView()]);
    lists.chat = [localRow()];
    lists.background = [localRow()];
    await placeThisComputer("chat", "cloud");
    await placeThisComputer("background", "cloud");
    expect(keys("chat")).toEqual(["anthropic:anthropic/claude-sonnet-5-5"]);
    expect(keys("background")).toEqual(["anthropic:anthropic/claude-haiku-5-5"]);
    // A free key alone still takes Chat, as before.
    own.state = stateWith([geminiView({ tier: "free" })]);
    lists.chat = [localRow()];
    await placeThisComputer("chat", "cloud");
    expect(keys("chat")).toEqual(["gemini:gemini/gemini-3.8-flash"]);
  });

  it("cloud: a person with an OpenRouter key gets OpenRouter back, whatever own keys they also have", async () => {
    own.orKey = true;
    own.state = directState({ view: geminiView() });
    lists.chat = [localRow()];
    await placeThisComputer("chat", "cloud");
    expect(keys("chat")).toEqual(["openrouter:inclusionai/ling-2.6-flash"]);
  });

  it("local-then-cloud: a list that is only this computer gets a cloud row behind it", async () => {
    lists.chat = [localRow()];
    await placeThisComputer("chat", "local-then-cloud");
    expect(keys("chat")).toEqual(["local", "openrouter:inclusionai/ling-2.6-flash"]);
    expect(calls.some((c) => c.startsWith("promote"))).toBe(false);
  });

  it("cloud-then-local: this computer goes last, added, moved or given a cloud row to follow", async () => {
    lists.chat = [orRow("a/one"), orRow("a/two")];
    lists.background = [localRow(), orRow("a/one"), orRow("a/two")];
    await placeThisComputer("chat", "cloud-then-local");
    await placeThisComputer("background", "cloud-then-local");
    expect(keys("chat")).toEqual(["openrouter:a/one", "openrouter:a/two", "local"]);
    expect(keys("background")).toEqual(keys("chat"));
    lists.chat = [localRow()];
    await placeThisComputer("chat", "cloud-then-local");
    expect(keys("chat")).toEqual(["openrouter:inclusionai/ling-2.6-flash", "local"]);
    calls.length = 0;
    await placeThisComputer("chat", "cloud-then-local");
    expect(calls).toEqual([]);
  });

  it("cloud: a role this computer is not in is left exactly as it is", async () => {
    lists.chat = [orRow("a/one")];
    await placeThisComputer("chat", "cloud");
    expect(calls).toEqual([]);
  });

  it("local: this computer answers alone", async () => {
    lists.chat = [orRow("a/one"), geminiRow()];
    await placeThisComputer("chat", "local");
    expect(keys("chat")).toEqual(["local"]);
  });

  it("local-then-cloud: this computer first, the cloud rows behind it", async () => {
    lists.chat = [orRow("a/one"), localRow()];
    await placeThisComputer("chat", "local-then-cloud");
    expect(keys("chat")).toEqual(["local", "openrouter:a/one"]);
  });

  it("local-then-cloud: a role that already reads that way is not touched", async () => {
    lists.chat = [localRow(), orRow("a/one")];
    await placeThisComputer("chat", "local-then-cloud");
    expect(calls).toEqual([]);
  });
});
