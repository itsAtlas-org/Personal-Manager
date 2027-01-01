// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Setup and the Local AI switch (D7): ticking "On this computer" is what turns it on for a brand-new
// user, and finishing with the cloud instead turns it back off.

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { localRow, orRow, routeView } from "../../lib/routeFixture";
import type { LocalAiSwitch } from "../../lib/types";

const getLocalAiSwitch = vi.fn();
const setLocalAiSwitch = vi.fn();
// Hoisted with the mock, which runs `ok` while building the module.
const { calls, ok } = vi.hoisted(() => {
  const calls: string[] = [];
  const ok =
    (name: string) =>
    (...args: unknown[]) => {
      calls.push(`${name}(${args.map((a) => JSON.stringify(a)).join(",")})`);
      return Promise.resolve();
    };
  return { calls, ok };
});

// Spread over the real module: some of the tabs SettingsView imports bind IPC wrappers at import
// time, and none of those is called by what these tests render.
vi.mock("../../lib/ipc", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getLocalAiSwitch: () => getLocalAiSwitch(),
  setLocalAiSwitch: (on: boolean) => {
    calls.push(`setLocalAiSwitch(${on})`);
    return setLocalAiSwitch(on);
  },
  // Onboarding's local choice is list edits now: this computer's row comes out (or goes in) of each
  // role's list through the same commands the AI & Models buttons use.
  routeStatus: () =>
    Promise.resolve({
      chat: routeView([localRow(), orRow("a/chat")]),
      background: routeView([localRow(), orRow("a/bg")]),
    }),
  routeRemove: ok("routeRemove"),
  routeReset: ok("routeReset"),
  promoteEntry: ok("promoteEntry"),
  onRouteChanged: () => Promise.resolve(() => {}),
  hasOpenRouterKey: () => Promise.resolve(false),
  getSettings: () =>
    Promise.resolve({
      chat_models: [],
      background_models: [],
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
  vaultStatus: () => Promise.resolve({ mode: "device" }),
  setTimeZone: ok("setTimeZone"),
  setOpenRouterKey: ok("setOpenRouterKey"),
  setOnboardingDone: ok("setOnboardingDone"),
  setSetupLeft: () => Promise.resolve(),
  setIndexingSpeed: ok("setIndexingSpeed"),
  setVaultEmbedder: ok("setVaultEmbedder"),
  aiProviderStatus: () => Promise.reject(new Error("first run")),
  listLocalFolders: () => Promise.resolve([]),
  listIcsFeeds: () => Promise.resolve([]),
}));

vi.mock("./LocalGuide", () => ({ LocalGuide: () => <p>Connect your local server</p> }));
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

import { SetupFlow } from "./SetupFlow";

const sw = (on: boolean): LocalAiSwitch => ({
  on,
  chat_needs_model: false,
  background_needs_model: false,
  server_saved: false,
});

beforeEach(() => {
  calls.length = 0;
  getLocalAiSwitch.mockReset();
  setLocalAiSwitch.mockReset();
});
afterEach(cleanup);

const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const tick = (name: string) => fireEvent.click(screen.getByRole("checkbox", { name }));
/** Opens setup and goes to "Where should PM's AI run?". */
async function toThinking(onDone: () => void = () => {}) {
  render(<SetupFlow onDone={onDone} />);
  press("Continue");
  press("Continue");
  press("Continue");
  await act(async () => {});
}

describe("setup's choice of where the AI runs", () => {
  it("switches Local AI on before the local pane mounts", async () => {
    getLocalAiSwitch.mockResolvedValue(sw(false));
    setLocalAiSwitch.mockResolvedValue(sw(true));
    await toThinking();
    await waitFor(() => expect(getLocalAiSwitch).toHaveBeenCalled());
    tick("On this computer");
    await waitFor(() => expect(screen.getByText("Connect your local server")).toBeTruthy());
    expect(calls).toContain("setLocalAiSwitch(true)");
  });

  it("finishing with the cloud after trying local hands both roles to the cloud, then switches off", async () => {
    getLocalAiSwitch.mockResolvedValue(sw(false));
    setLocalAiSwitch.mockImplementation((on: boolean) => Promise.resolve(sw(on)));
    const onClose = vi.fn();
    await toThinking(onClose);
    await waitFor(() => expect(getLocalAiSwitch).toHaveBeenCalled());
    tick("On this computer");
    await waitFor(() => expect(screen.getByText("Connect your local server")).toBeTruthy());

    tick("On this computer");
    tick("In the cloud");
    fireEvent.change(screen.getByLabelText("OpenRouter"), { target: { value: "sk-or-x" } });
    press("Continue");
    press("Continue");
    press("Open PM");
    await waitFor(() => expect(onClose).toHaveBeenCalled());

    const routeChat = calls.indexOf('routeRemove("chat",0,"local")');
    const routeBg = calls.indexOf('routeRemove("background",0,"local")');
    const off = calls.indexOf("setLocalAiSwitch(false)");
    expect(routeChat).toBeGreaterThan(-1);
    expect(routeBg).toBeGreaterThan(-1);
    // Routing first, while the switch is still on; off then empties the local models.
    expect(off).toBeGreaterThan(Math.max(routeChat, routeBg));
  });

  it("keeps it on for a model that is still to come, and hands the jobs to the cloud meanwhile", async () => {
    getLocalAiSwitch.mockResolvedValue(sw(false));
    setLocalAiSwitch.mockImplementation((on: boolean) => Promise.resolve(sw(on)));
    const onClose = vi.fn();
    await toThinking(onClose);
    await waitFor(() => expect(getLocalAiSwitch).toHaveBeenCalled());
    tick("In the cloud");
    fireEvent.change(screen.getByLabelText("OpenRouter"), { target: { value: "sk-or-x" } });
    tick("On this computer");
    await waitFor(() => expect(screen.getByText("Connect your local server")).toBeTruthy());
    press("Continue");
    press("Continue");
    press("Open PM");
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(calls).toContain('routeRemove("chat",0,"local")');
    expect(calls).not.toContain("setLocalAiSwitch(false)");
  });

  it("leaves an existing local user's switch alone", async () => {
    getLocalAiSwitch.mockResolvedValue(sw(true));
    const onClose = vi.fn();
    await toThinking(onClose);
    await waitFor(() => expect(getLocalAiSwitch).toHaveBeenCalled());
    tick("On this computer");
    await waitFor(() => expect(screen.getByText("Connect your local server")).toBeTruthy());
    tick("Pick later");
    press("Continue");
    press("Continue");
    press("Open PM");
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(calls.filter((c) => c.startsWith("setLocalAiSwitch"))).toEqual([]);
    expect(calls.filter((c) => c.startsWith("route") || c.startsWith("promoteEntry"))).toEqual([]);
  });
});
