// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// One press of Send asks the model once. Each request may be paid for, so it is counted where it leaves
// the page, over the real queue, the real chat stream and the chips on screen, as a chat wires them.
// The failure used to be seen by none of the three on its own: the queue stalled, which gave the chips
// a new `onHold`, whose clean-up let go of the old one, which sent the failed message again.

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatEvent } from "../lib/types";

interface Request {
  convId: number;
  text: string;
  tell: (e: ChatEvent) => void;
  finish: () => void;
  fail: (why: string) => void;
}
const model = vi.hoisted(() => ({ asked: [] as unknown[] }));
const asked = model.asked as Request[];

vi.mock("../lib/capabilities", () => ({ useDevMode: () => ({ devMode: false }) }));
vi.mock("../lib/ipc", () => ({
  sendMessage: (convId: number, text: string, tell: (e: ChatEvent) => void) =>
    new Promise<void>((finish, fail) => model.asked.push({ convId, text, tell, finish, fail })),
}));
vi.mock("../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({ system: "daybook", mode: "dark", accent: "ink", depth: "standard" }),
}));

import { answering, whileAnswering } from "../lib/chatAnswering";
import { useChatStream } from "../lib/useChatStream";
import { useSendQueue } from "../lib/useSendQueue";
import { QueuedMessages } from "./QueuedMessages";

let chat: ReturnType<typeof useChatStream>;
let queue: ReturnType<typeof useSendQueue>;

/** A chat as App and ProjectView hold one: the hooks outlive the pane the chips are drawn in. */
function Chat({ convId, shown = true }: { convId: number; shown?: boolean }) {
  chat = useChatStream(() => convId);
  queue = useSendQueue(
    (text) => whileAnswering(convId, () => chat.send(convId, text)),
    () => answering(convId),
  );
  return shown ? (
    <QueuedMessages
      queued={queue.queued}
      stalled={queue.stalled}
      failedId={queue.failedId}
      onRemove={queue.remove}
      onEdit={queue.edit}
      onHold={queue.hold}
      onResume={queue.resume}
    />
  ) : null;
}

const send = (text: string) => act(async () => void queue.enqueue(text));
/** The `n`th request's reply stops half-way: what had arrived, then the reason, as Rust sends them. */
const cutOff = (n: number, why = "The reply stopped before it was finished.") =>
  act(async () => {
    asked[n].tell({ type: "token", text: "Take the grey" });
    asked[n].tell({ type: "error", message: why });
    asked[n].fail(why);
  });
const texts = () => asked.map((r) => r.text);

beforeEach(() => {
  asked.length = 0;
});
afterEach(async () => {
  cleanup();
  // Nothing is left under way for the next test's chat of the same number.
  await act(async () => asked.forEach((r) => r.finish()));
});

describe("one press of Send, one request", () => {
  it.each([
    ["cut off", "The reply stopped before it was finished."],
    [
      "refused by a vault change that failed",
      "PM couldn't keep this reply. A change to your vault didn't finish. Restart PM, which puts the " +
        "vault back as it was before the change, then try again.",
    ],
  ])("when the reply is %s, and what had arrived stays", async (_, why) => {
    render(<Chat convId={1} />);
    await send("Which slate?");
    await cutOff(0, why);
    expect(texts()).toEqual(["Which slate?"]);
    expect(chat.unsavedIn(1)).toBe("Take the grey");
    expect(chat.error).toBe(why);
    expect(screen.getByText("That didn’t send, so the rest are still waiting.")).toBeTruthy();

    // A second press is a second request, and only then.
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Try again" })));
    expect(texts()).toEqual(["Which slate?", "Which slate?"]);
  });

  it("with several waiting: the first fails, none of the others go", async () => {
    render(<Chat convId={1} />);
    await send("one");
    await send("two");
    await send("three");
    await cutOff(0);
    expect(texts()).toEqual(["one"]);
    expect(queue.queued.map((m) => m.text)).toEqual(["one", "two", "three"]);
    // Each once from there, in order.
    await act(async () => queue.resume());
    for (const n of [1, 2, 3]) await act(async () => asked[n].finish());
    expect(texts()).toEqual(["one", "one", "two", "three"]);
    expect(queue.queued).toEqual([]);
  });

  it("when it fails after the person has gone to another chat", async () => {
    const { rerender } = render(<Chat convId={1} />);
    await send("Which slate?");
    rerender(<Chat convId={2} />);
    act(() => {
      chat.clearTransient();
      queue.clear();
    });
    await cutOff(0);
    expect(texts()).toEqual(["Which slate?"]);
    expect(queue.queued).toEqual([]);
  });

  it("when the chat goes off screen meanwhile, and comes back", async () => {
    const { rerender } = render(<Chat convId={1} />);
    await send("Which slate?");
    await send("And the price?");
    rerender(<Chat convId={1} shown={false} />);
    await cutOff(0);
    rerender(<Chat convId={1} />);
    expect(texts()).toEqual(["Which slate?"]);
    rerender(<Chat convId={1} shown={false} />);
    expect(texts()).toEqual(["Which slate?"]);
    expect(queue.queued.map((m) => m.text)).toEqual(["Which slate?", "And the price?"]);
  });

  it("when an edit was open as it failed", async () => {
    render(<Chat convId={1} />);
    await send("one");
    await send("two");
    fireEvent.click(screen.getByRole("button", { name: 'Edit "two"' }));
    await cutOff(0);
    await act(async () => fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" }));
    expect(texts()).toEqual(["one"]);
  });

  it("under StrictMode too", async () => {
    render(
      <StrictMode>
        <Chat convId={1} />
      </StrictMode>,
    );
    await send("Which slate?");
    await cutOff(0);
    expect(texts()).toEqual(["Which slate?"]);
  });
});

// Asked from the Focus box, or again from a "not working" card. Rust takes a question that has no answer
// yet for the leftover of a failed send, and deletes it when the next one comes.
describe("while a question that didn't come through the queue is being answered", () => {
  /** Ask past the queue, as those two do. */
  const askPast = (convId: number, text: string) =>
    act(async () => void whileAnswering(convId, () => chat.send(convId, text)));

  it("keeps a message for that chat on screen, and sends it once the answer is in", async () => {
    render(<Chat convId={1} />);
    await askPast(1, "Which slate?");
    await send("And how much?");
    await send("From where?");
    expect(texts()).toEqual(["Which slate?"]);
    expect(queue.queued.map((m) => m.text)).toEqual(["And how much?", "From where?"]);
    await act(async () => asked[0].finish());
    expect(texts()).toEqual(["Which slate?", "And how much?"]);
    await act(async () => asked[1].finish());
    expect(texts()).toEqual(["Which slate?", "And how much?", "From where?"]);
  });

  it("holds it back when there was no answer, until the person says so", async () => {
    render(<Chat convId={1} />);
    await askPast(1, "Which slate?");
    await send("And how much?");
    await cutOff(0);
    expect(texts()).toEqual(["Which slate?"]);
    expect(chat.unsavedIn(1)).toBe("Take the grey");
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Continue queue" })));
    expect(texts()).toEqual(["Which slate?", "And how much?"]);
  });

  it("lets go of another chat's messages at once, and still waits on coming back", async () => {
    const { rerender } = render(<Chat convId={1} />);
    const open = (convId: number) => {
      rerender(<Chat convId={convId} />);
      act(() => {
        chat.clearTransient();
        queue.clear();
      });
    };
    await askPast(1, "Which slate?");
    await send("And how much?");
    open(2);
    await send("Something else");
    expect(texts()).toEqual(["Which slate?", "Something else"]);
    await act(async () => asked[1].finish());
    open(1);
    await send("And how much, again?");
    expect(texts()).toEqual(["Which slate?", "Something else"]);
    await act(async () => asked[0].finish());
    expect(texts()).toEqual(["Which slate?", "Something else", "And how much, again?"]);
  });

  it("a chat left behind without an answer doesn't stop the next one", async () => {
    const { rerender } = render(<Chat convId={1} />);
    await askPast(1, "Which slate?");
    await send("And how much?");
    rerender(<Chat convId={2} />);
    act(() => {
      chat.clearTransient();
      queue.clear();
    });
    await send("Something else");
    await send("And another");
    await cutOff(0);
    expect(queue.stalled).toBe(false);
    await act(async () => asked[1].finish());
    expect(texts()).toEqual(["Which slate?", "Something else", "And another"]);
  });

  it("can be asked while another chat's answer is under way", async () => {
    render(<Chat convId={1} />);
    await send("A slow one");
    await askPast(2, "From the Focus box");
    expect(texts()).toEqual(["A slow one", "From the Focus box"]);
  });
});

describe("the chips", () => {
  const chips = (onHold: (on: boolean) => void) => (
    <QueuedMessages
      queued={[
        { id: 1, text: "one", web: "off" },
        { id: 2, text: "two", web: "on" },
        { id: 3, text: "three", web: "auto" },
      ]}
      stalled={false}
      failedId={null}
      onRemove={() => {}}
      onEdit={() => {}}
      onHold={onHold}
      onResume={() => {}}
    />
  );

  it("says which waiting message will search the web", () => {
    render(chips(() => {}));
    const rows = [...document.querySelectorAll('[data-help="chat-queue"] li')];
    expect(rows.map((r) => r.textContent)).toEqual([
      expect.stringMatching(/^Queued ?one/),
      expect.stringMatching(/^Queued · web ?two/),
      // Left to PM, nothing is promised either way.
      expect.stringMatching(/^Queued ?three/),
    ]);
  });

  it("let go of their hold when they leave the screen, not when they are only given another `onHold`", () => {
    const [first, second] = [vi.fn(), vi.fn()];
    const { rerender, unmount } = render(chips(first));
    rerender(chips(second));
    expect(first).not.toHaveBeenCalled();
    unmount();
    expect(first).not.toHaveBeenCalled();
    expect(second.mock.calls).toEqual([[false]]);
  });
});
