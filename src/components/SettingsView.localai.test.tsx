// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Settings and the Local AI switch (D7): what is about a local model is part of AI & Models, which
// stays whether the switch is on or off. (Setup's half is in onboarding/SetupFlow.localai.test.tsx.)

import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { localRow, orRow, routeView } from "../lib/routeFixture";
import type { LocalAiSwitch } from "../lib/types";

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
vi.mock("../lib/ipc", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getLocalAiSwitch: () => getLocalAiSwitch(),
  setLocalAiSwitch: (on: boolean) => {
    calls.push(`setLocalAiSwitch(${on})`);
    return setLocalAiSwitch(on);
  },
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
  setIndexingSpeed: ok("setIndexingSpeed"),
  setVaultEmbedder: ok("setVaultEmbedder"),
}));

// The tabs' own contents have their own tests; here they only need to say which one is showing.
vi.mock("./settings/AiModelsSettings", () => ({ AiModelsSettings: () => <p>AI & Models tab</p> }));
vi.mock("./settings/GeneralSettings", () => ({ GeneralSettings: () => <p>General tab</p> }));
vi.mock("./settings/RoleRoute", () => ({ RoleRoute: () => null }));
vi.mock("./SignInStrip", () => ({ SignInStrip: () => null }));
vi.mock("../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({ system: "daybook", mode: "dark", accent: "ink", depth: "standard" }),
}));

import { SettingsView } from "./SettingsView";
import { announceLocalAiSwitch } from "../lib/localAiSwitch";

const sw = (on: boolean): LocalAiSwitch => ({
  on,
  chat_needs_model: false,
  background_needs_model: false,
  server_saved: false,
});

beforeEach(() => {
  // jsdom has no layout, and parts of the page watch their own size.
  if (!("ResizeObserver" in globalThis)) {
    (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
  // Nor scrolling: a tab change scrolls the pane back to its top.
  if (!Element.prototype.scrollTo) Element.prototype.scrollTo = () => {};
  calls.length = 0;
  getLocalAiSwitch.mockReset();
  setLocalAiSwitch.mockReset();
});
afterEach(cleanup);

const railItem = (name: string) =>
  screen.queryAllByRole("button").find((b) => b.textContent?.trim() === name) ?? null;

describe("Settings and the Local AI switch", () => {
  it("has one page for AI, whether the switch is on or off, and keeps the reader on it", async () => {
    getLocalAiSwitch.mockResolvedValue(sw(true));
    render(<SettingsView onClose={() => {}} onRunSetup={() => {}} initialTab="ai" />);
    await waitFor(() => expect(getLocalAiSwitch).toHaveBeenCalled());
    expect(screen.getByText("AI & Models tab")).toBeTruthy();
    expect(railItem("Local AI")).toBeNull();

    act(() => announceLocalAiSwitch(sw(false)));
    expect(screen.getByText("AI & Models tab")).toBeTruthy();
    expect(railItem("AI & Models")?.getAttribute("aria-current")).toBe("page");
  });

  it("puts the better-fit dot on AI & Models", async () => {
    getLocalAiSwitch.mockResolvedValue(sw(true));
    render(<SettingsView onClose={() => {}} onRunSetup={() => {}} betterFit />);
    const dot = await screen.findByLabelText("A better-fitting local model is available");
    expect(dot.closest("button")?.textContent).toContain("AI & Models");
  });
});
