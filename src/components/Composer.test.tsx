// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// @vitest-environment jsdom
//
// Keyboard control of the `@` suggestion list (#276).
//
// The list shipped unable to be walked: `onKeyUp` re-read the token under the caret and reset the
// highlight, and key-up fires on the SAME physical keypress that key-down had just used to move it.
// Every Down snapped straight back to the first row. It is invisible in the markup and invisible in
// a unit test of the grammar — it only exists once both handlers are on one element — so the fix is
// pinned here, at the level the bug actually lived at.

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const listTags = vi.fn();
const listMilestoneMentions = vi.fn();
const listAccountMentions = vi.fn();
const webSearchState = vi.fn();
vi.mock("../lib/ipc", () => ({
  listTags: () => listTags(),
  listMilestoneMentions: () => listMilestoneMentions(),
  listAccountMentions: () => listAccountMentions(),
  webSearchState: () => webSearchState(),
}));
// The same stub the other component tests use: <Textarea>/<Button> reach for `useTheme`, and the
// real ThemeProvider pulls in IPC.
vi.mock("../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({
    system: "daybook",
    mode: "dark",
    modePref: "system",
    modeSource: "system",
    accent: "ink",
    depth: "standard",
    autoLocation: "",
    teachVisible: true,
    setSystem: () => {},
    setModePref: () => {},
    setAccent: () => {},
    setDepth: () => {},
    setAutoLocation: () => {},
    setTeachVisible: () => {},
  }),
}));

import { announceWebSearchChanged } from "../lib/webSearch";
import { Composer } from "./Composer";
import { WEB_TITLE_OFF, WEB_TITLE_ON } from "./WebToggle";

afterEach(cleanup);

// jsdom implements no layout: the composer measures its parent to cap its own height, and the
// suggestion list scrolls the highlighted row into view. Neither is what these tests are about.
beforeEach(() => {
  listAccountMentions.mockResolvedValue([]);
  globalThis.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  Element.prototype.scrollIntoView = () => {};
});

beforeEach(() => {
  webSearchState.mockResolvedValue({ enabled: true, key: "absent" });
  listMilestoneMentions.mockResolvedValue([]);
  listTags.mockResolvedValue([
    { name: "marketing", kind: "group", documents: 9 },
    { name: "market-research", kind: "group", documents: 4 },
    { name: "markets", kind: "group", documents: 1 },
  ]);
});

/** Type `value` into the composer, mirroring what a real keypress fires: change, then key-up. */
function type(input: HTMLTextAreaElement, value: string) {
  fireEvent.change(input, { target: { value, selectionStart: value.length } });
  fireEvent.keyUp(input, { key: value.slice(-1) });
}

async function open() {
  const onSend = vi.fn();
  render(<Composer disabled={false} onSend={onSend} />);
  const input = screen.getByPlaceholderText(/Ask anything/) as HTMLTextAreaElement;
  type(input, "ask @mark");
  await waitFor(() => expect(screen.getAllByRole("option").length).toBeGreaterThan(1));
  return { input, onSend };
}

/** The NAME of the option the textarea points at — the same wiring a screen reader follows. (The
 *  first span; the rest of the button is the "project"/"tag" kind label.) */
function highlighted(input: HTMLTextAreaElement): string | null {
  const id = input.getAttribute("aria-activedescendant");
  if (!id) return null;
  return document.getElementById(id)?.querySelector("span")?.textContent ?? null;
}

describe("the @ suggestion list", () => {
  it("walks down and back up with the arrow keys", async () => {
    const { input } = await open();
    const first = highlighted(input);

    fireEvent.keyDown(input, { key: "ArrowDown" });
    // Key-UP for the same press: this is the event that used to undo the line above.
    fireEvent.keyUp(input, { key: "ArrowDown" });
    const second = highlighted(input);
    expect(second).not.toBe(first);

    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyUp(input, { key: "ArrowDown" });
    expect(highlighted(input)).not.toBe(second);

    fireEvent.keyDown(input, { key: "ArrowUp" });
    fireEvent.keyUp(input, { key: "ArrowUp" });
    expect(highlighted(input)).toBe(second);
  });

  it("completes the option the arrows landed on, not the first one", async () => {
    const { input } = await open();
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyUp(input, { key: "ArrowDown" });
    const chosen = highlighted(input);

    fireEvent.keyDown(input, { key: "Enter" });
    expect(input.value).toBe(`ask @${chosen} `);
  });

  // Escape has the same shape of bug: the caret is still sitting in the token, so re-reading it on
  // key-up would put the list straight back up and it could never be dismissed.
  it("stays closed after Escape", async () => {
    const { input } = await open();
    fireEvent.keyDown(input, { key: "Escape" });
    fireEvent.keyUp(input, { key: "Escape" });
    expect(screen.queryAllByRole("option")).toHaveLength(0);
  });

  // Typing genuinely changes the candidate set, so the old index means nothing — it must go back to
  // the top rather than leave the highlight on whatever now happens to sit at that position.
  it("resets the highlight when the query changes", async () => {
    const { input } = await open();
    const first = highlighted(input);
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyUp(input, { key: "ArrowDown" });
    expect(highlighted(input)).not.toBe(first);

    type(input, "ask @marke");
    await waitFor(() =>
      expect(highlighted(input)).toBe(
        screen.getAllByRole("option")[0].querySelector("span")?.textContent,
      ),
    );
  });

  // Escape closes it; typing more of the name asks for it again.
  it("re-offers the list once the user types on", async () => {
    const { input } = await open();
    fireEvent.keyDown(input, { key: "Escape" });
    fireEvent.keyUp(input, { key: "Escape" });
    expect(screen.queryAllByRole("option")).toHaveLength(0);

    type(input, "ask @marke");
    await waitFor(() => expect(screen.getAllByRole("option").length).toBeGreaterThan(0));
  });

  // Enter sends when nothing is being completed; it must not be swallowed by a closed list.
  it("sends on Enter when no suggestion list is open", async () => {
    const onSend = vi.fn();
    render(<Composer disabled={false} onSend={onSend} />);
    const input = screen.getByPlaceholderText(/Ask anything/) as HTMLTextAreaElement;
    type(input, "just a question");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onSend).toHaveBeenCalledWith("just a question", "off");
  });
});

// Web sends the typed message to a search engine, so what these pin is when it is on: only after a press,
// only for one message, and not at all where it can't be kept.
describe("the Web toggle", () => {
  const web = () => screen.queryByRole("button", { name: "Web" });
  const pressed = () => web()?.getAttribute("aria-pressed");
  async function compose(props: Partial<Parameters<typeof Composer>[0]> = {}) {
    const onSend = vi.fn();
    render(<Composer disabled={false} onSend={onSend} {...props} />);
    await act(async () => {});
    const input = screen.getByRole("combobox") as HTMLTextAreaElement;
    const send = (text: string) => {
      type(input, text);
      fireEvent.keyDown(input, { key: "Enter" });
    };
    return { onSend, input, send };
  }
  beforeEach(() => void webSearchState.mockResolvedValue({ enabled: true, key: "present" }));

  it.each([
    { enabled: true, key: "absent" },
    { enabled: false, key: "present" },
    { enabled: true, key: "unreadable" },
  ])("isn't there for %j", async (state) => {
    webSearchState.mockResolvedValue(state);
    const { onSend, send } = await compose();
    expect(web()).toBeNull();
    send("a question");
    expect(onSend).toHaveBeenCalledWith("a question", "off");
  });

  it("rests at auto where PM decides, and goes back to it after each message", async () => {
    webSearchState.mockResolvedValue({ enabled: true, key: "present", auto: true });
    const { onSend, send } = await compose();
    const button = () =>
      document.querySelector<HTMLButtonElement>('[data-help="chat-web-toggle"]')!;
    const press = () => fireEvent.click(button());
    const said = () => [button().textContent, button().getAttribute("aria-label")];
    expect(said()).toEqual(["Web: auto", "Web: auto. PM decides whether to search"]);
    send("one");
    press();
    expect(said()).toEqual(["Web: on", "Web: on. PM will search for this message"]);
    send("two");
    expect(said()[0]).toBe("Web: auto");
    press();
    press();
    expect(said()).toEqual(["Web: off", "Web: off. No search for this message"]);
    send("three");
    press();
    press();
    press();
    expect(said()[0]).toBe("Web: auto");
    send("four");
    expect(onSend.mock.calls).toEqual([
      ["one", "auto"],
      ["two", "on"],
      ["three", "off"],
      ["four", "auto"],
    ]);
  });

  it("starts off, goes with one message, and is off again for the next", async () => {
    const { onSend, send } = await compose();
    expect(pressed()).toBe("false");
    send("one");
    fireEvent.click(web()!);
    expect(pressed()).toBe("true");
    send("two");
    expect(pressed()).toBe("false");
    send("three");
    expect(onSend.mock.calls).toEqual([
      ["one", "off"],
      ["two", "on"],
      ["three", "off"],
    ]);
  });

  it("stays on while there is nothing to send yet, and goes off with a second press", async () => {
    const { onSend, send } = await compose();
    fireEvent.click(web()!);
    send("   ");
    expect(onSend).not.toHaveBeenCalled();
    expect(pressed()).toBe("true");
    fireEvent.click(web()!);
    send("a question");
    expect(onSend).toHaveBeenCalledWith("a question", "off");
  });

  it("goes the moment the key does, and comes back off", async () => {
    const { onSend, send } = await compose();
    fireEvent.click(web()!);
    webSearchState.mockResolvedValue({ enabled: true, key: "absent" });
    await act(async () => announceWebSearchChanged());
    expect(web()).toBeNull();
    send("typed with it on");
    expect(onSend).toHaveBeenLastCalledWith("typed with it on", "off");
    webSearchState.mockResolvedValue({ enabled: true, key: "present" });
    await act(async () => announceWebSearchChanged());
    expect(pressed()).toBe("false");
  });

  it("is a named button with its help, after the message box and before Send", async () => {
    const { input } = await compose({ leftTools: <button type="button">Thinking</button> });
    const named = (name: string) => screen.getByRole("button", { name });
    const order = [...document.querySelectorAll("button, textarea")];
    expect(order).toEqual([named("Thinking"), input, web(), named("Send")]);
    expect(web()!.dataset.help).toBe("chat-web-toggle");
    expect(web()!.title).toBe(WEB_TITLE_OFF);
    fireEvent.click(web()!);
    expect(web()!.title).toBe(WEB_TITLE_ON);
  });

  // What can be checked without a layout: the button stands beside Send, where there is room for it at
  // every width, and the other tools each count as one for how wide the pane has to be to hold them
  // beside the message box (`tools-beside`). In one unbreakable line they were pushed out of the pane.
  it("stands beside Send, and leaves the other tools their own row when they need one", async () => {
    await compose({
      leftTools: (
        <>
          <button type="button">Context</button>
          <button type="button">Thinking</button>
        </>
      ),
    });
    const cluster = screen.getByRole("combobox").parentElement!;
    expect([...cluster.querySelectorAll("button")].map((c) => c.textContent)).toEqual([
      "Web",
      "Send",
    ]);
    const tools = document.querySelector("[data-composer] > [data-composer-tools]")!;
    expect([...tools.children].map((c) => c.textContent)).toEqual(["Context", "Thinking"]);
    expect(tools.closest(".\\@container")).toBeTruthy();
    expect(cluster.classList).toContain("row-start-2");
    expect(cluster.classList).toContain("tools-beside:row-start-1");
  });
});

// What Enter does changes mid-answer — it queues instead of sending (#152) — and for one release the
// box said "Ask anything…" either way. An input that silently changes meaning and looks identical is
// the thing people report as "it ignored me", so the wording is pinned here.
describe("what the box says it will do", () => {
  it("offers to queue while a reply is streaming", () => {
    render(<Composer disabled={false} busy onSend={vi.fn()} />);
    expect(screen.getByPlaceholderText(/Queue a message/)).toBeTruthy();
    expect(screen.queryByPlaceholderText(/Ask anything/)).toBeNull();
    // The button too: it is the other half of the same promise.
    expect(screen.getByRole("button", { name: "Queue" })).toBeTruthy();
  });

  it("offers to send when nothing is in flight", () => {
    render(<Composer disabled={false} onSend={vi.fn()} />);
    expect(screen.getByPlaceholderText(/Ask anything/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Send" })).toBeTruthy();
  });

  it("says that @ reaches milestones as well as tags, sending or queueing", () => {
    const { rerender } = render(<Composer disabled={false} onSend={vi.fn()} />);
    expect(screen.getByPlaceholderText(/@ for a tag or milestone/)).toBeTruthy();
    rerender(<Composer disabled={false} busy onSend={vi.fn()} />);
    expect(screen.getByPlaceholderText(/@ for a tag or milestone/)).toBeTruthy();
  });

  // The one state where the box genuinely refuses. Saying "queue a message" into a disabled box
  // would be an offer PM is not making.
  it("says why it is refusing when the queue is full", () => {
    render(<Composer disabled busy onSend={vi.fn()} />);
    expect(screen.getByPlaceholderText(/Waiting for the queue to clear/)).toBeTruthy();
  });

  // After a failure the box is quiet again, but Enter isn't an ordinary send: the waiting messages go
  // first. And a full queue that has stopped never clears by itself, so there is nothing to wait for.
  it("says the waiting messages go first once the queue has stopped", () => {
    render(<Composer disabled={false} stalled onSend={vi.fn()} />);
    expect(screen.getByPlaceholderText(/Enter sends the waiting ones first/)).toBeTruthy();
    expect(screen.queryByPlaceholderText(/Ask anything/)).toBeNull();
    expect(screen.getByRole("button", { name: "Queue" })).toBeTruthy();
  });

  it("does not ask anyone to wait for a queue that has stopped", () => {
    render(<Composer disabled stalled onSend={vi.fn()} />);
    expect(screen.getByPlaceholderText(/The queue has stopped/)).toBeTruthy();
    expect(screen.queryByPlaceholderText(/Waiting for the queue/)).toBeNull();
  });
});

describe("milestones in the @ list", () => {
  const deck = {
    id: 7,
    name: "Send deck (Pitch)",
    qualified: "Send deck (Pitch)",
    title: "Send deck",
    project: "Pitch",
    done: false,
    set_aside: false,
  };

  beforeEach(() => {
    listTags.mockResolvedValue([{ name: "send-outs", kind: "group", documents: 2 }]);
    listMilestoneMentions.mockReset();
    listMilestoneMentions.mockResolvedValue([deck]);
  });

  async function typeAt() {
    render(<Composer disabled={false} onSend={vi.fn()} />);
    const input = screen.getByPlaceholderText(/Ask anything/) as HTMLTextAreaElement;
    type(input, "what about @send");
    await waitFor(() => expect(screen.getAllByRole("option")).toHaveLength(2));
    return input;
  }

  it("lists them under the tags, by title with their project, and inserts the full name", async () => {
    const input = await typeAt();
    const group = screen.getByRole("group", { name: "Milestones" });
    expect(group.textContent).toContain("Send deck");
    expect(group.textContent).toContain("Pitch");
    // One list to the arrow keys: down from the tag reaches the milestone.
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyUp(input, { key: "ArrowDown" });
    expect(highlighted(input)).toBe("Send deck");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(input.value).toBe('what about @"Send deck (Pitch)" ');
  });

  it("reads them again for each new @, so one added beside the chat is there", async () => {
    const input = await typeAt();
    expect(listMilestoneMentions).toHaveBeenCalledTimes(1);
    type(input, "what about @sen");
    expect(listMilestoneMentions).toHaveBeenCalledTimes(1);
    type(input, "what about ");
    type(input, "what about @");
    expect(listMilestoneMentions).toHaveBeenCalledTimes(2);
  });
});

describe("accounts in the @ list", () => {
  it("lists them last, and goes on through the address's own @", async () => {
    listTags.mockResolvedValue([{ name: "annual", kind: "group", documents: 2 }]);
    listMilestoneMentions.mockResolvedValue([]);
    listAccountMentions.mockResolvedValue([
      { name: "anna@example.com", google: true, microsoft: true },
      { name: "ben@example.com", google: false, microsoft: true },
    ]);
    render(<Composer disabled={false} onSend={vi.fn()} />);
    const input = screen.getByPlaceholderText(/Ask anything/) as HTMLTextAreaElement;
    type(input, "the rent, @ann");
    await waitFor(() => expect(screen.getAllByRole("option")).toHaveLength(2));
    const group = screen.getByRole("group", { name: "Only files from" });
    expect(group.textContent).toContain("Google Drive, OneDrive");

    type(input, "the rent, @anna@exa");
    expect(screen.getAllByRole("option")).toHaveLength(1);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(input.value).toBe("the rent, @anna@example.com ");
  });
});
