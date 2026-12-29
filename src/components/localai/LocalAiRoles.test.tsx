// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Assign roles says where each job's requests REALLY go — from the backend's own route
// (`effective`), never guessed from the routing alone. The trap these pin is the one every earlier
// design fell into: a role set to Local with no model was said to "use the cloud", when the gateway
// gives it nothing to answer with; and "on this computer" was said of a server on someone's LAN.

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { HELP } from "../../lib/help";
import { INERT_POWER_VIEW } from "../../lib/powerRoute";
import { localRow, orRow, routeView } from "../../lib/routeFixture";
import type {
  EffectiveRoute,
  LocalCoResidency,
  LocalLlmConfig,
  LocalLlmStatus,
  LocalServedModel,
} from "../../lib/types";

const setLocalLlmRoleModel = vi.fn();
const routeStatus = vi.fn();

vi.mock("../../lib/ipc", () => ({
  setLocalLlmRoleModel: (...a: unknown[]) => setLocalLlmRoleModel(...a),
  routeStatus: () => routeStatus(),
  onRouteChanged: () => Promise.resolve(() => {}),
}));

vi.mock("../../kit/theme", async (importOriginal) => ({
  ...(await importOriginal()),
  useTheme: () => ({ depth: "standard" }),
}));

import { LocalAiRoles } from "./LocalAiRoles";
import { sectionHelp, sectionLabel } from "./sections";

const cfg = (over: Partial<LocalLlmConfig> = {}): LocalLlmConfig => ({
  base_url: "http://127.0.0.1:11434",
  chat_model: "tiny-chat:1b",
  background_model: null,
  chat_routing: "local-then-cloud",
  background_routing: "cloud",
  has_token: false,
  server_elsewhere: false,
  ...over,
});

/** A server on the LAN, as the backend answers for it. */
const lan = () => cfg({ base_url: "http://192.168.1.20:11434", server_elsewhere: true });

const status = (
  chat: EffectiveRoute,
  background: EffectiveRoute = "cloud",
  over: Partial<LocalLlmStatus> = {},
): LocalLlmStatus => ({
  configured: true,
  reachable: true,
  in_cooldown: false,
  cooldown_remaining_s: 0,
  background_cooldown_remaining_s: 0,
  probed_now: false,
  chat_local_model: "tiny-chat:1b",
  background_local_model: null,
  served_window: 32768,
  served_window_proven: true,
  window_source: "slots",
  chat_answering: false,
  background_answering: false,
  chat_loaded: null,
  background_loaded: null,
  chat_released: false,
  background_released: false,
  power: {
    ...INERT_POWER_VIEW,
    chat: { ...INERT_POWER_VIEW.chat, effective: chat },
    background: { ...INERT_POWER_VIEW.background, effective: background },
  },
  ...over,
});

const SERVED: LocalServedModel[] = [
  { id: "tiny-chat:1b", embedding: false, cloud: false },
  { id: "other-chat:3b", embedding: false, cloud: false },
];

function show({
  config = cfg(),
  st = status("local_then_cloud") as LocalLlmStatus | null,
  served = SERVED,
  coResidency = null as LocalCoResidency | null,
  configured = true,
  onOpenAiModels = undefined as (() => void) | undefined,
  testing = null as "chat" | "background" | null,
} = {}) {
  return render(
    <LocalAiRoles
      config={config}
      status={st}
      served={served}
      servedLoaded
      configured={configured}
      coResidency={coResidency}
      anyLocalRoleWithModel
      roleTests={{ testing, tests: {}, runTest: vi.fn(), clearTest: vi.fn() }}
      measuring={false}
      onConfigPatch={vi.fn()}
      onError={vi.fn()}
      onOpenAiModels={onOpenAiModels}
    />,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  setLocalLlmRoleModel.mockResolvedValue(undefined);
  // Chat has this computer second of two; Background's list has no row for it.
  routeStatus.mockResolvedValue({
    chat: routeView([orRow("a/one"), localRow()]),
    background: routeView([orRow("a/one")]),
  });
});
afterEach(cleanup);

describe("a model that runs in Ollama's cloud", () => {
  const CLOUD: LocalServedModel = { id: "gpt-oss:120b-cloud", embedding: false, cloud: true };
  const NOTE = "Ollama sends what this model reads to its own cloud.";

  it("isn't loaded here, so a test of it doesn't say it may be", () => {
    show({ testing: "chat" });
    expect(screen.getByText(/^Waiting for a reply\./).textContent).toContain("loading it");
    cleanup();
    show({ testing: "chat", config: cfg({ chat_model: CLOUD.id }), served: [...SERVED, CLOUD] });
    expect(screen.getByText(/^Waiting for a reply\./).textContent).toBe("Waiting for a reply.");
  });

  it("is marked in both pickers and can still be chosen", () => {
    show({ served: [...SERVED, CLOUD] });
    const marked = screen.getAllByRole("option", {
      name: "gpt-oss:120b-cloud (runs in Ollama's cloud)",
    }) as HTMLOptionElement[];
    expect(marked).toHaveLength(2);
    for (const o of marked) expect(o.disabled).toBe(false);
    expect(screen.queryByText(NOTE)).toBeNull();
  });

  it("says where its text goes, and never that it runs here or keeps off the cloud", () => {
    for (const [route, said] of [
      ["local_only", "Runs on gpt-oss:120b-cloud (runs in Ollama's cloud)."],
      [
        "cloud_then_local",
        "Asks your cloud model first; gpt-oss:120b-cloud (runs in Ollama's cloud) answers when the model above it can't answer.",
      ],
    ] as const) {
      show({ config: cfg({ chat_model: CLOUD.id }), st: status(route), served: [CLOUD] });
      expect(screen.getByText(NOTE).className).toContain("text-xs text-ink4");
      expect(screen.getByText(said)).toBeTruthy();
      cleanup();
    }
  });

  const PAIR: LocalCoResidency = {
    ram: "fits",
    vram: "exceeds",
    combined_gb: 14,
    ram_budget_gb: 30,
    vram_budget_gb: 7,
  };

  it("says nothing of keeping two loaded when either job's model is in the cloud", () => {
    for (const [chat_model, background_model] of [
      [CLOUD.id, "tiny-chat:1b"],
      ["tiny-chat:1b", CLOUD.id],
    ]) {
      show({
        config: cfg({ chat_model, background_model }),
        served: [...SERVED, CLOUD],
        coResidency: PAIR,
      });
      expect(document.body.textContent).not.toContain("won't both stay loaded");
      cleanup();
    }
    show({ config: cfg({ background_model: "other-chat:3b" }), coResidency: PAIR });
    expect(document.body.textContent).toContain("won't both stay loaded");
  });

  it("says nothing of the server's window when every chosen model is in the cloud", () => {
    const windows: Partial<LocalLlmStatus>[] = [
      { served_window: null, window_source: null },
      { served_window: 4096 },
    ];
    for (const window of windows) {
      const st = status("local_only", "cloud", window);
      show({ config: cfg({ chat_model: CLOUD.id }), st, served: [CLOUD] });
      expect(document.body.textContent).not.toContain("context");
      cleanup();
      show({
        config: cfg({ chat_model: CLOUD.id, background_model: "other-chat:3b" }),
        st,
        served: [...SERVED, CLOUD],
      });
      expect(document.body.textContent).toContain("context");
      cleanup();
    }
  });

  it("says a list that starts with it tries it first, not that it tries local", () => {
    show({ config: cfg({ chat_model: CLOUD.id }), served: [CLOUD] });
    fireEvent.click(screen.getByRole("button", { name: /How .* is used/ }));
    expect(document.body.textContent).toContain("it is tried first and hands off");
    expect(document.body.textContent).not.toContain("tries local first");
    cleanup();
    show();
    fireEvent.click(screen.getByRole("button", { name: /How .* is used/ }));
    expect(document.body.textContent).toContain("it tries local first and hands off");
  });
});

describe("a Local only job picking a model in Ollama's cloud", () => {
  const CLOUD: LocalServedModel = { id: "gpt-oss:120b-cloud", embedding: false, cloud: true };
  const ASK = "Use a model in Ollama's cloud?";
  const both = [...SERVED, CLOUD];
  const localOnly = () => cfg({ chat_routing: "local", background_routing: "local" });
  const pick = (name: string) =>
    fireEvent.change(screen.getByRole("combobox", { name }), { target: { value: CLOUD.id } });

  beforeEach(() => localStorage.clear());

  it("asks first, and Cancel writes nothing", () => {
    show({ config: localOnly(), served: both });
    pick("Chat model");
    const dialog = screen.getByRole("dialog", { name: ASK });
    expect(dialog.textContent).toContain(
      "gpt-oss:120b-cloud runs in Ollama's cloud, not on this computer. Even on Local only, what chat reads is sent there.",
    );
    expect(dialog.textContent).toContain("PM asks this once for each model on this computer.");
    expect(setLocalLlmRoleModel).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(setLocalLlmRoleModel).not.toHaveBeenCalled();
    const select = screen.getByRole("combobox", { name: "Chat model" }) as HTMLSelectElement;
    expect(select.value).toBe("tiny-chat:1b");
  });

  it("writes once on a yes, and does not ask for that model on the other job", () => {
    show({ config: localOnly(), served: both });
    pick("Chat model");
    fireEvent.click(screen.getByRole("button", { name: "Use this model" }));
    expect(setLocalLlmRoleModel.mock.calls).toEqual([["chat", CLOUD.id]]);
    pick("Background work model");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(setLocalLlmRoleModel.mock.calls[1]).toEqual(["background", CLOUD.id]);
  });

  it("names background work for the background job", () => {
    show({ config: localOnly(), served: both });
    pick("Background work model");
    expect(screen.getByRole("dialog").textContent).toContain(
      "what background work reads is sent there.",
    );
  });

  it("never asks for a job that may use the cloud anyway", () => {
    show({ config: cfg(), served: both });
    pick("Chat model");
    pick("Background work model");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(setLocalLlmRoleModel).toHaveBeenCalledTimes(2);
  });
});

describe("each role's row", () => {
  it("lets a long model name widen nothing but its own menu", () => {
    show();
    // WebKitGTK counts a native select's long selected text as overflow, so the settings pane
    // scrolls sideways; paint containment on the select stops it (overflow and clip do not there).
    for (const select of screen.getAllByRole("combobox"))
      expect(select.className).toContain("[contain:paint]");
  });

  it("asks which model, names both controls, and has no routing control: that is the list's", () => {
    show();
    const names = screen.getAllByRole("combobox").map((el) => el.getAttribute("aria-label") ?? "");
    expect(names).toEqual(["Chat model", "Background work model"]);
    expect(screen.queryByRole("combobox", { name: /Where .* runs/ })).toBeNull();
    expect(screen.getByText("Background work")).toBeTruthy();
  });

  it("offers no local model, never 'use cloud'", () => {
    // With no model the job goes wherever its routing and keys send it — which can be nowhere.
    show();
    expect(screen.getAllByRole("option", { name: "— no local model —" })).toHaveLength(2);
    expect(screen.queryByRole("option", { name: /use cloud/ })).toBeNull();
  });

  it("says where this computer sits in each list, with the one link to where that is set", async () => {
    const open = vi.fn();
    show({ onOpenAiModels: open });
    expect(await screen.findByText(/This computer is number 2 of 2 in Chat's list\./)).toBeTruthy();
    expect(screen.getByText(/This computer is not in Background's list\./)).toBeTruthy();
    const links = screen.getAllByRole("button", {
      // The arrow is decoration (aria-hidden), so it is not part of the name a screen reader says.
      name: "Where this computer sits in each list is set in AI & Models",
    });
    expect(links).toHaveLength(2);
    fireEvent.click(links[0]);
    expect(open).toHaveBeenCalledTimes(1);
  });

  // A LAN or remote server is "Your Local AI server" in the lists, so it is here too: this tab is
  // the one place that must never call another machine "this computer".
  it("names a server on another machine the way the lists do", async () => {
    show({ config: lan(), onOpenAiModels: vi.fn() });
    expect(
      await screen.findByText(/Your Local AI server is number 2 of 2 in Chat's list\./),
    ).toBeTruthy();
    expect(screen.getByText(/Your Local AI server is not in Background's list\./)).toBeTruthy();
    expect(screen.queryByText(/This computer is/)).toBeNull();
    expect(
      screen.getAllByRole("button", {
        name: "Where your Local AI server sits in each list is set in AI & Models",
      }),
    ).toHaveLength(2);
  });

  it("says nothing about the place until the list has been read, and draws no link without a way there", () => {
    routeStatus.mockRejectedValue("no");
    show();
    expect(screen.queryByText(/This computer is/)).toBeNull();
    expect(screen.queryByRole("button", { name: /set in AI & Models/ })).toBeNull();
  });
});

describe("the line that says where a job really goes", () => {
  const line = (
    chat: EffectiveRoute,
    config: LocalLlmConfig = cfg(),
    served: LocalServedModel[] = SERVED,
  ) => {
    const { container } = show({ config, st: status(chat), served });
    const text = container.querySelector("p.text-ink3")?.textContent ?? null;
    cleanup();
    return text;
  };

  it("says 'on this computer' only for an address on this computer", () => {
    expect(line("local_only", cfg({ chat_routing: "local" }))).toBe(
      "Runs on tiny-chat:1b on this computer, and never uses the cloud.",
    );
    expect(line("local_then_cloud", lan())).toBe(
      "Runs on tiny-chat:1b on your Local AI server; your cloud model answers when your server can't — it isn't reachable, a reply fails or times out before anything is shown, or a request is too long for the window it gives the model.",
    );
  });

  it("calls a server on another machine 'your Local AI server' in the cloud-first sentence too", () => {
    const text = line("cloud_then_local", lan());
    expect(text).toContain(
      "Asks your cloud model first; tiny-chat:1b on your Local AI server answers",
    );
    expect(text).not.toContain("model server");
    // On this computer it keeps saying so.
    expect(line("cloud_then_local")).toContain("tiny-chat:1b on this computer answers");
  });

  it("words every other route from the backend's answer", () => {
    expect(line("cloud", cfg({ chat_routing: "cloud" }))).toBe("Uses your cloud model.");
    expect(line("cloud_for_power")).toBe(
      "On battery, so this is on your cloud model for now; tiny-chat:1b is waiting.",
    );
    expect(line("unknown")).toBe(
      "PM can't read your saved keys right now, so it can't say where this goes.",
    );
  });

  it("says a list that asks the cloud first asks the cloud first, never 'local first'", () => {
    const text = line("cloud_then_local");
    expect(text).toBe(
      "Asks your cloud model first; tiny-chat:1b on this computer answers when the model above it can't answer.",
    );
    expect(text).not.toMatch(/Runs on|local first/i);
  });

  it("never says a job with nothing to answer with uses the cloud", () => {
    expect(line("nothing", cfg({ chat_routing: "cloud" }))).toBe(
      "There's no cloud key, so this job has nothing to answer with.",
    );
    expect(line("nothing", cfg({ chat_routing: "local", chat_model: null }))).toBe(
      "No local model chosen, so this job has nothing to answer with.",
    );
  });

  it("adds when the server isn't serving the model the job is set to", () => {
    expect(
      line("local_then_cloud", cfg(), [{ id: "other-chat:3b", embedding: false, cloud: false }]),
    ).toBe(
      "Runs on tiny-chat:1b on this computer; your cloud model answers when your server can't — it isn't reachable, a reply fails or times out before anything is shown, or a request is too long for the window it gives the model. Your server isn't serving tiny-chat:1b right now.",
    );
  });

  it("says nothing until the status has been read", () => {
    const { container } = show({ st: null });
    expect(container.querySelector("p.text-ink3")).toBeNull();
  });

  it("never says the cloud answers only when the server is down", () => {
    // The gateway also falls back on a running server: a reply that fails or times out before
    // anything of it is shown, and a request longer than the window the server gives the model (a
    // long chat on Ollama's default 4k). "Only if your server fails" told someone a long chat stayed
    // on their computer — and so did "only on a hard failure (an unreachable or broken server)" in
    // the section's own fold and its help, after the role lines were fixed.
    const NARROW =
      /only if your server|when your server is down|only on a hard failure|unreachable or broken server/;
    show({ config: cfg({ chat_routing: "local-then-cloud" }) });
    // The whole section, the folded "How this computer is used" included — a fold mounts its body.
    const text = document.body.textContent ?? "";
    expect(text).not.toMatch(NARROW);
    const fold = screen.getByText(/tries local first/);
    expect(fold.textContent).toMatch(/it isn't reachable/);
    expect(fold.textContent).toMatch(/a reply fails or times out before anything is shown/);
    expect(fold.textContent).toMatch(/a request is too long for the window it gives the model/);
    // The section's help says the same three.
    const help = HELP[sectionHelp("sec-localai-roles")].body;
    expect(help).not.toMatch(NARROW);
    expect(help).toMatch(/isn't reachable/);
    expect(help).toMatch(/a reply fails or times out before anything is shown/);
    expect(help).toMatch(/a request is too long for the window the server gives the model/);
  });

  it("calls a server elsewhere by its own name in the fold too (#1202)", () => {
    show({ config: lan() });
    expect(screen.getByText("How your Local AI server is used")).toBeTruthy();
    const fold = screen.getByText(/tries local first/);
    expect(fold.textContent).toMatch(/^Your Local AI server answers a job only where/);
    expect(fold.textContent).toContain("a job whose first row is your Local AI server");
    expect(fold.textContent).toContain("A job that is only your Local AI server is never moved.");
    expect(fold.textContent).not.toMatch(/this computer/i);
    // The Help cards are fixed text and cannot know the address: one wording for both.
    for (const id of ["sec-localai-roles", "sec-localai-power"] as const) {
      const help = HELP[sectionHelp(id)].body;
      expect(help).toContain("your Local AI row");
      expect(help).not.toMatch(/this computer (sits|is)|first row is this computer|This computer/);
    }
  });
});

describe("a server serving nothing yet", () => {
  // With no model, a job goes wherever its routing and keys send it: a keyed Cloud job to the cloud,
  // a Local only or keyless one nowhere. The empty-server hint sat beside the row's own line saying
  // "nothing to answer with" while it claimed "both roles stay on cloud".
  it("names no destination of its own, and leaves that to each job's line", () => {
    show({
      config: cfg({ chat_routing: "local", chat_model: null }),
      st: status("nothing"),
      served: [],
    });
    const hint = screen.getByText(/isn't serving any models yet/);
    expect(hint.textContent).not.toMatch(/cloud/);
    expect(hint.textContent).toMatch(/the lines under each job say where it goes meanwhile/);
    expect(
      screen.getByText("No local model chosen, so this job has nothing to answer with."),
    ).toBeTruthy();
  });
});

describe("two models that won't stay loaded together", () => {
  const co = (over: Partial<LocalCoResidency>): LocalCoResidency => ({
    ram: "exceeds",
    vram: null,
    combined_gb: 18,
    ram_budget_gb: 14,
    vram_budget_gb: null,
    ...over,
  });

  it("offers chat's model for both, and writes background work's model only", () => {
    show({
      config: cfg({ background_model: "other-chat:3b", background_routing: "local" }),
      coResidency: co({}),
    });
    expect(screen.getByText(/^Chat and background work use different models/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Use tiny-chat:1b for both" }));
    expect(setLocalLlmRoleModel).toHaveBeenCalledTimes(1);
    expect(setLocalLlmRoleModel).toHaveBeenCalledWith("background", "tiny-chat:1b");
    expect(
      screen.getByText("Same model for both jobs: it loads once and never has to swap."),
    ).toBeTruthy();
  });

  it("offers it when the pair is too close to call, and not when PM couldn't size them", () => {
    show({ coResidency: co({ ram: "too_close", combined_gb: 15 }) });
    expect(screen.getByRole("button", { name: "Use tiny-chat:1b for both" })).toBeTruthy();
    cleanup();
    show({ coResidency: co({ ram: "unknown", combined_gb: null }) });
    expect(screen.queryByRole("button", { name: /for both/ })).toBeNull();
  });
});

describe("before a server is connected", () => {
  it("names where to connect it, not a direction", () => {
    const { container } = show({ configured: false });
    expect(container.textContent).toContain(
      `Connect your model server first, under ${sectionLabel("sec-localai-endpoint")}. Then choose which model answers chat and which does background work.`,
    );
    expect(container.textContent).not.toMatch(/\b(above|below)\b/);
  });
});

describe("the assistant's own model", () => {
  const cloud = routeView([orRow("a/one")]);

  it("has nothing to pick while the assistant uses Background's list", async () => {
    routeStatus.mockResolvedValue({
      chat: cloud,
      background: cloud,
      assistant: cloud,
      assistant_own: false,
    });
    show();
    expect(await screen.findByText(/uses the same models as Background/)).toBeTruthy();
    expect(screen.queryByRole("combobox", { name: "Assistant model" })).toBeNull();
  });

  it("is picked here once the assistant has a list of its own", async () => {
    setLocalLlmRoleModel.mockResolvedValue(undefined);
    routeStatus.mockResolvedValue({
      chat: cloud,
      background: cloud,
      assistant: routeView([localRow({ model: "tiny-chat:1b" })]),
      assistant_own: true,
    });
    show({ config: cfg({ assistant_model: null, assistant_routing: "local" }) });
    const pick = await screen.findByRole("combobox", { name: "Assistant model" });
    expect(screen.getByText(/is Assistant's only row/)).toBeTruthy();
    fireEvent.change(pick, { target: { value: "tiny-chat:1b" } });
    expect(setLocalLlmRoleModel).toHaveBeenCalledWith("assistant", "tiny-chat:1b");
  });
});
