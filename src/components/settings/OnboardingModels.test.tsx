// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The first-run wizard's models are the AI & Models lists, one per role, with no editor of its own:
// the same ordered list the settings tab shows, then "Your own key (optional)" with the model each
// role has on OpenRouter today for the backup box to add. The wiring between them is what is pinned
// here: which list and facts each role gets, and what an edit and a row's health do to the page.

import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { orRow, routeView } from "../../lib/routeFixture";
import type { LocalFacts } from "../../lib/roleRoute";
import type { RoleName, RouteView } from "../../lib/types";

type RoleProps = {
  role: RoleName;
  helpId: string;
  route: RouteView | null;
  openRouterKey: boolean;
  local: LocalFacts;
  failed: boolean;
  onRoute: (role: RoleName, route: RouteView) => void;
  onChanged: () => void;
  onError: (message: string | null) => void;
};

const seen = vi.hoisted(() => ({
  props: {} as Record<string, unknown>,
  models: [] as unknown[],
  statusCalls: 0,
  switchOn: false,
}));

vi.mock("../../lib/ipc", () => ({
  getSettings: () =>
    Promise.resolve({
      chat_models: ["a/chat", "a/chat-two"],
      background_models: ["a/bg"],
    }),
  getLocalAiSwitch: () =>
    Promise.resolve({
      on: seen.switchOn,
      chat_needs_model: false,
      background_needs_model: false,
      server_saved: false,
    }),
  getLocalLlmConfig: () =>
    Promise.resolve({
      chat_model: " qwen3:8b ",
      background_model: null,
      base_url: "http://192.168.1.20:11434",
      server_elsewhere: true,
    }),
  routeStatus: () => {
    seen.statusCalls += 1;
    return Promise.resolve({
      chat: { entries: [orRow("a/chat")], derived: false },
      background: { entries: [orRow("a/bg")], derived: false },
    });
  },
  onRouteChanged: () => Promise.resolve(() => {}),
}));
vi.mock("./RoleRoute", () => ({
  RoleRoute: (p: RoleProps) => {
    seen.props[p.role] = p;
    return <p>{`list for ${p.role}`}</p>;
  },
}));
vi.mock("./OnboardingDirectKey", () => ({
  OnboardingDirectKey: (p: { openRouterModels: unknown }) => {
    seen.models.push(p.openRouterModels);
    return <p>own key block</p>;
  },
}));

import { OnboardingModels } from "./OnboardingModels";

const props = (role: RoleName) => seen.props[role] as RoleProps;
const dpWith = (reload = async () => null) => ({ state: null, error: null, reload });

beforeEach(() => {
  seen.switchOn = false;
  seen.statusCalls = 0;
});
afterEach(() => {
  cleanup();
  seen.props = {};
  seen.models.length = 0;
});

describe("the wizard's models", () => {
  it("shows the list for each role, not an editor of its own", async () => {
    render(<OnboardingModels dp={dpWith()} openRouterKey onError={() => {}} />);
    await screen.findByText("list for chat");
    expect(screen.getByText("list for background")).toBeTruthy();
    expect(screen.getByText("own key block")).toBeTruthy();
    expect(props("chat").helpId).toBe("settings-chat-models");
    expect(props("background").helpId).toBe("settings-background-models");
  });

  it("hands the backup box the first model each role has on OpenRouter today", async () => {
    render(<OnboardingModels dp={dpWith()} openRouterKey={false} onError={() => {}} />);
    await waitFor(() => expect(seen.models).toContainEqual({ chat: "a/chat", background: "a/bg" }));
  });

  it("gives each role ITS list and the OpenRouter key it was handed", async () => {
    render(<OnboardingModels dp={dpWith()} openRouterKey={false} onError={() => {}} />);
    await waitFor(() => expect(props("chat").route).not.toBeNull());
    expect(props("chat").route?.entries.map((e) => e.model)).toEqual(["a/chat"]);
    expect(props("background").route?.entries.map((e) => e.model)).toEqual(["a/bg"]);
    expect(props("chat").openRouterKey).toBe(false);
    expect(props("background").openRouterKey).toBe(false);
    expect(props("chat").failed).toBe(false);
  });

  it("words 'This computer' for the setup, with the model and server it really has", async () => {
    // Off: the setup says where to turn it on (its own choice above the lists), not a switch it lacks.
    render(<OnboardingModels dp={dpWith()} openRouterKey onError={() => {}} />);
    await waitFor(() => expect(props("chat")).toBeTruthy());
    expect(props("chat").local.on).toBe(false);
    expect(props("chat").local.where?.off).toMatch(/On this device above/);
    expect(props("chat").local.where?.off).not.toMatch(/just below/);
    cleanup();
    // On: each role's own chosen model, and that the server is another machine.
    seen.switchOn = true;
    render(<OnboardingModels dp={dpWith()} openRouterKey onError={() => {}} />);
    await waitFor(() => expect(props("chat").local.model).toBe("qwen3:8b"));
    expect(props("chat").local).toMatchObject({ on: true, elsewhere: true });
    expect(props("background").local).toMatchObject({ on: true, model: null, elsewhere: true });
    expect(props("background").local.where?.noModel).toMatch(/On this device above/);
  });

  it("an edit shows the list at once and re-reads the own-key block; a health change re-reads the lists", async () => {
    const reload = vi.fn(async () => null);
    render(<OnboardingModels dp={dpWith(reload)} openRouterKey onError={() => {}} />);
    await waitFor(() => expect(props("chat").route).not.toBeNull());
    const before = reload.mock.calls.length;
    const after = routeView([orRow("a/chat"), orRow("a/new")]);
    act(() => props("chat").onRoute("chat", after));
    await waitFor(() => expect(props("chat").route).toBe(after));
    expect(reload.mock.calls.length).toBe(before + 1);
    // The other role's list was not touched.
    expect(props("background").route?.entries.map((e) => e.model)).toEqual(["a/bg"]);
    const reads = seen.statusCalls;
    await act(async () => props("chat").onChanged());
    expect(seen.statusCalls).toBe(reads + 1);
  });
});
