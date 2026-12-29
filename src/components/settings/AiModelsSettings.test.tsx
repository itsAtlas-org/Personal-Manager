// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// @vitest-environment jsdom
//
// The cost summary on AI & Models. Its first read is what refreshes OpenRouter's prices, which the
// backend does only once an OpenRouter key is stored (`ensure_pricing_fresh`). So a key saved here
// for the first time must read the summary again, or the person who just set OpenRouter up sees no
// prices until they next open the tab.

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const {
  costSummary,
  setOpenRouterKey,
  setOpenRouterBackgroundKey,
  getLocalAiSwitch,
  getLocalLlmConfig,
  routeStatus,
  getSettings,
  setBackgroundCloud,
  importAiMemory,
} = vi.hoisted(() => ({
  importAiMemory: vi.fn(),
  getSettings: vi.fn(),
  setBackgroundCloud: vi.fn(),
  costSummary: vi.fn(),
  setOpenRouterKey: vi.fn(),
  setOpenRouterBackgroundKey: vi.fn(),
  getLocalAiSwitch: vi.fn(),
  getLocalLlmConfig: vi.fn(),
  routeStatus: vi.fn(),
}));

const SETTINGS = {
  chat_models: [],
  background_models: [],
  chat_auto_switch: false,
  background_auto_switch: false,
  // Both roles on OpenRouter, as every install starts.
  chat_provider: "openrouter",
  background_provider: "openrouter",
  chat_cloud_model: null,
  background_cloud_model: null,
  chat_route_terms: null,
  background_route_terms: null,
};

// Spread over the real module, so a wrapper this tab doesn't call here stays as it is.
vi.mock("../../lib/ipc", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  costSummary: () => costSummary(),
  importAiMemory: (text: string) => importAiMemory(text),
  hasOpenRouterKey: () => Promise.resolve(false),
  hasOpenRouterBackgroundKey: () => Promise.resolve(false),
  getSettings: () => getSettings(),
  setBackgroundCloudWhenPushedAside: (on: boolean) => setBackgroundCloud(on),
  settingsDefaults: () => Promise.resolve(SETTINGS),
  getLocalAiSwitch: () => getLocalAiSwitch(),
  getLocalLlmConfig: () => getLocalLlmConfig(),
  setOpenRouterKey: (key: string) => setOpenRouterKey(key),
  setOpenRouterBackgroundKey: (key: string) => setOpenRouterBackgroundKey(key),
  routeStatus: () => routeStatus(),
  onRouteChanged: () => Promise.resolve(() => {}),
}));
// The primitives read the theme; the ThemeProvider itself pulls in IPC.
vi.mock("../../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({ system: "daybook", mode: "dark", accent: "ink", depth: "standard" }),
}));

import { localRow, orRow, routeView } from "../../lib/routeFixture";
import { AiModelsSettings } from "./AiModelsSettings";

/** An empty Usage payload in the shape the backend sends (types.ts `CostSummary`). */
const EMPTY_SUMMARY = {
  last_30d: [],
  all_time: [],
  by_mod: [],
  total_30d_usd: 0,
  total_all_time_usd: 0,
  total_30d_partial: false,
  total_all_time_partial: false,
  unpriced_30d: 0,
  partial_reasons: [],
  pricing_updated_at: null,
};

beforeEach(() => {
  costSummary.mockReturnValue(new Promise(() => {}));
  getLocalAiSwitch.mockRejectedValue(new Error("not in this test"));
  getLocalLlmConfig.mockRejectedValue(new Error("not in this test"));
  setOpenRouterKey.mockResolvedValue(undefined);
  setOpenRouterBackgroundKey.mockResolvedValue(undefined);
  routeStatus.mockRejectedValue(new Error("not in this test"));
  getSettings.mockResolvedValue(SETTINGS);
  setBackgroundCloud.mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

/** Type `value` into the main key field (`which` 0) or the background one (1), then click away. */
async function saveIn(which: 0 | 1, value: string) {
  const field = (await screen.findAllByPlaceholderText("sk-or-..."))[which];
  fireEvent.change(field, { target: { value } });
  fireEvent.blur(field);
}

describe("the cost summary on AI & Models", () => {
  it("reads it once on opening", async () => {
    render(<AiModelsSettings />);
    await waitFor(() => expect(costSummary).toHaveBeenCalledTimes(1));
  });

  it("reads it again once a first OpenRouter key is saved", async () => {
    render(<AiModelsSettings />);
    await waitFor(() => expect(costSummary).toHaveBeenCalledTimes(1));
    await saveIn(0, "sk-or-v1-first");
    await waitFor(() => expect(setOpenRouterKey).toHaveBeenCalledWith("sk-or-v1-first"));
    await waitFor(() => expect(costSummary).toHaveBeenCalledTimes(2));
  });

  it("reads it again once a background-only key is saved", async () => {
    render(<AiModelsSettings />);
    await waitFor(() => expect(costSummary).toHaveBeenCalledTimes(1));
    await saveIn(1, "sk-or-v1-background");
    await waitFor(() =>
      expect(setOpenRouterBackgroundKey).toHaveBeenCalledWith("sk-or-v1-background"),
    );
    await waitFor(() => expect(costSummary).toHaveBeenCalledTimes(2));
  });

  it("does not read it again when saving the key failed", async () => {
    setOpenRouterKey.mockRejectedValue(new Error("keychain locked"));
    render(<AiModelsSettings />);
    await waitFor(() => expect(costSummary).toHaveBeenCalledTimes(1));
    await saveIn(0, "sk-or-v1-first");
    await waitFor(() => expect(screen.getByText(/keychain locked/)).toBeTruthy());
    expect(costSummary).toHaveBeenCalledTimes(1);
  });
});

describe("the by-mod table", () => {
  const summary = (by_mod: unknown[]) => ({
    ...EMPTY_SUMMARY,
    by_mod,
  });
  const row = (extra: Record<string, unknown>) => ({
    mod_id: "acme.tool",
    name: "Acme Tool",
    prompt_tokens: 1200,
    completion_tokens: 300,
    request_count: 4,
    cost_usd: 0.1234,
    partial: false,
    ...extra,
  });

  it("is absent when no mod has used the AI", async () => {
    costSummary.mockResolvedValue(summary([]));
    render(<AiModelsSettings />);
    await screen.findByText(/Last 30 days/);
    expect(screen.queryByText("By mod (all time)")).toBeNull();
  });

  it("lists each mod with its requests, tokens and cost, and a removed mod under PM's words", async () => {
    costSummary.mockResolvedValue(
      summary([
        row({}),
        row({ mod_id: "gone.mod", name: null, request_count: 2, cost_usd: 0.5 }),
        row({ mod_id: "free.mod", name: "Free", cost_usd: null, partial: true }),
      ]),
    );
    render(<AiModelsSettings />);
    const heading = await screen.findByText("By mod (all time)");
    const table = heading.parentElement!;
    expect(within(table).getByText("Acme Tool")).toBeTruthy();
    expect(within(table).getByText("removed mod")).toBeTruthy();
    expect(within(table).getByText("$0.12")).toBeTruthy();
    expect(within(table).getByText("$0.50")).toBeTruthy();
    // A mod whose spend could not be priced shows a dash, never an understated $0.
    expect(within(table).getByText("—")).toBeTruthy();
    // The total is a floor when some could not be priced.
    expect(table.textContent).toContain("at least $0.62");
  });

  it("draws a mod's name as one plain line of text", async () => {
    costSummary.mockResolvedValue(summary([row({ name: "<b>Bold</b>‮evil\nsecond line" })]));
    render(<AiModelsSettings />);
    const heading = await screen.findByText("By mod (all time)");
    const table = heading.parentElement!;
    expect(table.querySelector("b")).toBeNull();
    expect(table.textContent).not.toContain("‮");
    expect(table.textContent).not.toContain("\n");
  });

  it("gives the exact total when every mod's spend was priced", async () => {
    costSummary.mockResolvedValue(
      summary([row({ cost_usd: 0.25 }), row({ mod_id: "b.mod", cost_usd: 0.25 })]),
    );
    render(<AiModelsSettings />);
    const heading = await screen.findByText("By mod (all time)");
    expect(heading.parentElement!.textContent).toContain("Mods together: $0.50");
    expect(heading.parentElement!.textContent).not.toContain("at least");
  });

  it("says 'at least' on a mod whose own line leaves something out, and not on a local-only mod", async () => {
    costSummary.mockResolvedValue(
      summary([
        row({ mod_id: "floor.mod", name: "Floor", cost_usd: 0.1, partial: true }),
        row({ mod_id: "local.mod", name: "Local", cost_usd: null, partial: false }),
      ]),
    );
    render(<AiModelsSettings />);
    const heading = await screen.findByText("By mod (all time)");
    const table = heading.parentElement!;
    const floorRow = within(table).getByText("Floor").closest("tr")!;
    expect(within(floorRow).getByText("at least $0.10")).toBeTruthy();
    const localRow = within(table).getByText("Local").closest("tr")!;
    expect(within(localRow).queryByText(/at least/)).toBeNull();
    // A dash would read as "couldn't be priced"; a local-only mod cost nothing.
    expect(within(localRow).getByText("No cost")).toBeTruthy();
    // The same mods, summed: a floor because one line is.
    expect(table.textContent).toContain("Mods together: at least $0.10");
  });
});

describe("the Usage tab's honest figures", () => {
  const line = (extra: Record<string, unknown>) => ({
    model: "anthropic/claude-sonnet-5-5",
    prompt_tokens: 12000,
    completion_tokens: 3000,
    request_count: 5,
    cost_usd: 0.12,
    served: "anthropic",
    cached_tokens: 0,
    thinking_tokens: 0,
    refused_requests: 0,
    unpriced_requests: 0,
    partial: false,
    ...extra,
  });
  const summary = (lines: unknown[], extra: Record<string, unknown> = {}) => ({
    ...EMPTY_SUMMARY,
    last_30d: lines,
    all_time: lines,
    total_30d_usd: 0.12,
    total_all_time_usd: 0.12,
    ...extra,
  });
  const tableRow = async (model: string) => {
    const cell = await screen.findByText(model, { exact: false });
    return cell.closest("tr")!;
  };

  it("names the road each line took, and says so for a row from before PM recorded it", async () => {
    costSummary.mockResolvedValue(
      summary([
        line({ model: "or/model", served: "openrouter" }),
        line({ model: "openai/gpt-x", served: "openai" }),
        line({ model: "gemini/g", served: "gemini" }),
        line({ model: "anthropic/c", served: "anthropic" }),
        line({ model: "gemma", served: "local", cost_usd: null }),
        line({ model: "old/model", served: null }),
      ]),
    );
    render(<AiModelsSettings />);
    expect(within(await tableRow("or/model")).getByText("OpenRouter")).toBeTruthy();
    expect(within(await tableRow("openai/gpt-x")).getByText("Your OpenAI key")).toBeTruthy();
    expect(within(await tableRow("gemini/g")).getByText("Your Gemini key")).toBeTruthy();
    expect(within(await tableRow("anthropic/c")).getByText("Your Anthropic key")).toBeTruthy();
    const local = await tableRow("gemma");
    expect(within(local).queryByText("Not counted")).toBeNull();
    expect(within(local).getByText("This computer")).toBeTruthy();
    expect(within(local).getByText("No cost")).toBeTruthy();
    expect(within(await tableRow("old/model")).getByText("Before PM recorded this")).toBeTruthy();
  });

  it("counts no cost for a model in Ollama's cloud, without calling it free", async () => {
    costSummary.mockResolvedValue(
      summary([line({ model: "gpt-oss:120b-cloud", served: "local", cost_usd: null })]),
    );
    render(<AiModelsSettings />);
    const row = await tableRow("gpt-oss:120b-cloud");
    expect(within(row).getByText("Not counted")).toBeTruthy();
    expect(within(row).getByText("Ollama's cloud")).toBeTruthy();
  });

  it("keeps a gap left of every number column and a token pair on one line (#1246)", async () => {
    // jsdom has no layout, so this pins the classes that make the gap: without a left pad, "4" and
    // "8,302 / 578" in neighbouring right-aligned cells read as "48,302 / 578".
    costSummary.mockResolvedValue({
      ...summary([line({ model: "qwen/short", request_count: 4, prompt_tokens: 8302 })]),
      by_mod: [
        {
          mod_id: "acme.x",
          name: "Acme",
          request_count: 6,
          prompt_tokens: 6116,
          completion_tokens: 554,
          cost_usd: null,
          partial: false,
        },
      ],
    });
    render(<AiModelsSettings />);
    const modelTable = (await tableRow("qwen/short")).closest("table")!;
    const modTable = (await screen.findByText("Acme")).closest("table")!;
    for (const [table, firstNumber] of [
      [modelTable, 2],
      [modTable, 1],
    ] as const) {
      for (const tr of Array.from(table.querySelectorAll("tr"))) {
        const cells = Array.from(tr.children);
        cells.slice(firstNumber).forEach((cell) => {
          expect(cell.className).toMatch(/(^|\s)pl-3(\s|$)/);
          expect(cell.className).toMatch(/(^|\s)whitespace-nowrap(\s|$)/);
        });
      }
      // The name column is the one that gives way, so the table stays inside Settings.
      const nameCell = table.querySelector("tbody tr td")!;
      expect(nameCell.className).toMatch(/(^|\s)wrap-anywhere(\s|$)/);
    }
  });

  it("shows what the cache and the thinking did, and the refusals, under a model", async () => {
    costSummary.mockResolvedValue(
      summary([
        line({ model: "busy/m", cached_tokens: 1234, thinking_tokens: 3400, refused_requests: 2 }),
        line({ model: "quiet/m" }),
      ]),
    );
    render(<AiModelsSettings />);
    expect(
      within(await tableRow("busy/m")).getByText("Cached 1.2k, thinking 3.4k, 2 refused"),
    ).toBeTruthy();
    expect(within(await tableRow("quiet/m")).queryByText(/cached|thinking|refused/i)).toBeNull();
  });

  it("puts 'at least' on a floor, the count of calls it couldn't price, and why", async () => {
    costSummary.mockResolvedValue(
      summary([line({ model: "half/m", cost_usd: 0.12, partial: true, unpriced_requests: 3 })], {
        total_30d_partial: true,
        total_all_time_partial: true,
        unpriced_30d: 3,
      }),
    );
    render(<AiModelsSettings />);
    await screen.findByText("3 calls in the last 30 days couldn't be priced in full");
    expect(screen.getAllByText("at least $0.12").length).toBeGreaterThanOrEqual(3);
    // The explanation sits behind "Why?" and says what the provider's own page is for.
    fireEvent.click(screen.getByText("Why?"));
    expect(screen.getByText(/Your provider's own usage page has the exact figure\./)).toBeTruthy();
    // It names only what the code produces: no token count, priced in part, a token PM can't price.
    expect(screen.queryByText(/cancelled/)).toBeNull();
    expect(screen.getByText(/came back with no token count/)).toBeTruthy();
  });

  it("still explains an all-time 'at least' when no call in the last 30 days is unpriced", async () => {
    costSummary.mockResolvedValue(
      summary([line({ model: "old/m", cost_usd: 0.12, partial: true, unpriced_requests: 2 })], {
        total_all_time_partial: true,
        unpriced_30d: 0,
      }),
    );
    render(<AiModelsSettings />);
    await tableRow("old/m");
    expect(screen.getAllByText("at least $0.12").length).toBeGreaterThanOrEqual(1);
    // No 30-day count to print, but the reader still gets the way to the reason.
    expect(screen.queryByText(/in the last 30 days couldn't be priced/)).toBeNull();
    expect(screen.getByText("Why?")).toBeTruthy();
  });

  it("says nothing about unpriced calls when there are none, and an exact total has no 'at least'", async () => {
    costSummary.mockResolvedValue(summary([line({ model: "exact/m" })]));
    render(<AiModelsSettings />);
    await tableRow("exact/m");
    expect(screen.queryByText(/couldn't be priced/)).toBeNull();
    // No figure says "at least" (the folded method text mentions the words, so match a figure).
    expect(screen.queryAllByText(/^at least \$/)).toHaveLength(0);
    expect(screen.queryByText("Why?")).toBeNull();
    // No token type is named either: nothing in `partial_reasons`, no warning.
    expect(screen.queryByText(/PM can't price/)).toBeNull();
  });

  it("warns by name for each token type PM can't price, and for none when there is none", async () => {
    costSummary.mockResolvedValue(
      summary([line({ model: "typed/m", partial: true, unpriced_requests: 4 })], {
        total_30d_partial: true,
        unpriced_30d: 4,
        partial_reasons: [
          { slug: "audio_tokens", replies: 3 },
          { slug: "server_tool_use", replies: 1 },
          { slug: "new_token_type", replies: 2 },
          // A slug this build can't word is never printed.
          { slug: "<b>evil</b>", replies: 9 },
        ],
      }),
    );
    render(<AiModelsSettings />);
    await screen.findByText(
      "PM can't price audio tokens on 3 replies in the last 30 days, so these figures say 'at least'.",
    );
    expect(
      screen.getByText(
        "PM can't price tool use on 1 reply in the last 30 days, so these figures say 'at least'.",
      ),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "PM can't price a new kind of token the provider started reporting on 2 replies in the last 30 days, so these figures say 'at least'.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/evil/)).toBeNull();
  });

  // Background and Review have no strip, so this standing line is where a bad first row shows up.
  it("says how many replies a later row of the list answered, why the first moved, and when", async () => {
    costSummary.mockResolvedValue(
      summary([line({ model: "typed/m" })], {
        list_walks: { replies: 4, first_reason: "busy", first_at: "2026-11-03T12:00:00.000Z" },
      }),
    );
    render(<AiModelsSettings />);
    await screen.findByText(
      "4 replies in the last 30 days went to a later model in your list because an earlier one couldn't answer. The first was on 03-11-2026 (busy).",
    );
  });

  it("says nothing about a list's walks when there were none", async () => {
    costSummary.mockResolvedValue(summary([line({ model: "typed/m" })], { list_walks: null }));
    render(<AiModelsSettings />);
    await screen.findByText("typed/m");
    expect(screen.queryByTestId("list-walks")).toBeNull();
  });

  it("says models on this computer are listed and cost nothing, when Local AI is on", async () => {
    getLocalAiSwitch.mockResolvedValue({
      on: true,
      chat_needs_model: false,
      background_needs_model: false,
      server_saved: false,
    });
    costSummary.mockResolvedValue(
      summary([line({ model: "gemma", served: "local", cost_usd: null })]),
    );
    render(<AiModelsSettings />);
    await screen.findByText(
      "Models on this computer are listed with their request count. They don't cost anything.",
    );
    expect(screen.queryByText(/aren't counted here/)).toBeNull();
  });
});

// The rows' "No key saved" is Rust's answer about the lists, and saving an OpenRouter key emits no
// event: without a read of the lists after the save, they kept saying it until the tab was reopened.
describe("the model rows after an OpenRouter key is saved (#1208)", () => {
  it.each([
    ["main", 0],
    ["background", 1],
  ] as const)("stop saying No key saved once the %s key is stored", async (_name, box) => {
    let stored = false;
    const view = () => {
      const status = stored ? { kind: "ready" as const } : { kind: "no_key" as const };
      return routeView([orRow("vendor/model", { status })]);
    };
    routeStatus.mockImplementation(() => Promise.resolve({ chat: view(), background: view() }));
    setOpenRouterKey.mockImplementation(async () => {
      stored = true;
    });
    setOpenRouterBackgroundKey.mockImplementation(async () => {
      stored = true;
    });
    render(<AiModelsSettings />);
    await waitFor(() => expect(screen.getAllByText("No key saved")).toHaveLength(2));
    await saveIn(box, "sk-or-v1-first");
    await waitFor(() => expect(screen.queryByText("No key saved")).toBeNull());
  });
});

// The pointer under the lists names the row to add, and the lists call a server on another machine
// "Your Local AI server" (#1202).
describe("the pointer to the Local AI row", () => {
  it.each([
    [false, "To use a model on your own computer, add This computer to a list above."],
    [true, "To use a model on your own server, add Your Local AI server to a list above."],
  ])("names it as the lists do (elsewhere: %s)", async (server_elsewhere, sentence) => {
    getLocalAiSwitch.mockResolvedValue({
      on: true,
      chat_needs_model: false,
      background_needs_model: false,
      server_saved: true,
    });
    getLocalLlmConfig.mockResolvedValue({
      chat_model: null,
      background_model: null,
      server_elsewhere,
    });
    render(<AiModelsSettings />);
    await waitFor(() => expect(document.body.textContent).toContain(sentence));
  });
});

describe("the cloud for background work a chat interrupts (#787)", () => {
  const NAME = "Use the cloud when a chat interrupts";

  /** The page with the background list holding `rows`, and Local AI on or off. */
  async function open(rows: ReturnType<typeof orRow>[], localAiOn = true) {
    getLocalAiSwitch.mockResolvedValue({
      on: localAiOn,
      chat_needs_model: false,
      background_needs_model: false,
      server_saved: true,
    });
    routeStatus.mockResolvedValue({
      chat: routeView([orRow("some/chat")]),
      background: routeView(rows),
    });
    render(<AiModelsSettings />);
    // Both lists drawn (the chat one has a single row), so an absent switch is a decision.
    await waitFor(() =>
      expect(document.querySelectorAll("[data-row-key]")).toHaveLength(1 + rows.length),
    );
  }

  it("is offered, off, when the Background list has this computer and a cloud model", async () => {
    await open([localRow(), orRow("some/model")]);
    const toggle = await screen.findByRole("switch", { name: NAME });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    // Said where it is chosen: everything that can go, and to whom.
    const words = screen.getByText(/goes to the cloud company/).textContent ?? "";
    for (const kind of [
      "documents",
      "chats",
      "notes",
      "tasks",
      "calendar entries",
      "what PM has learned about you",
      "what a mod sends",
    ]) {
      expect(words.replace(/\s+/g, " ")).toContain(kind);
    }
    fireEvent.click(toggle);
    await waitFor(() => expect(setBackgroundCloud).toHaveBeenCalledWith(true));
    await waitFor(() => expect(toggle.getAttribute("aria-checked")).toBe("true"));
  });

  it("shows what is stored", async () => {
    getSettings.mockResolvedValue({ ...SETTINGS, background_cloud_when_pushed_aside: true });
    await open([localRow(), orRow("some/model")]);
    await waitFor(() =>
      expect(screen.getByRole("switch", { name: NAME }).getAttribute("aria-checked")).toBe("true"),
    );
  });

  it("stays off when PM couldn't save it", async () => {
    setBackgroundCloud.mockRejectedValue(new Error("the store is locked"));
    await open([localRow(), orRow("some/model")]);
    const toggle = await screen.findByRole("switch", { name: NAME });
    fireEvent.click(toggle);
    await screen.findByText(/the store is locked/);
    expect(toggle.getAttribute("aria-checked")).toBe("false");
  });

  it("is not offered when it couldn't matter", async () => {
    for (const [rows, on] of [
      [[localRow()], true],
      [[orRow("some/model")], true],
      // A pushed job is never sent back up the list.
      [[orRow("some/model"), localRow()], true],
      [[localRow(), orRow("some/model")], false],
    ] as const) {
      await open([...rows], on);
      expect(screen.queryByRole("switch", { name: NAME })).toBeNull();
      cleanup();
    }
  });
});

describe("importing AI memory", () => {
  async function importing(found: number) {
    importAiMemory.mockResolvedValue(found);
    render(<AiModelsSettings />);
    const box = (await screen.findByLabelText("Import AI memory")) as HTMLTextAreaElement;
    fireEvent.change(box, { target: { value: "- answers in short sentences" } });
    fireEvent.click(screen.getByRole("button", { name: "Import" }));
    await waitFor(() => expect(importAiMemory).toHaveBeenCalledTimes(1));
    return box;
  }

  // A model that missed everything answers the same as one with nothing new to find.
  it("keeps the pasted text when nothing was found", async () => {
    const box = await importing(0);
    await screen.findAllByText(/found no new preferences/);
    expect(box.value).toBe("- answers in short sentences");
  });

  it("clears it once something was imported", async () => {
    const box = await importing(2);
    await screen.findAllByText(/2 preferences imported/);
    expect(box.value).toBe("");
  });
});

describe("resetting AI & Models", () => {
  it("turns the cloud for interrupted work back off", async () => {
    getSettings.mockResolvedValue({ ...SETTINGS, background_cloud_when_pushed_aside: true });
    render(<AiModelsSettings />);
    // On is not the default, so the tab offers its reset for this alone.
    const button = await screen.findByRole("button", { name: "Reset to defaults" });
    await waitFor(() => expect(button.hasAttribute("disabled")).toBe(false));
    fireEvent.click(button);
    fireEvent.click(
      within(screen.getByRole("dialog")).getByRole("button", { name: /reset|restore/i }),
    );
    await waitFor(() => expect(setBackgroundCloud).toHaveBeenCalledWith(false));
  });
});

it("has the Usage & cost anchor before there are any figures", async () => {
  render(<AiModelsSettings />);
  await waitFor(() => expect(costSummary).toHaveBeenCalled());
  expect(document.getElementById("sec-ai-usage")?.textContent).toContain("No figures to show yet.");
});
