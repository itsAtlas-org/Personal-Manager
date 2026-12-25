// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The Sources under an answer list what it cited, not everything retrieval found, and each keeps the
// number it had in the prompt. An answer that cited nothing says how much PM looked through, and can
// still be rated.

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ipc = vi.hoisted(() => ({
  listTags: vi.fn(async () => []),
  listMilestoneMentions: vi.fn(async () => []),
  answerFeedback: vi.fn(async () => ({ rating: null })),
  rateAnswer: vi.fn(async () => {}),
  recordCitationClick: vi.fn(async () => {}),
}));
vi.mock("../lib/ipc", () => ipc);
vi.mock("../lib/capabilities", () => ({
  useDevMode: () => ({ devMode: false, setDevMode: () => {} }),
  isDevBuild: false,
}));
const reader = vi.hoisted(() => ({ openReaderById: vi.fn() }));
vi.mock("../lib/reader", () => ({
  useReader: () => ({ ...reader, openReader: () => {}, current: null }),
}));
const depth = vi.hoisted(() => ({ value: "standard" as "minimal" | "standard" }));
vi.mock("../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({ system: "slate", mode: "dark", accent: "mono", depth: depth.value }),
}));
vi.mock("../theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useDepth: () => ({
    depth: depth.value,
    atLeast: (d: string) => depth.value === "standard" || d === "minimal",
    showPower: false,
  }),
}));

import { ChatView } from "./ChatView";

function source(id: number, title: string, extra: object = {}) {
  return { document_id: id, title, source_path: null, vault_path: `${title}.md`, ...extra };
}
const three = [source(11, "Licences"), source(12, "Decisions"), source(13, "Preferences")];

function reply(content: string, citations: object[] = three) {
  return {
    id: 2,
    conversation_id: 1,
    role: "assistant" as const,
    content,
    model: "m",
    created_at: "2026-07-28T10:00:00Z",
    citations,
  };
}
const mount = (content: string, citations?: object[]) =>
  render(<ChatView messages={[reply(content, citations)] as never} streaming={null} />);

const sources = () => document.querySelector<HTMLElement>("[data-help='chat-sources']");
const rows = () => within(sources()!).queryAllByRole("listitem");
const rating = () => screen.queryByRole("button", { name: "This answer was helpful" });

beforeEach(() => {
  vi.clearAllMocks();
  depth.value = "standard";
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("the Sources under an answer", () => {
  it("lists only what the answer cited, under each one's own number", () => {
    mount("It is in the preferences [3].");
    expect(rows().map((r) => r.textContent)).toEqual(["[3] Preferences"]);
    expect(rows()[0].getAttribute("value")).toBe("3");

    fireEvent.click(within(rows()[0]).getByRole("button", { name: "Preferences" }));
    expect(reader.openReaderById).toHaveBeenCalledWith(13);
    expect(ipc.recordCitationClick).toHaveBeenCalledWith(2, 13);
  });

  it("takes each marker, in a group or alone, to its own source", () => {
    vi.useFakeTimers();
    mount("Both say so [1, 3].");
    expect(rows().map((r) => r.textContent)).toEqual(["[1] Licences", "[3] Preferences"]);

    for (const [name, row] of [
      ["3", 1],
      ["1", 0],
    ] as const) {
      const scroll = vi.fn();
      rows()[row].scrollIntoView = scroll;
      fireEvent.click(screen.getByRole("link", { name }));
      expect(scroll).toHaveBeenCalled();
      expect(rows()[row].style.background).toBe("var(--accent-soft)");
      act(() => void vi.advanceTimersByTime(1600));
      expect(rows()[row].style.background).toBe("");
    }
  });

  it("says how many it looked through when the answer cited none, and still takes a rating", () => {
    mount("I am a large language model.");
    expect(sources()!.textContent).toBe("Looked through 3 files, none cited.");
    expect(rows()).toEqual([]);
    fireEvent.click(rating()!);
    expect(ipc.rateAnswer).toHaveBeenCalledWith(2, "up");
  });

  it.each([
    [[source(1, "a")], "Looked through 1 file, not cited."],
    [[source(1, "a", { is_chat: true })], "Looked through 1 chat, not cited."],
    [
      [source(1, "a"), source(2, "b"), source(3, "c", { is_chat: true })],
      "Looked through 2 files and 1 chat, none cited.",
    ],
  ])("counts files and past chats apart", (citations, words) => {
    mount("No marker here.", citations);
    expect(sources()!.textContent).toBe(words);
  });

  it.each([
    "Run `args[1]` first.",
    "```\nargs[1]\n```",
    "A number past the list [9].",
    "A reply cut off half way through a marker [1",
  ])("cites nothing for %j", (content) => {
    mount(content);
    expect(sources()!.textContent).toBe("Looked through 3 files, none cited.");
  });

  it("waits for the reply to finish before saying what it cited", () => {
    const { rerender } = render(<ChatView messages={[]} streaming="So far [1]" />);
    expect(sources()).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
    rerender(<ChatView messages={[reply("So far [1].")] as never} streaming={null} />);
    expect(rows().map((r) => r.textContent)).toEqual(["[1] Licences"]);
  });

  it("shows nothing where retrieval found nothing", () => {
    mount("Hello [1].", []);
    expect(sources()).toBeNull();
    expect(rating()).toBeNull();
  });

  it("shows nothing at the minimal depth", () => {
    depth.value = "minimal";
    mount("Hello.");
    expect(sources()).toBeNull();
    expect(rating()).toBeNull();
  });
});
