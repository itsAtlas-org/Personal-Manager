// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// "Which model does what?": each choice is an edit of the job's list, run here against lists that behave
// like Rust's, and only what the keys and this computer can run is offered.

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { anthropicView, openaiView, stateWith } from "../../lib/directProvidersFixture";
import { localRow, orRow, routeView } from "../../lib/routeFixture";
import type { ListRole, RouteRow } from "../../lib/types";

const w = vi.hoisted(() => ({
  lists: {} as Record<string, unknown[]>,
  own: false,
  localOn: true,
  model: "own:7b",
  refuse: false,
}));
const list = (role: ListRole) =>
  w.lists[role === "assistant" && !w.own ? "background" : role] as RouteRow[];
const all = () => ({
  chat: routeView([...list("chat")]),
  background: routeView([...list("background")]),
  assistant: routeView([...list("assistant")]),
  assistant_own: w.own,
});
const edited = { route: routeView([]), materialised: false, unused_saved: 0 };

vi.mock("../../lib/ipc", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  routeStatus: async () => all(),
  onRouteChanged: () => Promise.resolve(() => {}),
  routeAdd: async (role: ListRole, provider: string, model: string, _e: null, at: number) => {
    if (w.refuse) throw new Error("PM can't use that one.");
    list(role).splice(
      at,
      0,
      provider === "local"
        ? localRow({ model: w.model, name: w.model })
        : orRow(model, {
            provider: provider as RouteRow["provider"],
            key: `${provider}:${model}`,
            name: model,
          }),
    );
    return edited;
  },
  routeMove: async (role: ListRole, from: number, to: number) => {
    list(role).splice(to, 0, ...list(role).splice(from, 1));
    return edited;
  },
  routeRemove: async (role: ListRole, at: number) => {
    list(role).splice(at, 1);
    return edited;
  },
  routeAssistantOwn: async (own: boolean) => {
    if (own) w.lists.assistant = [...w.lists.background];
    w.own = own;
    return all();
  },
  getLocalAiSwitch: async () => ({ on: w.localOn }),
  getLocalLlmConfig: async () => ({
    chat_model: w.model,
    background_model: w.model,
    assistant_model: w.model,
  }),
}));
vi.mock("../settings/AddModelPicker", () => ({
  AddModelPicker: ({
    onAdd,
    subtitle,
    local,
  }: {
    onAdd: (p: string, m: string) => Promise<void>;
    subtitle: string;
    local: LocalFacts;
  }) => (
    <>
      <button onClick={() => void onAdd("openrouter", "z/new").catch(() => {})}>{subtitle}</button>
      <p>{sectionFor("local", null, true, local).line}</p>
    </>
  ),
}));

import { sectionFor, type LocalFacts } from "../../lib/roleRoute";
import { ModelsStep } from "./ModelsStep";

const onError = vi.fn();
const onKeys = vi.fn();
const settle = () => act(async () => {});
async function open(openRouterKey = true, providers = [anthropicView()]) {
  const dp = { state: stateWith(providers), error: null, reload: async () => null };
  render(<ModelsStep dp={dp} openRouterKey={openRouterKey} onKeys={onKeys} onError={onError} />);
  await settle();
}
const select = (name: string) => screen.getByRole("combobox", { name }) as HTMLSelectElement;
const options = (name: string) => [...select(name).options].map((o) => o.textContent);
const choose = async (name: string, value: string) => {
  fireEvent.change(select(name), { target: { value } });
  await settle();
};
const keys = (role: ListRole) => list(role).map((r) => r.key);

beforeEach(() => {
  Object.assign(w, { own: false, localOn: true, model: "own:7b", refuse: false });
  w.lists = {
    chat: [orRow("a/chat"), localRow({ model: "own:7b", name: "own:7b" })],
    background: [localRow({ model: "own:7b", name: "own:7b" }), orRow("a/bg")],
  };
  onError.mockClear();
});
afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe("which model does what", () => {
  it("shows what each job asks first and next, the assistant on Background's", async () => {
    await open();
    expect(select("Chat, first").value).toBe("openrouter:a/chat");
    expect(select("Chat, if it can’t").value).toBe("local");
    expect(select("Background, first").value).toBe("local");
    expect(select("Assistant, first").value).toBe("local");
    expect(screen.getByText(/What the assistant reads stays on this computer/)).toBeTruthy();
  });

  it("offers the models of each key and this computer, and none without a key", async () => {
    await open(true, [anthropicView(), openaiView({ opted_in: false, key: "absent" })]);
    const names = options("Chat, first").join(" | ");
    expect(names).toMatch(/Anthropic/);
    expect(names).toMatch(/own:7b on this computer/);
    expect(names).not.toMatch(/OpenAI|Mythos/);
    expect(names).toMatch(/More models…/);
  });

  it("puts another model in the place of the one there, and keeps the rest", async () => {
    await open();
    const sonnet = [...select("Chat, first").options].find((o) => /Sonnet/.test(o.text))!.value;
    await choose("Chat, first", sonnet);
    expect(keys("chat")).toEqual([sonnet, "local"]);
    expect(keys("background")).toEqual(["local", "openrouter:a/bg"]);
  });

  it("swaps the two when the second is chosen first, and can leave nothing behind it", async () => {
    await open();
    await choose("Chat, first", "local");
    expect(keys("chat")).toEqual(["local", "openrouter:a/chat"]);
    await choose("Chat, if it can’t", "none");
    expect(keys("chat")).toEqual(["local"]);
    expect(options("Chat, first")).not.toContain("Nothing else");
  });

  it("gives the assistant a list of its own with its first change", async () => {
    await open();
    await choose("Assistant, first", "openrouter:a/chat");
    expect(w.own).toBe(true);
    expect(keys("assistant")).toEqual(["openrouter:a/chat", "openrouter:a/bg"]);
    expect(keys("background")).toEqual(["local", "openrouter:a/bg"]);
    expect(screen.getByText(/What the assistant reads goes to OpenRouter/)).toBeTruthy();
  });

  it("opens every OpenRouter model, and says a refusal", async () => {
    await open();
    fireEvent.change(select("Chat, if it can’t"), { target: { value: "more" } });
    fireEvent.click(
      screen.getByRole("button", { name: "PM asks it when the first can’t answer." }),
    );
    await settle();
    expect(keys("chat")).toEqual(["openrouter:a/chat", "openrouter:z/new"]);
    w.refuse = true;
    await choose("Background, first", "openrouter:z/new");
    expect(onError).toHaveBeenLastCalledWith("Error: PM can't use that one.");
    expect(keys("background")).toEqual(["local", "openrouter:a/bg"]);
  });

  it("says in the window of all models where a model on this computer comes from", async () => {
    w.model = "";
    await open();
    const all = select("Chat, first").options;
    await choose("Chat, first", all[all.length - 1].value);
    expect(screen.getByText("No model on this computer yet. Go back to set one up.")).toBeTruthy();
  });

  it("leads back to the keys", async () => {
    await open(false);
    expect(options("Chat, first")).not.toContain("More models…");
    fireEvent.click(screen.getByRole("button", { name: "Missing a model? Add a key" }));
    expect(onKeys).toHaveBeenCalled();
  });
});
