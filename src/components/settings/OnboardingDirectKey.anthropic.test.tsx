// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The first-run wizard's "Your own key" block with two providers. Each company the app
// knows has a row; a key saved when there is no OpenRouter key takes both roles for that provider; a second
// provider saved afterwards never takes a role that has already left OpenRouter; and the models line
// names Sonnet and Haiku, never Fable.

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  setDirectOptIn: vi.fn(),
  saveDirectKey: vi.fn(),
  recheckDirectKey: vi.fn(),
  clearDirectKey: vi.fn(),
  setDirectDataSharing: vi.fn(),
  routeStatus: vi.fn(),
  routeAdd: vi.fn(),
  routeRemove: vi.fn(),
}));

vi.mock("../../lib/ipc", () => ({
  setDirectOptIn: (...a: unknown[]) => m.setDirectOptIn(...a),
  saveDirectKey: (...a: unknown[]) => m.saveDirectKey(...a),
  recheckDirectKey: (...a: unknown[]) => m.recheckDirectKey(...a),
  clearDirectKey: (...a: unknown[]) => m.clearDirectKey(...a),
  setDirectDataSharing: (...a: unknown[]) => m.setDirectDataSharing(...a),
  // The lists the wizard edits (`routeSteps`): read, add a row, take a row out.
  routeStatus: () => m.routeStatus(),
  routeAdd: (...a: unknown[]) => m.routeAdd(...a),
  routeRemove: (...a: unknown[]) => m.routeRemove(...a),
  onRouteChanged: () => Promise.resolve(() => {}),
}));
vi.mock("../../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({ system: "daybook", mode: "dark", accent: "ink", depth: "standard" }),
}));

import { anthropicView, openaiView, stateWith } from "../../lib/directProvidersFixture";
import { localRow, orRow, routeView } from "../../lib/routeFixture";
import type { RouteRow } from "../../lib/types";
import type { DirectProvidersState } from "../../lib/types";
import { OnboardingDirectKey } from "./OnboardingDirectKey";

const next: { current: DirectProvidersState | null } = { current: null };

function Harness({ initial, hasOr }: { initial: DirectProvidersState; hasOr: boolean }) {
  const [state, setState] = useState(initial);
  const dp = {
    state,
    error: null,
    reload: async () => {
      const n = next.current ?? state;
      setState(n);
      return n;
    },
  };
  return <OnboardingDirectKey dp={dp} hasOpenRouterKey={hasOr} onError={() => {}} />;
}

/** Two lists that behave like the real ones: an add puts the row at the place asked, a remove takes
 *  the row out, and the read answers what is there now. */
const lists: { chat: RouteRow[]; background: RouteRow[] } = { chat: [], background: [] };
const keys = (role: "chat" | "background") => lists[role].map((r) => r.key);

const FAKE = "sk-ant-api03-test-key-not-real-0123456789";
const OK = { outcome: "ok", saved: true, listed: [], listed_total: 15 };

beforeEach(() => {
  next.current = null;
  m.saveDirectKey.mockResolvedValue(OK);
  lists.chat = [orRow("a/chat")];
  lists.background = [localRow(), orRow("a/bg")];
  m.routeStatus.mockImplementation(async () => ({
    chat: routeView([...lists.chat]),
    background: routeView([...lists.background]),
  }));
  m.routeAdd.mockImplementation(
    async (role: "chat" | "background", provider: string, model: string, _e: null, at: number) => {
      lists[role].splice(at ?? lists[role].length, 0, {
        ...orRow(model),
        provider: provider as RouteRow["provider"],
        key: `${provider}:${model}`,
      });
      return { route: routeView([]), materialised: true, unused_saved: 0 };
    },
  );
  m.routeRemove.mockImplementation(async (role: "chat" | "background", at: number) => {
    lists[role].splice(at, 1);
    return { route: routeView([]), materialised: false, unused_saved: 0 };
  });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("the wizard with Anthropic", () => {
  it("names each company, what its key is for, and turns nothing on by itself", () => {
    render(
      <Harness
        initial={stateWith([openaiView({ opted_in: false }), anthropicView({ opted_in: false })])}
        hasOr={false}
      />,
    );
    const rows = screen.getAllByRole("switch");
    expect(rows.map((r) => r.getAttribute("aria-checked"))).toEqual(["false", "false"]);
    expect(screen.getByRole("switch", { name: "Anthropic" })).toBe(rows[0]);
    expect(screen.getByRole("switch", { name: "OpenAI" })).toBe(rows[1]);
    expect(screen.getByText("For Claude")).toBeTruthy();
  });

  it("points both roles at Anthropic when its key is saved first and OpenRouter has no key", async () => {
    const before = stateWith([
      openaiView({ opted_in: false }),
      anthropicView({ key: "absent", key_check: null }),
    ]);
    next.current = stateWith([openaiView({ opted_in: false }), anthropicView()]);
    render(<Harness initial={before} hasOr={false} />);
    fireEvent.change(screen.getByLabelText("Anthropic API key"), { target: { value: FAKE } });
    fireEvent.submit(screen.getByLabelText("Anthropic API key").closest("form")!);
    // Both roles end on Anthropic's own model for the role through list edits: the OpenRouter row
    // is replaced where it stood, and a local row the person already had keeps its place.
    await waitFor(() => expect(keys("chat")).toEqual(["anthropic:anthropic/claude-sonnet-5-5"]));
    await waitFor(() =>
      expect(keys("background")).toEqual(["local", expect.stringMatching(/^anthropic:/)]),
    );
    expect(m.routeAdd).toHaveBeenCalledTimes(2);
  });

  it("changes nothing for a person with an OpenRouter key: the lists stay as they are", async () => {
    const before = stateWith([anthropicView({ key: "absent", key_check: null })]);
    next.current = stateWith([anthropicView()]);
    render(<Harness initial={before} hasOr />);
    fireEvent.change(screen.getByLabelText("Anthropic API key"), { target: { value: FAKE } });
    fireEvent.submit(screen.getByLabelText("Anthropic API key").closest("form")!);
    await screen.findAllByText("✓ Saved to your keychain.");
    await new Promise((r) => setTimeout(r, 20));
    expect(m.routeAdd).not.toHaveBeenCalled();
    expect(m.routeRemove).not.toHaveBeenCalled();
  });

  it("does not take a role that already left OpenRouter for OpenAI", async () => {
    // OpenAI was saved first and holds both roles; Anthropic is saved second.
    const before = stateWith([openaiView(), anthropicView({ key: "absent", key_check: null })], {
      chat: "openai",
      background: "openai",
    });
    next.current = stateWith([openaiView(), anthropicView()], {
      chat: "openai",
      background: "openai",
    });
    render(<Harness initial={before} hasOr={false} />);
    fireEvent.change(screen.getByLabelText("Anthropic API key"), { target: { value: FAKE } });
    fireEvent.submit(screen.getByLabelText("Anthropic API key").closest("form")!);
    // adopt() has run once the wizard says the key is saved; it found no role on OpenRouter to take.
    await screen.findAllByText("✓ Saved to your keychain.");
    await new Promise((r) => setTimeout(r, 20));
    expect(m.saveDirectKey).toHaveBeenCalledTimes(1);
    expect(m.routeAdd).not.toHaveBeenCalled();
    expect(m.routeRemove).not.toHaveBeenCalled();
  });

  it("says Sonnet and Haiku will answer, and never names Fable", async () => {
    const state = stateWith([anthropicView()], { chat: "anthropic", background: "anthropic" });
    render(<Harness initial={state} hasOr={false} />);
    expect(
      screen.getByText(
        "PM will use Claude Sonnet 5.5 for chat and Claude Haiku 5.5 for background work. You can change that later in Settings > AI & Models.",
      ),
    ).toBeTruthy();
  });
});
