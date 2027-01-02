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
  listAccountMentions: vi.fn(async () => []),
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
  useTheme: () => ({ system: "daybook", mode: "dark", accent: "ink", depth: depth.value }),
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
  return {
    kind: "document",
    document_id: id,
    title,
    source_path: null,
    vault_path: `${title}.md`,
    ...extra,
  };
}
const page = (extra: object = {}) => ({
  kind: "web",
  title: "The launch",
  url: "https://news.example.org/launch",
  fetched_at: "2025-03-04T12:00:00Z",
  ...extra,
});
const online = (extra: object = {}) => ({
  kind: "online",
  title: "Lease",
  url: "https://docs.google.com/document/d/F1/edit",
  place: "Google Drive",
  ...extra,
});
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
/** What the fold holds, without its title. */
const inside = () => sources()!.querySelector("[inert], .overflow-hidden")!.textContent;
const fold = () => screen.getByRole("button", { name: /^Sources/ });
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
  // Atlas, 30-12-2026: they take up a lot of room, and "Looked in PM" can go under them.
  it("starts folded, with what PM looked in under it too", () => {
    const looked = { parts: ["Calendar", "Tasks"], mails: [] };
    const show = (citations: object[]) =>
      render(
        <ChatView
          messages={[reply("It is in the preferences [3].", citations)] as never}
          streaming={null}
          lookedIn={{ 2: looked } as never}
        />,
      );
    show(three);
    expect(fold().textContent).toContain("Sources (1)");
    expect(fold().getAttribute("aria-expanded")).toBe("false");
    const line = screen.getByText("Looked in PM: Calendar, Tasks");
    expect(line.closest("[inert]")).not.toBeNull();
    fireEvent.click(fold());
    expect(line.closest("[inert]")).toBeNull();
    expect(rows()[0].closest("[inert]")).toBeNull();
    cleanup();

    // Which of the person's own things a model was given stands there at every depth, files or not.
    depth.value = "minimal";
    show([]);
    expect(fold().textContent).toContain("Sources");
    expect(inside()).toBe("Looked in PM: Calendar, Tasks");
  });

  it("opens for a marker, and goes to its source once it is open", () => {
    vi.useFakeTimers();
    mount("It is in the preferences [3].");
    const scroll = vi.fn();
    rows()[0].scrollIntoView = scroll;
    fireEvent.click(screen.getByRole("link", { name: "[3]" }));
    expect(fold().getAttribute("aria-expanded")).toBe("true");
    expect(scroll).not.toHaveBeenCalled();
    act(() => void vi.advanceTimersByTime(300));
    expect(scroll).toHaveBeenCalledOnce();
    expect(rows()[0].style.outline).toBe("2px solid var(--accent)");
  });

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
    fireEvent.click(fold());
    expect(rows().map((r) => r.textContent)).toEqual(["[1] Licences", "[3] Preferences"]);

    for (const [name, row] of [
      ["3", 1],
      ["1", 0],
    ] as const) {
      const scroll = vi.fn();
      rows()[row].scrollIntoView = scroll;
      fireEvent.click(screen.getByRole("link", { name }));
      expect(scroll).toHaveBeenCalled();
      expect(rows()[row].style.outline).toBe("2px solid var(--accent)");
      act(() => void vi.advanceTimersByTime(1600));
      expect(rows()[row].style.outline).toBe("");
    }
  });

  it("says how many it looked through when the answer cited none, and still takes a rating", () => {
    mount("I am a large language model.");
    expect(inside()).toBe("Looked through 3 files, none cited.");
    expect(rows()).toEqual([]);
    fireEvent.click(rating()!);
    expect(ipc.rateAnswer).toHaveBeenCalledWith(2, "up");
  });

  it.each([
    [[source(1, "a")], "Looked through 1 file, not cited."],
    [[source(1, "a", { kind: "chat" })], "Looked through 1 chat, not cited."],
    [
      [source(1, "a"), source(2, "b"), source(3, "c", { kind: "chat" })],
      "Looked through 2 files and 1 chat, none cited.",
    ],
    [[page()], "Looked through 1 web page, not cited."],
    [
      [
        source(1, "a"),
        source(3, "c", { kind: "chat" }),
        page(),
        page({ url: "https://b.example.org/" }),
      ],
      "Looked through 1 file, 1 chat and 2 web pages, none cited.",
    ],
  ])("counts files, past chats and web pages apart", (citations, words) => {
    mount("No marker here.", citations);
    expect(inside()).toBe(words);
  });

  it("sends a file that isn't in PM to its page, and says where it is", () => {
    mount("It is in the lease [1].", [online()]);
    expect(rows().map((r) => r.textContent)).toEqual(["[1] Lease in Google Drive, not in PM"]);
    const link = within(rows()[0]).getByRole("link", { name: "Lease" });
    expect(link.getAttribute("href")).toBe("https://docs.google.com/document/d/F1/edit");
    // There is no passage of PM's own to learn from.
    expect(rating()).toBeNull();
    cleanup();

    mount("It is in the lease [1].", [online({ url: null })]);
    expect(within(rows()[0]).queryByRole("link")).toBeNull();
    cleanup();

    mount("No marker here.", [online(), source(1, "a")]);
    expect(inside()).toBe("Looked through 2 files, none cited.");
  });

  it("opens a cited chat at its turn, and a document in the reader", () => {
    const onOpenChatCitation = vi.fn();
    const chat = { kind: "chat", conversation_id: 7, turn_id: 70, dated: "2026-05-01T09:00:00Z" };
    const cited = [source(11, "Licences"), source(12, "Planning", chat)];
    render(
      <ChatView
        messages={[reply("As agreed [1] [2].", cited)] as never}
        streaming={null}
        onOpenChatCitation={onOpenChatCitation}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /^from Planning, 01-05/ }));
    expect(onOpenChatCitation).toHaveBeenCalledWith(7, 70);
    expect(reader.openReaderById).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Licences" }));
    expect(reader.openReaderById).toHaveBeenCalledWith(11);
  });

  it("links a web page beside the site it is from and the day it was found", () => {
    mount("They announced it [2].", [source(11, "Licences"), page()]);
    expect(rows().map((r) => r.textContent)).toEqual([
      "[2] The launch news.example.org, 04-03-2025",
    ]);
    const link = within(rows()[0]).getByRole("link", { name: "The launch" });
    expect(link.getAttribute("href")).toBe("https://news.example.org/launch");
    expect(link.getAttribute("target")).toBe("_blank");
    expect(link.getAttribute("rel")).toBe("noreferrer");
    // A page is nothing of PM's to open or to learn from.
    fireEvent.click(link);
    expect(reader.openReaderById).not.toHaveBeenCalled();
    expect(ipc.recordCitationClick).not.toHaveBeenCalled();
  });

  it("says a page's link isn't kept, and still takes its marker there", () => {
    vi.useFakeTimers();
    const stored = page({ title: "A web page", url: null });
    mount("They announced it [2].", [source(11, "Licences"), stored]);
    expect(rows().map((r) => r.textContent)).toEqual([
      "[2] A web page (its link isn't kept), 04-03-2025",
    ]);
    expect(sources()!.querySelector("a")).toBeNull();
    expect(rows()[0].hasAttribute("title")).toBe(false);
    const scroll = vi.fn();
    rows()[0].scrollIntoView = scroll;
    fireEvent.click(screen.getByRole("link", { name: "[2]" }));
    act(() => void vi.advanceTimersByTime(300));
    expect(scroll).toHaveBeenCalled();
  });

  // A stored answer can have been written by another PM: a restored backup, a shared vault.
  it.each([
    "javascript:alert(1)",
    "data:text/html,x",
    "file:///etc/passwd",
    "//news.example.org/launch",
    "https://bank.example.org@evil.example.org/",
    "not an address",
    "",
  ])("shows %j as words and never as a link", (url) => {
    mount("They announced it [1].", [page({ url })]);
    expect(rows()[0].textContent).toBe("[1] The launch");
    expect(within(sources()!).queryByRole("link")).toBeNull();
    expect(sources()!.querySelector("a")).toBeNull();
  });

  it("shows a page's title as the text it is", () => {
    const title = '<img src=x onerror="alert(1)"> [click](javascript:alert(1)) **bold**';
    mount("They announced it [1].", [page({ title })]);
    expect(within(rows()[0]).getByRole("link").textContent).toBe(title);
    expect(sources()!.querySelector("img, strong")).toBeNull();
  });

  it("offers a rating for an answer from the person's files, not for one from the web alone", () => {
    mount("They announced it [1].", [page()]);
    expect(rating()).toBeNull();
    expect(ipc.answerFeedback).not.toHaveBeenCalled();
    cleanup();
    mount("They announced it [2].", [source(11, "Licences"), page()]);
    expect(rating()).not.toBeNull();
  });

  it.each(["minimal", "standard"] as const)(
    "says under the answer why the web wasn't searched, at the %s depth",
    (value) => {
      depth.value = value;
      const note = "PM couldn't search the web for this answer: PM couldn't reach Brave.";
      const answers = [reply("One."), { ...reply("Two."), id: 3 }];
      render(<ChatView messages={answers as never} streaming={null} webNotes={{ 3: note }} />);
      const notes = document.querySelectorAll('[data-help="chat-web-note"]');
      expect([...notes].map((n) => n.textContent)).toEqual([note]);
      expect(notes[0].parentElement!.textContent).toContain("Two.");
    },
  );

  it("says under the answer what PM searched for, as plain text", () => {
    const line = "PM searched the web for “<img src=x> **launch**”.";
    const answers = [reply("One."), { ...reply("Two."), id: 3, web_searched: line }];
    render(<ChatView messages={answers as never} streaming={null} />);
    const lines = document.querySelectorAll('[data-help="chat-web-searched"]');
    expect([...lines].map((n) => n.textContent)).toEqual([line]);
    expect(lines[0].querySelector("img, strong")).toBeNull();
    expect(lines[0].parentElement!.textContent).toContain("Two.");
  });

  it("shows what PM may have searched for beside why the search failed", () => {
    const line = "PM may have searched the web for “launch”.";
    const note = "PM couldn't search the web for this answer: PM couldn't reach Brave.";
    const answer = { ...reply("Two."), web_searched: line };
    render(<ChatView messages={[answer] as never} streaming={null} webNotes={{ 2: note }} />);
    const shown = (id: string) => document.querySelector(`[data-help="${id}"]`)?.textContent;
    expect([shown("chat-web-note"), shown("chat-web-searched")]).toEqual([note, line]);
  });

  it.each([
    "Run `args[1]` first.",
    "```\nargs[1]\n```",
    "A number past the list [9].",
    "A reply cut off half way through a marker [1",
  ])("cites nothing for %j", (content) => {
    mount(content);
    expect(inside()).toBe("Looked through 3 files, none cited.");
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
