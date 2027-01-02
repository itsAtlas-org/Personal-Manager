// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the Archivist noticed in what the person typed (#1715) is shown where they typed it: what it saved by itself
// with an Undo, until it is put away, and what it isn't sure of as a question.

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AssistantEntry } from "../../lib/types";

const noticed = (id: number, about: string, more: Partial<AssistantEntry>): AssistantEntry => ({
  id,
  batch: id,
  origin: { from: "noticed", conversation: 5, message: null },
  said: "",
  small: false,
  state: "applied",
  change: { kind: "add_memory", value: about, project: null, condition: null, ends_on: null },
  about,
  project: null,
  fields: [{ name: "value", from: null, to: about }],
  becomes: { value: about },
  reason: "",
  by_model: true,
  based_on: [],
  since: [],
  at: "2027-01-01T10:00:00.000Z",
  undone_at: null,
  carrier: null,
  ...more,
});

const LEEDS = "I live in Leeds these days.";
const OLIVES = "I like olives a lot.";

let waits: AssistantEntry[] = [];
let heard = () => {};
/** As PM does it: what is undone or seen isn't told again, and every view hears of a change. */
const gone = (ids: number[]) => {
  waits = waits.filter((w) => !ids.includes(w.id));
  heard();
  return ids.map((id) => ({ result: "done" as const, id }));
};
const undo = vi.fn(async (ids: number[]) => gone(ids));
const notMe = vi.fn(async (id: number) => gone([id]));
const saw = vi.fn(async (id: number) => void gone([id]));
const plan = {
  day: "2027-01-01",
  current: true,
  made_at: "2027-01-01T05:00:00Z",
  checked_at: null,
  model: "vendor/model",
  local: false,
  cost_usd: null,
  focus: [],
  findings: [],
  questions: [],
};
vi.mock("../../lib/ipc", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  assistantWaiting: async () => waits,
  undoAssistantChanges: (ids: number[]) => undo(ids),
  notAboutMe: (id: number) => notMe(id),
  sawAssistantChange: (id: number) => saw(id),
  listTasks: async () => [],
  onTasksChanged: async () => () => {},
  onAssistantChanged: async (hear: () => void) => {
    heard = hear;
    return () => {};
  },
}));
vi.mock("../../lib/briefing", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useBriefing: () => ({
    briefing: { briefing: "", updated_at: null, stale: false, plan },
    busy: false,
    error: null,
    requestRefresh: () => {},
  }),
}));

vi.mock("../../lib/capabilities", () => ({
  useDevMode: () => ({ devMode: false, setDevMode: () => {} }),
  isDevBuild: false,
}));

import { Briefing } from "../Briefing";
import { ChatView } from "../ChatView";
import { ThemeProvider } from "../../theme";
import { AssistantWaiting } from "./AssistantWaiting";

beforeEach(() => {
  Element.prototype.scrollIntoView = () => {};
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const press = (name: string) =>
  act(async () => fireEvent.click(screen.getByRole("button", { name })));
const prompts = () => screen.queryAllByRole("group", { name: /in PM|Undone/ });

async function inTheChat(...entries: AssistantEntry[]) {
  waits = entries;
  render(
    <ThemeProvider>
      <ChatView conversationId={5} messages={[]} streaming={null} />
    </ThemeProvider>,
  );
  await waitFor(() => expect(prompts().length).toBeGreaterThan(0));
}

describe("what PM noticed", () => {
  it("stands at the end of its chat, saved or as a question", async () => {
    await inTheChat(
      noticed(1, LEEDS, {}),
      noticed(2, OLIVES, { state: "proposed" }),
      noticed(3, "I have two cats.", {
        origin: { from: "noticed", conversation: 6, message: null },
      }),
    );
    expect(screen.getByRole("group", { name: `Saved in PM ${LEEDS}` })).toBeTruthy();
    expect(screen.getByRole("group", { name: `Save in PM? ${OLIVES}` })).toBeTruthy();
    expect(prompts()).toHaveLength(2);
  });

  it("is put away with Close, and stays saved", async () => {
    await inTheChat(noticed(1, LEEDS, {}));
    await press("Close");
    expect(saw).toHaveBeenCalledExactlyOnceWith(1);
    expect(undo).not.toHaveBeenCalled();
    expect(prompts()).toHaveLength(0);
  });

  it.each([
    ["Undo", undo, [1]],
    ["That isn't about me", notMe, 1],
  ])("says that it is undone after %s", async (name, call, asked) => {
    await inTheChat(noticed(1, LEEDS, {}));
    await press(name);
    expect(call).toHaveBeenCalledExactlyOnceWith(asked);
    expect(screen.getByRole("group", { name: `Undone ${LEEDS}` })).toBeTruthy();
    await press("Close");
    expect(prompts()).toHaveLength(0);
  });

  it("in the Focus box stands with the day's plan and says where it is from", async () => {
    waits = [
      noticed(1, LEEDS, { origin: { from: "noticed", conversation: null, message: null } }),
      noticed(2, OLIVES, {}),
    ];
    render(<Briefing variant="panel" />);
    await screen.findByRole("group", { name: `Saved in PM ${LEEDS}` });
    expect(screen.getByText("You typed it in the Focus box")).toBeTruthy();
    expect(prompts()).toHaveLength(1);
  });

  it("waits in Settings only where PM asks", async () => {
    waits = [noticed(1, LEEDS, {}), noticed(2, OLIVES, { state: "proposed" })];
    render(<AssistantWaiting />);
    await screen.findByRole("group", { name: `Save in PM? ${OLIVES}` });
    expect(prompts()).toHaveLength(1);
    expect(screen.getByText("You said it in a chat")).toBeTruthy();
  });
});
