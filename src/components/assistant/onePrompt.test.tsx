// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// One way to ask before PM changes what it stores (#1713, INVARIANTS.md I-58): the same change looks and works the
// same under the Focus box, in Teach and in a chat, and no other file of the page can say yes to one.

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AssistantEntry } from "../../lib/types";

const entry: AssistantEntry = {
  id: 7,
  batch: 7,
  origin: { from: "chat", conversation: 5, message: null },
  said: "",
  small: false,
  state: "proposed",
  change: {
    kind: "add_memory",
    value: "No meetings on Fridays",
    project: "Garden",
    condition: null,
    ends_on: null,
  },
  about: "No meetings on Fridays",
  project: "Garden",
  fields: [{ name: "project", from: null, to: "Garden" }],
  becomes: { value: "No meetings on Fridays", project: "Garden" },
  reason: "",
  by_model: true,
  based_on: [],
  since: [],
  at: "2027-01-01T10:00:00.000Z",
  undone_at: null,
  carrier: null,
};
const draft = { scope: "project", project_name: "Garden", value: "No meetings on Fridays" };

const decide = vi.fn<(ids: number[], yes: boolean) => Promise<{ result: "done"; id: number }[]>>(
  async (ids) => ids.map((id) => ({ result: "done", id })),
);
vi.mock("../../lib/ipc", () => {
  const known: Record<string, unknown> = {
    assistantWaiting: async () => [entry],
    decideAssistantChanges: (ids: number[], yes: boolean) => decide(ids, yes),
    routeFocusInput: async () => ({ kind: "prefer", draft }),
    askAboutFocusLine: async () => ({
      result: "proposed",
      proposed: { entries: [entry], dropped: 0, offer: false },
    }),
    focusTalk: async () => ({ exchanges: [], running: null, lookups: [] }),
  };
  return new Proxy(known, {
    has: () => true,
    get(target, prop: string) {
      if (prop === "then") return undefined;
      target[prop] ??= /^on[A-Z]/.test(prop) ? async () => () => {} : async () => [];
      return target[prop];
    },
  });
});

vi.mock("../../lib/capabilities", () => ({
  useDevMode: () => ({ devMode: false, setDevMode: () => {} }),
  isDevBuild: false,
}));

import { ChatView } from "../ChatView";
import { FocusBox } from "../FocusBox";
import { TeachPreferences } from "../TeachPreferences";
import { ThemeProvider } from "../../theme";

const PLACES: Record<string, { at: ReactNode; go?: () => Promise<void> }> = {
  Focus: {
    at: <FocusBox onAsk={() => {}} onOpenProject={() => {}} onResolved={() => {}} />,
    go: async () => {
      const line = screen.getByRole("textbox");
      fireEvent.change(line, { target: { value: "no meetings on fridays for the garden" } });
      await act(async () => fireEvent.keyDown(line, { key: "Enter" }));
    },
  },
  Teach: { at: <TeachPreferences projects={[]} /> },
  "a chat": { at: <ChatView conversationId={5} messages={[]} streaming={null} /> },
};

beforeEach(() => {
  decide.mockClear();
  Element.prototype.scrollIntoView = () => {};
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
});
afterEach(cleanup);

/** The prompt as it is drawn, but for the line that says where it came from and what a screen reader says by
 *  itself, which depend on where it stands. */
function drawn(): string {
  const prompt = screen.getByRole("group", { name: /in PM/ }).cloneNode(true) as HTMLElement;
  prompt.querySelectorAll("[data-origin], [role=status]").forEach((el) => el.remove());
  return prompt.outerHTML;
}

describe("the same change", () => {
  it("looks and works the same in Focus, in Teach and in a chat", async () => {
    const seen: Record<string, string[]> = {};
    for (const [name, { at, go }] of Object.entries(PLACES)) {
      const { unmount } = render(<ThemeProvider>{at}</ThemeProvider>);
      await go?.();
      await screen.findByRole("group", { name: "Save in PM? No meetings on Fridays" });
      const asks = drawn();
      expect(decide, name).not.toHaveBeenCalled();
      await act(async () => fireEvent.click(screen.getByRole("button", { name: "Yes" })));
      expect(decide, name).toHaveBeenCalledExactlyOnceWith([7], true);
      await waitFor(() => screen.getByRole("button", { name: "Undo" }));
      seen[name] = [asks, drawn()];
      unmount();
      decide.mockClear();
    }
    expect(seen.Teach).toEqual(seen.Focus);
    expect(seen["a chat"]).toEqual(seen.Focus);
  });

  it("doesn't show in another chat", async () => {
    const at = <ChatView conversationId={6} messages={[]} streaming={null} />;
    render(<ThemeProvider>{at}</ThemeProvider>);
    await act(async () => {});
    expect(screen.queryByRole("group", { name: /in PM/ })).toBeNull();
  });
});

describe("no second way", () => {
  const sources = import.meta.glob<string>(["../../**/*.{ts,tsx}", "!../../**/*.test.{ts,tsx}"], {
    eager: true,
    query: "?raw",
    import: "default",
  });
  const naming = (word: RegExp) =>
    Object.entries(sources)
      .filter(([path, source]) => word.test(source) && !/\/lib\/(ipc|changelog)\.ts$/.test(path))
      .map(([path]) => path.split("/").pop())
      .sort();

  it("only the prompt, and the list of all that wait, can say yes", () => {
    expect(Object.keys(sources).length).toBeGreaterThan(500);
    expect(naming(/\bdecideAssistantChanges\b/)).toEqual([
      "AssistantWaiting.tsx",
      "ChangePrompt.tsx",
    ]);
  });

  it("the frame is for changes alone", () => {
    expect(naming(/<ChangeFrame\b|"pm-change"/)).toEqual([
      "ChangeFrame.tsx",
      "ChangePrompt.tsx",
      "FocusEvent.tsx",
    ]);
  });
});
