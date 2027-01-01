// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Settings' rail carries the same quiet dot as the sidebar's Settings row when a contacts account
// (Google's or Apple's) signed PM out (spec 7.2): on the Connectors entry, never a count, gone when
// nothing is signed out, and giving way to the Sheets nudge so the entry never carries two.

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const waiting = vi.hoisted(() => vi.fn(async (): Promise<unknown[]> => []));
vi.mock("../lib/ipc", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  modsSafetyStatus: async () => (await import("./mods/modFixtures")).safety(),
  onModsNotice: () => Promise.resolve(() => {}),
  onModsChanged: () => Promise.resolve(() => {}),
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
  assistantWaiting: () => waiting(),
  onAssistantChanged: () => Promise.resolve(() => {}),
  languageOptions: () => Promise.reject(new Error("not in this test")),
  vaultStatus: () => Promise.resolve({ mode: "device" }),
}));
vi.mock("./settings/AiModelsSettings", () => ({ AiModelsSettings: () => <p>AI tab</p> }));
vi.mock("./settings/LookSettings", () => ({ LookSettings: () => <p>Look tab</p> }));
vi.mock("./settings/GeneralSettings", () => ({ GeneralSettings: () => <p>General tab</p> }));
vi.mock("./ModelListEditor", () => ({ ModelListEditor: () => null }));
vi.mock("./SignInStrip", () => ({ SignInStrip: () => null }));
vi.mock("../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({ system: "daybook", mode: "dark", accent: "ink", depth: "standard" }),
}));

import { SettingsView } from "./SettingsView";

beforeEach(() => {
  if (!("ResizeObserver" in globalThis)) {
    (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
  if (!Element.prototype.scrollTo) Element.prototype.scrollTo = () => {};
});
afterEach(cleanup);

const dot = () => screen.queryByRole("status", { name: "A contacts account needs reconnecting" });

describe("the Connectors entry's dot for Contacts", () => {
  it("shows when a contacts account (Google's or Apple's) signed PM out", async () => {
    render(<SettingsView onClose={() => {}} onRunSetup={() => {}} contactsNudge />);
    await screen.findByText("General tab");
    expect(dot()).toBeTruthy();
    // It sits on the Connectors entry of the rail.
    expect(dot()?.closest("button")?.textContent).toContain("Connectors");
  });

  it("is not there otherwise", async () => {
    render(<SettingsView onClose={() => {}} onRunSetup={() => {}} contactsNudge={false} />);
    await screen.findByText("General tab");
    expect(dot()).toBeNull();
  });

  it("gives way to the Sheets nudge, so the entry never carries two", async () => {
    render(<SettingsView onClose={() => {}} onRunSetup={() => {}} contactsNudge sheetsNudge />);
    await screen.findByText("General tab");
    expect(dot()).toBeNull();
    expect(screen.getByRole("status", { name: /reconnecting to index Sheets/ })).toBeTruthy();
  });
});

describe("the Assistant entry's dot", () => {
  it("shows while a suggestion of another app waits for a yes", async () => {
    waiting.mockResolvedValueOnce([{ origin: { from: "app" } }]);
    render(<SettingsView onClose={() => {}} onRunSetup={() => {}} />);
    const mark = await screen.findByRole("status", { name: /suggestion is waiting/ });
    expect(mark.closest("button")?.textContent).toContain("Assistant");
  });
});
