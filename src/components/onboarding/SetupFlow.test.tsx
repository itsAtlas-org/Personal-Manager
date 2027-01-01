// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Setup as a whole: the three ways a first run can end, that going back keeps the answers, that a look
// is applied and kept, and above all that "Run setup again" writes nothing by being walked through or
// left. The mock is Tauri's own `invoke`, so a write added later is caught without being named here.

import { useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { world } = vi.hoisted(() => ({
  world: {
    calls: [] as { cmd: string; args: Record<string, unknown> }[],
    status: {
      has_cloud_key: false,
      background_has_cloud_key: false,
      local_configured: false,
      background_local_configured: false,
      onboarding_done: false,
    },
    switchOn: false,
    hasBattery: true,
    /** Whether an OpenRouter key is kept, where that differs from the chat model having a key. */
    openRouterKey: null as boolean | null,
    /** iCloud Drive's folder on this computer. */
    icloud: { system: "macos", path: null } as { system: string; path: string | null },
    /** The projects PM holds. */
    projects: [] as Record<string, unknown>[],
    /** The ordered list of each job. */
    lists: {} as Record<string, unknown>,
    /** Where the first set-up was left. */
    left: null as SetupLeft | null,
    /** A command that fails the next time it is called. */
    failOnce: null as string | null,
  },
}));

vi.mock("@tauri-apps/api/core", () => ({
  Channel: class {},
  invoke: (cmd: string, args: Record<string, unknown> = {}) => {
    world.calls.push({ cmd, args });
    const local = () => ({
      on: world.switchOn,
      chat_needs_model: false,
      background_needs_model: false,
      server_saved: false,
    });
    const answers: Record<string, () => unknown> = {
      has_openrouter_key: () => world.openRouterKey ?? world.status.has_cloud_key,
      ai_provider_status: () => world.status,
      language_options: () => ({
        selected: "bge",
        current: "bge",
        options: [
          { id: "bge", label: "English", multilingual: false },
          { id: "e5", label: "Multilingual", multilingual: true },
        ],
      }),
      vault_status: () => ({ mode: "device", markdown_encrypted: false }),
      get_local_ai_switch: local,
      local_llm_status: () => ({ power: { has_battery: world.hasBattery } }),
      set_local_ai_enabled: () => {
        world.switchOn = args.on as boolean;
        return local();
      },
      list_local_folders: () => [],
      list_ics_feeds: () => [],
      icloud_drive: () => world.icloud,
      add_local_folder: () => "key-1",
      list_project_overviews: () => world.projects,
      route_status: () => world.lists,
      set_setup_left: () => {
        world.left = args.left as SetupLeft | null;
      },
    };
    if (world.failOnce === cmd) {
      world.failOnce = null;
      return Promise.reject(new Error("disk full"));
    }
    return Promise.resolve(answers[cmd]?.() ?? null);
  },
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: () => Promise.resolve(() => {}) }));
vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: () => Promise.resolve("/home/sam/Notes"),
}));
vi.mock("./LocalGuide", () => ({
  LocalGuide: ({ onReady }: { onReady: (ready: boolean) => void }) => (
    <button onClick={() => onReady(true)}>pretend a model is connected</button>
  ),
}));
vi.mock("../settings/OnboardingDirectKey", () => ({ OnboardingDirectKey: () => null }));
// Settings' pages have tests of their own: here each is a box to type in that saves when it is left.
vi.mock("../settings/SettingsPage", () => ({
  SettingsPage: ({ tab, onTab }: { tab: string; onTab: (tab: string) => void }) => {
    const [text, setText] = useState("");
    useRegisterPending(`t-${tab}`, tab, text !== "", ["Text"], async () => {
      if (text === "bad") throw new Error("not a number");
      world.calls.push({ cmd: `save_${tab}`, args: { text } });
    });
    return (
      <>
        <input aria-label={`type in ${tab}`} onChange={(e) => setText(e.target.value)} />
        <button onClick={() => onTab("ai")}>to AI from {tab}</button>
      </>
    );
  },
}));

import { useRegisterPending } from "../../lib/settingsPending";
import type { SetupLeft } from "../../lib/types";
import { orRow, routeView } from "../../lib/routeFixture";
import { ThemeProvider } from "../../theme";
import { SetupFlow } from "./SetupFlow";

beforeEach(() => {
  localStorage.clear();
  world.calls = [];
  world.switchOn = false;
  world.hasBattery = true;
  world.openRouterKey = null;
  world.failOnce = null;
  world.left = null;
  world.projects = [];
  world.icloud = { system: "macos", path: null };
  world.status.has_cloud_key = false;
  world.status.local_configured = false;
  world.lists = { chat: routeView([orRow("a/chat")]), background: routeView([orRow("a/bg")]) };
});
afterEach(cleanup);

const WRITES =
  /^(set_|connect_|link_|turn_on_|add_|remove_|save_|delete_|reset_|clear_|sync_|promote_|route_(?!status)|adopt_|mark_)/;
// The theme keeps itself in the settings table under its own key, which is the look being chosen.
// Where a first set-up is isn't an answer.
const writes = () =>
  world.calls
    .filter((c) => c.cmd !== "set_setup_left")
    .filter((c) => WRITES.test(c.cmd) && !(c.cmd === "set_pref" && c.args.key === "appearance"))
    .map((c) => c.cmd);

const press = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const pick = (name: string) => fireEvent.click(screen.getByRole("radio", { name }));
const tick = (name: string) => fireEvent.click(screen.getByRole("checkbox", { name }));
const heading = () => screen.getByRole("heading", { level: 1 }).textContent;
const settle = () => act(async () => {});

/** Setup, at its first step after the question how much (`how`, a level to choose there). */
async function open(again = false, how?: "Detailed" | "Everything") {
  const onDone = vi.fn();
  render(
    <ThemeProvider>
      <SetupFlow onDone={onDone} again={again} />
    </ThemeProvider>,
  );
  await settle();
  if (how) pick(how);
  await next();
  return onDone;
}
const next = async () => {
  press("Continue");
  await settle();
};

describe("a first run", () => {
  const finish = async (onDone: ReturnType<typeof vi.fn>) => {
    press("Open PM");
    await waitFor(() => expect(onDone).toHaveBeenCalled());
  };

  it("finishes without any AI", async () => {
    const onDone = await open();
    await next();
    press("Skip for now");
    await settle();
    tick("Pick later");
    await next();
    await next();
    expect(writes()).toEqual([]);
    await finish(onDone);
    expect(writes()).toEqual(["set_onboarding_done"]);
  });

  it("finishes with a cloud key, saved only at the end", async () => {
    const onDone = await open();
    await next();
    await next();
    const blocked = () =>
      (screen.getByRole("button", { name: "Continue" }) as HTMLButtonElement).disabled;
    expect(blocked()).toBe(true);
    expect(screen.getByText("Pick one to continue.")).toBeTruthy();
    tick("In the cloud");
    expect(blocked()).toBe(true);
    fireEvent.change(screen.getByLabelText("OpenRouter"), {
      target: { value: "sk-or-made-up" },
    });
    await next();
    await next();
    expect(writes()).toEqual([]);
    await finish(onDone);
    expect(writes()).toEqual(["set_openrouter_key", "set_onboarding_done"]);
  });

  it("finishes with a model on this computer, leaving Local AI on", async () => {
    const onDone = await open();
    await next();
    await next();
    tick("On this computer");
    await settle();
    press("pretend a model is connected");
    await next();
    await next();
    await finish(onDone);
    // Chat and background work are this computer's alone.
    expect(writes()).toEqual([
      "set_local_ai_enabled",
      "promote_entry",
      "promote_entry",
      "set_onboarding_done",
    ]);
    expect(world.switchOn).toBe(true);
  });

  it("adds a chosen folder only at the end, after the language and encryption", async () => {
    const onDone = await open();
    await next();
    press("Choose a folder");
    await screen.findByText("/home/sam/Notes");
    await next();
    tick("Pick later");
    await next();
    press("Multilingual");
    fireEvent.click(screen.getByRole("switch", { name: "Encrypt your files too" }));
    await next();
    expect(writes()).toEqual([]);
    await finish(onDone);
    expect(writes()).toEqual([
      "set_vault_embedder",
      "set_files_encrypted",
      "add_local_folder",
      "sync_local_folder",
      "set_onboarding_done",
    ]);
  });

  it("offers iCloud Drive where this computer has it, and adds it at the end", async () => {
    world.icloud = { system: "macos", path: "/home/sam/iCloudDrive" };
    const onDone = await open();
    await next();
    press("Add iCloud Drive");
    expect(await screen.findByText("iCloud Drive, added when you finish")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add iCloud Drive" })).toBeNull();
    expect(writes()).toEqual([]);
    await next();
    tick("Pick later");
    await next();
    await next();
    await finish(onDone);
    expect(world.calls.find((c) => c.cmd === "add_local_folder")?.args.path).toBe(
      "/home/sam/iCloudDrive",
    );
  });

  it("says why iCloud Drive isn't offered", async () => {
    world.icloud = { system: "linux", path: null };
    await open();
    await next();
    expect(screen.getByText(/iCloud Drive can’t be read on Linux/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add iCloud Drive" })).toBeNull();
  });

  it("keeps the answers on the way back", async () => {
    await open();
    await next();
    press("Choose a folder");
    await screen.findByText("/home/sam/Notes");
    await next();
    tick("In the cloud");
    fireEvent.change(screen.getByLabelText("OpenRouter"), {
      target: { value: "sk-or-made-up" },
    });
    await next();
    press("Multilingual");
    press("Back");
    expect((screen.getByLabelText("OpenRouter") as HTMLInputElement).value).toBe("sk-or-made-up");
    press("Back");
    expect(screen.getByText("/home/sam/Notes")).toBeTruthy();
    await next();
    await next();
    expect(screen.getByRole("button", { name: "Multilingual" }).getAttribute("aria-pressed")).toBe(
      "true",
    );
  });

  it("applies a look as it is chosen, by press or arrow key, and keeps it", async () => {
    await open();
    pick("Poster");
    expect(document.documentElement.dataset.system).toBe("poster");
    fireEvent.keyDown(screen.getByRole("radio", { name: "Poster" }), { key: "ArrowRight" });
    expect(document.documentElement.dataset.system).toBe("margin");
    expect(document.activeElement).toBe(screen.getByRole("radio", { name: "Margin" }));
    await next();
    press("Back");
    expect(screen.getByRole("radio", { name: "Margin" }).getAttribute("aria-checked")).toBe("true");
    expect(localStorage.getItem("pm:theme:system")).toBe("margin");
  });
});

describe("run setup again", () => {
  const STEPS = 4;

  it.each([
    ["nothing set up", false, false],
    ["a cloud key", true, false],
    ["a model on this computer", false, true],
  ])("with %s, writes nothing walked all the way through", async (_, cloud, local) => {
    world.status.has_cloud_key = cloud;
    world.status.local_configured = local;
    world.switchOn = local;
    const onDone = await open(true);
    for (let i = 1; i < STEPS; i++) await next();
    expect(heading()).toBe("This is your PM");
    press("Done");
    expect(onDone).toHaveBeenCalled();
    expect(writes()).toEqual([]);
  });

  it.each([1, 2, 3, 4])("writes nothing when left at step %i", async (step) => {
    world.status.has_cloud_key = true;
    const onDone = await open(true);
    for (let i = 1; i < step; i++) await next();
    press("Close setup");
    expect(onDone).toHaveBeenCalled();
    expect(writes()).toEqual([]);
  });

  it("ticks what matches today, and a press on a card changes nothing", async () => {
    world.status.has_cloud_key = true;
    await open(true);
    await next();
    await next();
    const on = (name: string) =>
      screen.getByRole("checkbox", { name }).getAttribute("aria-checked") === "true";
    expect(on("In the cloud")).toBe(true);
    tick("On this computer");
    expect([on("In the cloud"), on("On this computer")]).toEqual([true, true]);
    tick("Pick later");
    expect([on("In the cloud"), on("On this computer"), on("Pick later")]).toEqual([
      false,
      false,
      true,
    ]);
    tick("In the cloud");
    expect(on("Pick later")).toBe(false);
    await settle();
    expect(writes()).toEqual([]);
  });

  it("switches Local AI only by the button that says so", async () => {
    await open(true);
    await next();
    await next();
    tick("On this computer");
    await settle();
    expect(writes()).toEqual([]);
    press("Turn on Local AI");
    await settle();
    expect(writes()).toEqual(["set_local_ai_enabled"]);
  });

  it("moves chat and background work only by the button that says so", async () => {
    world.status.has_cloud_key = true;
    world.switchOn = true;
    await open(true);
    await next();
    await next();
    tick("On this computer");
    await settle();
    const use = () => screen.getByRole("button", { name: "Use both" }) as HTMLButtonElement;
    expect(use().disabled).toBe(true);
    press("pretend a model is connected");
    expect(writes()).toEqual([]);
    fireEvent.click(use());
    await settle();
    // Chat asks the cloud first and this computer last; background work the other way round.
    expect(writes()).toEqual(["route_add", "promote_entry"]);
    expect(world.calls.find((c) => c.cmd === "route_add")?.args).toMatchObject({
      role: "chat",
      provider: "local",
      at: null,
    });
    expect(screen.getByText("✓ Chat and background work now use this.")).toBeTruthy();
  });

  it("saves a key only by the button that says so", async () => {
    await open(true);
    await next();
    await next();
    tick("In the cloud");
    fireEvent.change(screen.getByLabelText("OpenRouter"), {
      target: { value: "sk-or-made-up" },
    });
    press("Back");
    await next();
    await next();
    press("Done");
    expect(writes()).toEqual([]);
  });
});

describe("what setup says is set up", () => {
  it("calls the chat model's key a cloud model, not an OpenRouter key", async () => {
    world.status.has_cloud_key = true;
    world.openRouterKey = false;
    await open(true);
    for (let i = 0; i < 3; i++) await next();
    expect(screen.getByText("a cloud model")).toBeTruthy();
    expect(screen.queryByText(/OpenRouter key/)).toBeNull();
  });

  it("does not say chat stays off under Pick later when setup is run again", async () => {
    world.status.has_cloud_key = true;
    await open(true);
    for (let i = 0; i < 2; i++) await next();
    tick("Pick later");
    expect(screen.queryByText(/stay off/)).toBeNull();
    expect(screen.getByText("Leaves your models as they are.")).toBeTruthy();
  });
});

describe("a finish that failed part of the way", () => {
  it("takes the search language back again", async () => {
    world.failOnce = "set_onboarding_done";
    const onDone = await open();
    await next();
    press("Skip for now");
    await settle();
    tick("Pick later");
    await next();
    press("Multilingual");
    await next();
    press("Open PM");
    await settle();
    expect(onDone).not.toHaveBeenCalled();
    press("Back");
    press("English");
    await next();
    press("Open PM");
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(
      world.calls.filter((c) => c.cmd === "set_vault_embedder").map((c) => Object.values(c.args)),
    ).toEqual([["e5"], ["bge"]]);
  });
});

describe("how much there is to set up", () => {
  const chapters = () =>
    within(screen.getByRole("list", { name: "Setup steps" }))
      .getAllByRole("listitem")
      .map((li) => li.textContent);
  /** On with Continue until a question comes, and what was asked on the way. */
  const until = async (title: string) => {
    const asked: (string | null)[] = [heading()];
    for (let i = 0; i < 40 && heading() !== title; i++) {
      await next();
      asked.push(heading());
    }
    expect(heading()).toBe(title);
    return asked;
  };
  const start = async (again: boolean) => {
    render(
      <ThemeProvider>
        <SetupFlow onDone={() => {}} again={again} />
      </ThemeProvider>,
    );
    await settle();
  };
  const said = (level: string) =>
    Number(/(\d+) steps/.exec(screen.getByRole("radio", { name: level }).textContent ?? "")?.[1]);

  it("is asked first, with Quick chosen, and the bar shows what each has", async () => {
    await start(false);
    expect(heading()).toBe("How much should PM ask you?");
    expect(screen.getByRole("radio", { name: "Quick" }).getAttribute("aria-checked")).toBe("true");
    expect(said("Quick")).toBe(5);
    expect(said("Detailed")).toBeGreaterThan(said("Quick"));
    expect(said("Everything")).toBeGreaterThan(said("Detailed"));
    expect(chapters()).toEqual(["Look", "Your things", "AI", "Your vault", "Finish"]);
    pick("Detailed");
    expect(chapters()).toEqual([
      "Look",
      "Your things",
      "AI",
      "Your vault",
      "Assistant",
      "Your day",
      "Safety",
      "Finish",
    ]);
  });

  it.each(["Detailed", "Everything"] as const)(
    "%s: walked through again it writes nothing, and has the steps it said",
    async (how) => {
      await start(true);
      const steps = said(how);
      pick(how);
      await next();
      const asked = await until("This is your PM");
      expect(asked).toHaveLength(steps);
      expect(new Set(asked).size).toBe(steps);
      expect(writes()).toEqual([]);
    },
  );

  it("on a first run, writes the thinking and the vault as they are left, once", async () => {
    const onDone = await open(false, "Detailed");
    await until("What should PM look after?");
    press("Choose a folder");
    await screen.findByText("/home/sam/Notes");
    await until("Where should PM's AI run?");
    expect(writes()).toEqual([]);
    tick("In the cloud");
    fireEvent.change(screen.getByLabelText("OpenRouter"), {
      target: { value: "sk-or-made-up" },
    });
    await next();
    expect(writes()).toEqual(["set_openrouter_key"]);
    await until("How should PM keep your files?");
    expect(screen.queryByRole("button", { name: "Skip the rest" })).toBeNull();
    press("Multilingual");
    await next();
    const all = [
      "set_openrouter_key",
      "set_vault_embedder",
      "add_local_folder",
      "sync_local_folder",
      "set_onboarding_done",
    ];
    expect(writes()).toEqual(all);
    press("Skip the rest");
    await settle();
    expect(heading()).toBe("This is your PM");
    press("Change your vault");
    await settle();
    expect(screen.queryByRole("button", { name: "Multilingual" })).toBeNull();
    expect(screen.getByText(/Multilingual search/)).toBeTruthy();
    press("Finish");
    await settle();
    press("Open PM");
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(writes().filter((w) => w !== "set_onboarding_done")).toEqual(all.slice(0, 4));
  });

  it("stays on the vault when it can't be written, and says why", async () => {
    await open(false, "Detailed");
    await until("Where should PM's AI run?");
    tick("Pick later");
    await next();
    await until("How should PM keep your files?");
    world.failOnce = "set_onboarding_done";
    await next();
    expect(heading()).toBe("How should PM keep your files?");
    expect(screen.getByText(/disk full/)).toBeTruthy();
  });

  it("saves what is still being typed on a screen of Settings, or stays with it", async () => {
    await open(true, "Detailed");
    await next();
    const box = screen.getByLabelText("type in accessibility");
    fireEvent.change(box, { target: { value: "bad" } });
    await next();
    expect(heading()).toBe("How easy should PM be to read?");
    expect(screen.getByText(/not a number/)).toBeTruthy();
    fireEvent.change(box, { target: { value: "15" } });
    await next();
    expect(heading()).toBe("What should PM look after?");
    expect(writes()).toEqual(["save_accessibility"]);
  });

  it("goes where a link in a section leads", async () => {
    await open(true, "Detailed");
    await until("What else should AI help with?");
    press("to AI from ai");
    await settle();
    expect(heading()).toBe("Where should PM's AI run?");
  });

  it("asks about models and the battery when both places are ticked, and nothing of it with none", async () => {
    world.switchOn = true;
    await open(false, "Detailed");
    await until("Where should PM's AI run?");
    tick("In the cloud");
    tick("On this computer");
    await settle();
    fireEvent.change(screen.getByLabelText("OpenRouter"), { target: { value: "sk-or-made-up" } });
    press("pretend a model is connected");
    await next();
    expect(heading()).toBe("Which model does what?");
    expect(writes()).toEqual(["set_openrouter_key", "route_add", "promote_entry"]);
    await next();
    expect(heading()).toBe("What should happen on battery?");
    await next();
    expect(heading()).toBe("What else should AI help with?");
    press("Back");
    await settle();
    press("Back");
    await settle();
    press("Missing a model? Add a key");
    await settle();
    tick("Pick later");
    await next();
    expect(heading()).toBe("How should PM keep your files?");
  });

  it("doesn't ask about the battery on a computer that has none", async () => {
    world.switchOn = true;
    world.hasBattery = false;
    await open(false, "Detailed");
    await until("Where should PM's AI run?");
    tick("In the cloud");
    tick("On this computer");
    await settle();
    fireEvent.change(screen.getByLabelText("OpenRouter"), { target: { value: "sk-or-made-up" } });
    press("pretend a model is connected");
    await next();
    await next();
    expect(heading()).toBe("What else should AI help with?");
  });

  it("goes back to a chapter from the bar, and on from where the last run stopped", async () => {
    await open(true, "Everything");
    press("Safety");
    await settle();
    expect(heading()).toBe("Who may open PM?");
    cleanup();
    await start(true);
    expect(screen.getByText(/You stopped at “Who may open PM\?”/)).toBeTruthy();
    press("Go on from there");
    await settle();
    expect(heading()).toBe("Who may open PM?");
    press("Skip the rest");
    await settle();
    expect(screen.getByRole("button", { name: "Change setup" }).textContent).toMatch(
      /Everything\d+ steps/,
    );
    press("Done");
    cleanup();
    await start(true);
    expect(screen.queryByText(/You stopped at/)).toBeNull();
  });

  it("opens no chapter on a first run before its turn", async () => {
    await open(false, "Detailed");
    expect((screen.getByRole("button", { name: "Safety" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });
});

describe("the projects PM found", () => {
  const project = (name: string, doc_count: number, more = {}) => ({
    name,
    doc_count,
    archived: false,
    governing_milestone: null,
    ...more,
  });
  beforeEach(() => {
    world.projects = [
      project("Garden", 3),
      project("Unsorted", 7),
      project("Spring launch", 14, {
        governing_milestone: { id: 1, label: "Contract signed", due_date: "2031-03-09" },
      }),
      project("Old flat", 2, { archived: true }),
    ];
  });

  it("are shown when setup is run again, and nothing there writes", async () => {
    await open(true);
    await next();
    await next();
    expect(heading()).toBe("What has PM found?");
    const names = screen.getAllByRole("listitem").map((li) => li.textContent);
    expect(names.filter((n) => n?.includes("files"))).toEqual([
      "Spring launchNext: Contract signed, 09-03-203114 files",
      "Garden3 files",
    ]);
    expect(screen.getByText(/7 files are not in a project yet/)).toBeTruthy();
    expect(screen.getByText(/1 more is in Focus/)).toBeTruthy();
    expect(writes()).toEqual([]);
  });

  it("are shown on a first run over a vault that already has some", async () => {
    await open();
    await next();
    press("Skip for now");
    await settle();
    expect(heading()).toBe("What has PM found?");
  });

  it("have no page on a first run with an empty vault", async () => {
    world.projects = [];
    await open();
    await next();
    press("Skip for now");
    await settle();
    expect(heading()).toBe("Where should PM's AI run?");
  });
});

describe("a first set-up that was left on the way", () => {
  /** PM is closed and opened again, over what the vault holds. */
  const reopen = async () => {
    cleanup();
    world.calls = [];
    const onDone = vi.fn();
    render(
      <ThemeProvider>
        <SetupFlow
          onDone={onDone}
          from={{
            ...world.status,
            background_has_cloud_key: world.status.has_cloud_key,
            setup_left: world.left,
          }}
        />
      </ThemeProvider>,
    );
    await settle();
    return onDone;
  };
  const until = async (title: string) => {
    for (let i = 0; i < 40 && heading() !== title; i++) await next();
    expect(heading()).toBe(title);
  };

  it("goes on at the same page with the folders chosen, and forgets it at the end", async () => {
    await open(false, "Detailed");
    await until("What should PM look after?");
    press("Choose a folder");
    await screen.findByText("/home/sam/Notes");
    await until("Where should PM's AI run?");
    tick("In the cloud");
    fireEvent.change(screen.getByLabelText("OpenRouter"), { target: { value: "sk-or-made-up" } });
    await next();
    expect(heading()).toBe("Which model does what?");
    expect(JSON.stringify(world.left)).not.toContain("sk-or-made-up");
    world.status.has_cloud_key = true;

    const onDone = await reopen();
    expect(heading()).toBe("Which model does what?");
    await until("How should PM keep your files?");
    await next();
    expect(writes()).toEqual(["add_local_folder", "sync_local_folder", "set_onboarding_done"]);
    expect(world.left?.vault_written).toBe(true);
    press("Skip the rest");
    await settle();
    press("Open PM");
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(world.left).toBeNull();
  });

  it("never asks the search language again, or changes it, once PM reads", async () => {
    world.left = {
      level: "detailed",
      step: "day",
      places: { cloud: false, local: false, later: true },
      placed: "",
      local_ai_here: false,
      folders: [],
      vault_written: true,
    };
    const language = vi.spyOn(navigator, "language", "get").mockReturnValue("de-DE");
    const onDone = await reopen();
    expect(heading()).toBe("How should PM show your day?");
    press("Skip the rest");
    await settle();
    press("Open PM");
    await waitFor(() => expect(onDone).toHaveBeenCalled());
    expect(writes()).toEqual(["set_onboarding_done"]);
    language.mockRestore();
  });

  it("asks where the AI runs again when a key was typed and not saved", async () => {
    await open();
    await until("What should PM look after?");
    press("Skip for now");
    await settle();
    tick("In the cloud");
    fireEvent.change(screen.getByLabelText("OpenRouter"), { target: { value: "sk-or-made-up" } });
    await next();
    await next();
    expect(heading()).toBe("This is your PM");
    await reopen();
    expect(heading()).toBe("Where should PM's AI run?");
    press("Back");
    await settle();
    expect(heading()).toBe("What should PM look after?");
  });

  it("isn't kept when setup is run again from Settings", async () => {
    await open(true, "Detailed");
    await next();
    expect(world.calls.some((c) => c.cmd === "set_setup_left")).toBe(false);
  });

  it("stays when the end can't be written", async () => {
    await open();
    await until("What should PM look after?");
    press("Skip for now");
    await settle();
    tick("Pick later");
    await next();
    await next();
    world.failOnce = "set_onboarding_done";
    press("Open PM");
    await screen.findByText(/disk full/);
    expect(world.left?.step).toBe("done");
  });
});
