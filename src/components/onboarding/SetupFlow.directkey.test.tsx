// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Setup's rows for a company's own key, and the vault questions beside it. What matters: "Continue"
// opens for a person with only a direct key ONLY once both roles resolve to a provider that has one (else
// onboarding would end with an app that has nothing to answer with); a good direct key points the
// roles at itself only when there is no OpenRouter key to land on; and saving the wizard never
// writes over a role that is on a provider of its own.

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { directState, geminiView, openaiView, stateWith } from "../../lib/directProvidersFixture";
import { orRow, routeRow, routeView } from "../../lib/routeFixture";
import type { DirectProvidersState, RouteRow } from "../../lib/types";

// Hoisted with the mock, which runs `rec` while building the module.
const { calls, world, rec } = vi.hoisted(() => {
  const calls: string[] = [];
  const rec =
    (name: string) =>
    (...args: unknown[]) => {
      calls.push(`${name}(${args.map((a) => JSON.stringify(a)).join(",")})`);
      return Promise.resolve();
    };
  // `onSave` lets a test say what the key check answered and what the state is after it.
  return {
    calls,
    world: {
      state: null as unknown,
      // "passphrase" is a shared vault this account joined: the first run then shows its own lines.
      vaultMode: "device" as "device" | "passphrase",
      filesEncrypted: false,
      onSave: null as null | (() => unknown),
      // The two lists, as the backend keeps them: the wizard edits these through the list commands.
      lists: { chat: [], background: [] } as Record<"chat" | "background", unknown[]>,
    },
    rec,
  };
});

/** After a list edit: the role's stored provider is that of the first cloud row. */
function follow() {
  const cur = world.state as DirectProvidersState;
  type Who = "openrouter" | "openai" | "gemini";
  const first = (r: "chat" | "background") =>
    ((world.lists[r] as RouteRow[]).find((e) => e.kind === "cloud")?.provider ??
      "openrouter") as Who;
  world.state = stateWith(cur.providers, { chat: first("chat"), background: first("background") });
}

vi.mock("../../lib/ipc", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getLocalAiSwitch: () =>
    Promise.resolve({
      on: false,
      chat_needs_model: false,
      background_needs_model: false,
      server_saved: false,
    }),
  hasOpenRouterKey: () => Promise.resolve(false),
  getSettings: () =>
    Promise.resolve({
      chat_models: ["anthropic/claude-sonnet-4.6"],
      background_models: ["google/gemini-2.5-flash"],
      chat_auto_switch: false,
      background_auto_switch: false,
      chat_provider: "openrouter",
      background_provider: "openrouter",
      chat_cloud_model: null,
      background_cloud_model: null,
      chat_route_terms: null,
      background_route_terms: null,
      time_zone: "UTC",
      indexing_speed: "fast",
    }),
  languageOptions: () => Promise.reject(new Error("not in this test")),
  vaultStatus: () =>
    Promise.resolve({ mode: world.vaultMode, markdown_encrypted: world.filesEncrypted }),
  directProvidersState: () => Promise.resolve(world.state),
  setDirectOptIn: (...a: unknown[]) => {
    calls.push(`setDirectOptIn(${a.map((x) => JSON.stringify(x)).join(",")})`);
    return Promise.resolve([]);
  },
  saveDirectKey: (...a: unknown[]) => {
    calls.push(`saveDirectKey(${a.map((x) => JSON.stringify(x)).join(",")})`);
    if (world.onSave) return Promise.resolve(world.onSave());
    // The key is kept: the next read has it.
    world.state = directState({ view: openaiView() });
    return Promise.resolve({
      outcome: "ok",
      saved: true,
      listed: ["openai/gpt-6.2-sol", "openai/gpt-6-luna"],
      listed_total: 40,
    });
  },
  // The list commands the wizard edits through. Each keeps the lists as the backend would and moves
  // `roles.stored` to the provider of the first cloud row, as the real state reads it.
  routeStatus: () =>
    Promise.resolve({
      chat: routeView([...(world.lists.chat as RouteRow[])]),
      background: routeView([...(world.lists.background as RouteRow[])]),
    }),
  routeAdd: (
    role: "chat" | "background",
    provider: string,
    model: string,
    _e: unknown,
    at: number,
  ) => {
    calls.push(`routeAdd(${[role, provider, model, at].map((x) => JSON.stringify(x)).join(",")})`);
    const list = world.lists[role];
    list.splice(
      at ?? list.length,
      0,
      routeRow({ provider: provider as RouteRow["provider"], model }),
    );
    follow();
    return Promise.resolve({ route: routeView([]), materialised: true, unused_saved: 0 });
  },
  routeRemove: (role: "chat" | "background", index: number, key: string) => {
    calls.push(`routeRemove(${[role, index, key].map((x) => JSON.stringify(x)).join(",")})`);
    world.lists[role].splice(index, 1);
    follow();
    return Promise.resolve({ route: routeView([]), materialised: false, unused_saved: 0 });
  },
  onRouteChanged: () => Promise.resolve(() => {}),
  setTimeZone: rec("setTimeZone"),
  setOpenRouterKey: rec("setOpenRouterKey"),
  setOnboardingDone: rec("setOnboardingDone"),
  setSetupLeft: () => Promise.resolve(),
  setIndexingSpeed: rec("setIndexingSpeed"),
  setVaultEmbedder: rec("setVaultEmbedder"),
  keepFilesReadable: rec("keepFilesReadable"),
  setFilesEncrypted: rec("setFilesEncrypted"),
  aiProviderStatus: () => Promise.reject(new Error("first run")),
  listLocalFolders: () => Promise.resolve([]),
  listIcsFeeds: () => Promise.resolve([]),
}));

vi.mock("./LocalGuide", () => ({ LocalGuide: () => null }));
vi.mock("../../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({
    system: "daybook",
    mode: "dark",
    modePref: "dark",
    accent: "ink",
    depth: "standard",
    setSystem: () => {},
    setAccent: () => {},
    setModePref: () => {},
  }),
}));
// The desktop the screen thinks it is on (a constant read from the browser at load, so a getter).
const desktop = vi.hoisted(() => ({ is: "windows" as "windows" | "mac" | "linux" }));
vi.mock("../../lib/setupGuide", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  get PLATFORM() {
    return desktop.is;
  },
}));

import { SetupFlow } from "./SetupFlow";

beforeEach(() => {
  if (!("ResizeObserver" in globalThis)) {
    (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
  if (!Element.prototype.scrollTo) Element.prototype.scrollTo = () => {};
  calls.length = 0;
  world.onSave = null;
  world.lists.chat = [orRow("anthropic/claude-sonnet-4.6")];
  world.lists.background = [orRow("google/gemini-2.5-flash")];
  desktop.is = "windows";
  world.vaultMode = "device";
  world.filesEncrypted = false;
});
afterEach(cleanup);

const keys = (role: "chat" | "background") => (world.lists[role] as RouteRow[]).map((r) => r.key);
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
/** The thinking step's way on: what "Get started" was on the one-page wizard. */
const carryOn = () => screen.getByRole("button", { name: "Continue" }) as HTMLButtonElement;
const keyField = () => screen.getByLabelText("OpenAI API key") as HTMLInputElement;

const tick = (name: string) => fireEvent.click(screen.getByRole("checkbox", { name }));
/** Opens setup, goes to "Where should PM's AI run?" and ticks the cloud. */
async function mount(state: DirectProvidersState, onClose = vi.fn()) {
  world.state = state;
  render(<SetupFlow onDone={onClose} />);
  press("Continue");
  press("Continue");
  press("Continue");
  tick("In the cloud");
  await screen.findByText("For GPT").catch(() => screen.findByText("For Gemini"));
  return onClose;
}

/** Past the models, to the vault's questions. */
async function toVault() {
  tick("Pick later");
  press("Continue");
  await screen.findByRole("button", { name: "Change look" }).catch(() => null);
}

/** From the thinking step, with a model chosen, to the end. */
async function finishFromThinking() {
  press("Continue");
  press("Continue");
  press("Open PM");
}

/** The wizard's switch for OpenAI, and the key flow under it. */
async function typeAndSaveKey() {
  fireEvent.change(keyField(), { target: { value: "sk-test-key-not-real-0123456789" } });
  fireEvent.submit(keyField().closest("form")!);
}

describe("the cloud pane's words", () => {
  it("offers OpenRouter first and says what each key is for", async () => {
    await mount(
      directState({ view: openaiView({ opted_in: false, key: "absent", key_check: null }) }),
    );
    expect(screen.getByLabelText("OpenRouter")).toBeTruthy();
    expect(screen.getByText("One key for models of every company. Easiest to start.")).toBeTruthy();
    expect(screen.getByRole("switch", { name: "OpenAI" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "What is OpenRouter?" }));
    expect(screen.getByText("PM asks for zero data retention on every request.")).toBeTruthy();
  });

  it("starts the own-key card closed: no key field and no warning until the switch is turned on", async () => {
    await mount(
      directState({ view: openaiView({ opted_in: false, key: "absent", key_check: null }) }),
    );
    expect(screen.queryByLabelText("OpenAI API key")).toBeNull();
    expect(screen.queryByText("This isn't zero data retention.")).toBeNull();
  });
});

describe("what setup says about the vault", () => {
  it("that the database is encrypted, and nothing about sharing it", async () => {
    await mount(
      directState({ view: openaiView({ opted_in: false, key: "absent", key_check: null }) }),
    );
    await toVault();
    screen.getByText(/s database \(projects, notes, chats, the search index\)/);
    expect(screen.queryByText(/another Windows account|other accounts/)).toBeNull();
  });
});

describe("encrypting the files, in setup", () => {
  const closed = () =>
    directState({ view: openaiView({ opted_in: false, key: "absent", key_check: null }) });
  const files = () => screen.findByRole("switch", { name: "Encrypt your files too" });
  const finish = async (onClose: ReturnType<typeof vi.fn>) => {
    press("Continue");
    press("Open PM");
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    return calls.map((c) => c.split("(")[0]);
  };

  it("is off in an older vault, and left alone that is an answer PM doesn't ask for again", async () => {
    const onClose = await mount(closed());
    await toVault();
    expect((await files()).getAttribute("aria-checked")).toBe("false");
    const done = await finish(onClose);
    expect(done).not.toContain("setFilesEncrypted");
    expect(done).toContain("keepFilesReadable");
  });

  it("turned on, it is done before setup counts as finished", async () => {
    const onClose = await mount(closed());
    await toVault();
    fireEvent.click(await files());
    const done = await finish(onClose);
    expect(calls).toContain("setFilesEncrypted(true)");
    expect(done.indexOf("setFilesEncrypted")).toBeLessThan(done.indexOf("setOnboardingDone"));
  });

  it("is on in a new vault, and left alone it changes nothing", async () => {
    world.filesEncrypted = true;
    const onClose = await mount(closed());
    await toVault();
    expect((await files()).getAttribute("aria-checked")).toBe("true");
    const done = await finish(onClose);
    expect(done).not.toContain("setFilesEncrypted");
    expect(done).not.toContain("keepFilesReadable");
  });

  it("can be turned off in a new vault", async () => {
    world.filesEncrypted = true;
    const onClose = await mount(closed());
    await toVault();
    fireEvent.click(await files());
    await finish(onClose);
    expect(calls).toContain("setFilesEncrypted(false)");
  });

  it("isn't offered on a joined vault, which always encrypts", async () => {
    world.vaultMode = "passphrase";
    await mount(closed());
    await toVault();
    await screen.findByText("AI key");
    expect(screen.queryByRole("switch", { name: "Encrypt your files too" })).toBeNull();
  });
});

describe("the first run on a shared vault this account joined", () => {
  const closed = () =>
    directState({ view: openaiView({ opted_in: false, key: "absent", key_check: null }) });

  it.each([
    ["windows", "Keys never travel between Windows accounts."],
    ["linux", "Keys never travel between accounts."],
    ["mac", "Keys never travel between accounts."],
  ] as const)("on %s says: %s", async (os, sentence) => {
    desktop.is = os;
    world.vaultMode = "passphrase";
    await mount(closed());
    await toVault();
    const item = (await screen.findByText("AI key")).closest("li") as HTMLElement;
    expect(item.textContent?.replace(/\s+/g, " ")).toContain(sentence);
    // The line about setting sharing up belongs to a vault of your own, not a joined one.
    expect(screen.queryByText(/another Windows account on this PC/)).toBeNull();
  });
});

describe("going on from the models", () => {
  it("stays shut with no key of either kind", async () => {
    await mount(
      directState({ view: openaiView({ opted_in: false, key: "absent", key_check: null }) }),
    );
    expect(carryOn().disabled).toBe(true);
  });

  it("stays shut when a direct key is good but a role is still on OpenRouter with no key", async () => {
    // Chat on OpenAI, Background still on OpenRouter, no OpenRouter key: Background would have
    // nothing to answer it.
    await mount(directState({ chat: "openai" }));
    expect(carryOn().disabled).toBe(true);
  });

  it("opens with only a direct key once both roles are on it", async () => {
    const onClose = await mount(directState({ chat: "openai", background: "openai" }));
    expect(carryOn().disabled).toBe(false);
    await finishFromThinking();
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it("doesn't write over a role that is on a provider of its own when it saves", async () => {
    await mount(directState({ chat: "openai", background: "openai" }));
    await finishFromThinking();
    await waitFor(() => expect(calls).toContain("setOnboardingDone()"));
    // The wizard's lists are the AI & Models lists, written the moment they were edited: saving
    // writes no model, no switch and no list, and nothing re-points a role or its direct model.
    expect(calls.some((c) => c.startsWith("route") || c.startsWith("promoteEntry"))).toBe(false);
    expect(calls.some((c) => /^set(Chat|Background)(Models|AutoSwitch)/.test(c))).toBe(false);
    expect(calls.some((c) => c.startsWith("setOpenRouterKey("))).toBe(false);
  });

  it("is still open for a person with an OpenRouter key and no own key, as before", async () => {
    await mount(
      directState({ view: openaiView({ opted_in: false, key: "absent", key_check: null }) }),
    );
    fireEvent.change(screen.getByLabelText("OpenRouter"), { target: { value: "sk-or-x" } });
    expect(carryOn().disabled).toBe(false);
  });
});

describe("a good own key", () => {
  it("points both roles at it when there is no OpenRouter key, and names the models", async () => {
    await mount(directState({ view: openaiView({ key: "absent", key_check: null }) }));
    await typeAndSaveKey();
    await waitFor(() => expect(carryOn().disabled).toBe(false));
    expect(calls).toContain('saveDirectKey("openai","sk-test-key-not-real-0123456789")');
    // Both roles' lists now hold the provider's own model alone, written as list edits.
    expect(keys("chat")).toEqual([expect.stringMatching(/^openai:/)]);
    expect(keys("background")).toEqual([expect.stringMatching(/^openai:/)]);
    expect(await screen.findByText("✓ Saved to your keychain.")).toBeTruthy();
    expect(
      screen.getByText(
        "PM will use GPT-6.2 Sol for chat and GPT-6 Luna for background work. You can change that later in Settings > AI & Models.",
      ),
    ).toBeTruthy();
  });

  it("leaves both roles on OpenRouter when an OpenRouter key is typed, and has no setter of its own to move them", async () => {
    await mount(directState({ view: openaiView({ key: "absent", key_check: null }) }));
    fireEvent.change(screen.getByLabelText("OpenRouter"), { target: { value: "sk-or-x" } });
    await typeAndSaveKey();
    await screen.findByText("✓ Saved to your keychain.");
    expect(calls.some((c) => c.startsWith("routeAdd(") || c.startsWith("routeRemove("))).toBe(
      false,
    );
    expect(keys("chat")).toEqual(["openrouter:anthropic/claude-sonnet-4.6"]);
    expect(keys("background")).toEqual(["openrouter:google/gemini-2.5-flash"]);
    // The lists above are the one way to move a role: this block carries no "Chat uses" /
    // "Background uses" select that would rewrite a list the person built, silently.
    expect(screen.queryByLabelText("Chat uses")).toBeNull();
    expect(screen.queryByLabelText("Background uses")).toBeNull();
  });
});

describe("a Google Gemini key in the wizard", () => {
  const geminiKey = () => screen.getByLabelText("Gemini API key") as HTMLInputElement;
  const noKey = () => geminiView({ key: "absent", key_check: null, tier: null });
  const typeGemini = async () => {
    fireEvent.change(geminiKey(), { target: { value: "AIzaWizardKeyNotReal0123456789abcdef" } });
    fireEvent.submit(geminiKey().closest("form")!);
  };
  /** The key is kept: the next read has it, on the tier given. */
  const savesAs = (tier: "paid" | "free" | "unknown") => {
    world.onSave = () => {
      world.state = stateWith([
        geminiView({
          tier,
          key_check: {
            at: "x",
            outcome: "ok",
            listed: ["gemini/gemini-3.8-flash", "gemini/gemini-3.5-flash-lite"],
            listed_total: 49,
            tier,
            flipped_free_at: null,
          },
        }),
      ]);
      return {
        outcome: "ok",
        saved: true,
        listed: ["gemini/gemini-3.8-flash", "gemini/gemini-3.5-flash-lite"],
        listed_total: 49,
        tier,
      };
    };
  };

  it("points BOTH roles at a paid key when there is no OpenRouter key", async () => {
    await mount(stateWith([noKey()]));
    savesAs("paid");
    await typeGemini();
    await waitFor(() => expect(carryOn().disabled).toBe(false));
    expect(keys("chat")).toEqual([expect.stringMatching(/^gemini:/)]);
    expect(keys("background")).toEqual([expect.stringMatching(/^gemini:/)]);
    expect(screen.queryByText(/Background work isn't set up yet/)).toBeNull();
  });

  it.each(["free", "unknown"] as const)(
    "points CHAT only at a %s key, and says background isn't set up",
    async (tier) => {
      await mount(stateWith([noKey()]));
      savesAs(tier);
      await typeGemini();
      await screen.findByText(
        "Background work isn't set up yet. Add a key that covers it too, or a model on this computer.",
      );
      expect(keys("chat")).toEqual([expect.stringMatching(/^gemini:/)]);
      // Background is left exactly as it was: documents are never sent to be trained on unasked.
      expect(keys("background")).toEqual(["openrouter:google/gemini-2.5-flash"]);
      // Background has nothing to answer it, so setup can't go on yet.
      expect(carryOn().disabled).toBe(true);
    },
  );

  it("cannot finish on a paused provider", async () => {
    await mount(
      stateWith(
        [
          geminiView({
            tier: "free",
            blocked: {
              kind: "uk",
              label: "the United Kingdom",
              zone: "Europe/London",
              basis: "free",
            },
          }),
        ],
        { chat: "gemini", background: "gemini" },
      ),
    );
    expect(carryOn().disabled).toBe(true);
  });

  it("adopts nothing for a key that came back with no credit", async () => {
    await mount(stateWith([noKey()]));
    world.onSave = () => {
      world.state = stateWith([
        geminiView({
          key_check: { at: "x", outcome: "no_credit", listed: [], listed_total: 49, tier: "paid" },
        }),
      ]);
      return { outcome: "no_credit", saved: true, listed: [], listed_total: 49, tier: "paid" };
    };
    await typeGemini();
    await screen.findByText("✓ Saved to your keychain.");
    expect(calls.some((c) => c.startsWith("routeAdd(") || c.startsWith("routeRemove("))).toBe(
      false,
    );
    expect(carryOn().disabled).toBe(true);
  });
});
