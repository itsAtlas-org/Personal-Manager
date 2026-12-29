// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The wizard's lists, end to end with the REAL list editor (OnboardingModels.test.tsx stubs it): a
// press on a row's Remove is a list command, its answer is drawn at once, and the other role's list
// is left alone. A wiring regression (the edit's answer not reaching the page) fails here.

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { orRow } from "../../lib/routeFixture";
import type { RoleName, RouteRow } from "../../lib/types";

const be = vi.hoisted(() => ({
  chat: [] as unknown[],
  background: [] as unknown[],
  removed: [] as string[],
}));

vi.mock("../../lib/ipc", () => ({
  getSettings: () => Promise.resolve({ chat_models: ["a/one"], background_models: ["a/bg"] }),
  getLocalAiSwitch: () =>
    Promise.resolve({
      on: false,
      chat_needs_model: false,
      background_needs_model: false,
      server_saved: false,
    }),
  getLocalLlmConfig: () => Promise.resolve({ chat_model: null, background_model: null }),
  routeStatus: () =>
    Promise.resolve({
      chat: { entries: [...be.chat], derived: false },
      background: { entries: [...be.background], derived: false },
    }),
  onRouteChanged: () => Promise.resolve(() => {}),
  routeRemove: (role: RoleName, index: number, key: string) => {
    be.removed.push(`${role} ${index} ${key}`);
    (be[role] as RouteRow[]).splice(index, 1);
    return Promise.resolve({
      route: { entries: [...be[role]], derived: false },
      materialised: false,
      unused_saved: 0,
    });
  },
  routeAdd: vi.fn(),
  routeMove: vi.fn(),
  routeSetEffort: vi.fn(),
  routeReset: vi.fn(),
  routeTryAgain: vi.fn(),
  listModels: () => Promise.resolve([]),
}));
vi.mock("./OnboardingDirectKey", () => ({ OnboardingDirectKey: () => null }));
vi.mock("../../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({ system: "daybook", mode: "dark", accent: "ink", depth: "standard" }),
}));

import { OnboardingModels } from "./OnboardingModels";

beforeEach(() => {
  be.chat = [orRow("a/one"), orRow("a/two")];
  be.background = [orRow("a/bg"), orRow("a/bg-two")];
  be.removed.length = 0;
});
afterEach(cleanup);

describe("the wizard's lists, with the real editor", () => {
  it("draws both roles' lists, and Remove writes one list command and redraws that list only", async () => {
    const reload = vi.fn(async () => null);
    render(
      <OnboardingModels
        dp={{ state: null, error: null, reload }}
        openRouterKey
        onError={() => {}}
      />,
    );
    // The first role's Remove buttons (names repeat per role: "Remove a/one" is the chat row).
    const removeOne = await screen.findByRole("button", { name: "Remove a/one" });
    expect(screen.getByRole("button", { name: "Remove a/bg" })).toBeTruthy();
    fireEvent.click(removeOne);
    await waitFor(() => expect(screen.queryByRole("button", { name: "Remove a/one" })).toBeNull());
    expect(be.removed).toEqual(["chat 0 openrouter:a/one"]);
    // Chat's list redrew from the command's own answer; background's rows are all still there.
    expect(screen.getByRole("button", { name: "Remove a/bg-two" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Remove a/bg" })).toBeTruthy();
    // The own-key block's data was re-read after the edit.
    expect(reload).toHaveBeenCalled();
  });
});
