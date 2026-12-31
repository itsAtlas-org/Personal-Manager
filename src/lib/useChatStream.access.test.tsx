// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// PM asks before a chat sees any of the person's data (#1442). The refusal that carries the question isn't
// an error, the same message goes again once it is answered, and leaving the chat holds nothing up.

import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatEvent } from "./types";

type Send = { text: string; event: (e: ChatEvent) => void; end: (why?: string) => void };
const h = vi.hoisted(() => ({ sends: [] as unknown[] }));
const sends = h.sends as Send[];

vi.mock("./capabilities", () => ({ useDevMode: () => ({ devMode: false }) }));
vi.mock("./ipc", () => ({
  sendMessage: vi.fn(
    (_c: number, text: string, event: (e: ChatEvent) => void) =>
      new Promise<void>((resolve, reject) => {
        h.sends.push({ text, event, end: (why?: string) => (why ? reject(why) : resolve()) });
      }),
  ),
  answerChatAccess: vi.fn(() => Promise.resolve([])),
  setChatAccessRule: vi.fn(() => Promise.resolve([])),
}));

import { answerChatAccess, sendMessage, setChatAccessRule } from "./ipc";
import { useChatStream } from "./useChatStream";

let onScreen: number | null;
beforeEach(() => {
  onScreen = 1;
  sends.length = 0;
  vi.clearAllMocks();
});

const asked: ChatEvent = { type: "ask_access", areas: ["calendar", "people"], project: null };
const done: ChatEvent = {
  type: "done",
  message_id: 42,
  content: "At ten.",
  citations: [],
  served_by: "cloud",
  on_battery: false,
};

/** Send one message and have PM ask about it. */
async function askedAbout() {
  const hook = renderHook(() => useChatStream(() => onScreen));
  let result: boolean | undefined;
  await act(async () => {
    void hook.result.current.send(1, "When do I meet Ada?", { web: "on" }).then((ok) => {
      result = ok;
    });
  });
  await act(async () => {
    sends[0].event(asked);
    sends[0].end("PM asked what this chat may see before answering.");
  });
  return { hook, ended: () => result };
}

describe("a chat that needs something of PM", () => {
  it("asks, shows no error, and waits", async () => {
    const { hook, ended } = await askedAbout();
    expect(hook.result.current.askIn(1)).toMatchObject({ areas: ["calendar", "people"] });
    expect(hook.result.current.askIn(2)).toBeNull();
    expect(hook.result.current.error).toBeNull();
    expect(hook.result.current.streaming).toBeNull();
    expect(hook.result.current.sending).toBe(true);
    expect(ended()).toBeUndefined();
    expect(sends).toHaveLength(1);
  });

  it("sends the same message again once answered, and says where PM looked", async () => {
    const { hook, ended } = await askedAbout();
    await act(async () => {
      const again = await hook.result.current.answerAccess(1, {
        grant: ["calendar"],
        refuse: ["people"],
        everyChat: false,
      });
      expect(again).toBeNull();
    });
    expect(answerChatAccess).toHaveBeenCalledWith(1, ["calendar"], true);
    expect(answerChatAccess).toHaveBeenCalledWith(1, ["people"], false);
    expect(hook.result.current.askIn(1)).toBeNull();
    expect(sends).toHaveLength(2);
    expect(vi.mocked(sendMessage).mock.calls[1].slice(3)).toEqual(
      vi.mocked(sendMessage).mock.calls[0].slice(3),
    );
    expect(sends[1].text).toBe("When do I meet Ada?");
    // One bubble of it, not two.
    expect(hook.result.current.messages).toHaveLength(1);
    await act(async () => {
      sends[1].event({ type: "looked_in", parts: ["Calendar"], mails: [] });
      sends[1].event(done);
      sends[1].end();
    });
    expect(ended()).toBe(true);
    expect(hook.result.current.lookedIn[42]).toEqual({ parts: ["Calendar"], mails: [] });
  });

  it("keeps an answer for every chat as the rule, and what was left out of a yes here", async () => {
    const { hook } = await askedAbout();
    await act(async () => {
      await hook.result.current.answerAccess(1, {
        grant: ["calendar"],
        refuse: ["people"],
        everyChat: true,
      });
    });
    expect(setChatAccessRule).toHaveBeenCalledExactlyOnceWith(["calendar"], "always");
    expect(answerChatAccess).toHaveBeenCalledExactlyOnceWith(1, ["people"], false);
  });

  it("keeps a no for every chat as never", async () => {
    const { hook } = await askedAbout();
    await act(async () => {
      await hook.result.current.answerAccess(1, {
        grant: [],
        refuse: ["calendar", "people"],
        everyChat: true,
      });
    });
    expect(setChatAccessRule).toHaveBeenCalledExactlyOnceWith(["calendar", "people"], "never");
    expect(sends).toHaveLength(2);
  });

  it("goes on asking when PM couldn't keep the answer", async () => {
    vi.mocked(answerChatAccess).mockRejectedValueOnce("The vault is locked.");
    const { hook } = await askedAbout();
    await act(async () => {
      await expect(
        hook.result.current.answerAccess(1, { grant: ["calendar"], refuse: [], everyChat: false }),
      ).rejects.toBe("The vault is locked.");
    });
    expect(hook.result.current.askIn(1)).not.toBeNull();
    expect(sends).toHaveLength(1);
  });

  it("lets go when the person leaves, and hands the message back when they answer later", async () => {
    const { hook, ended } = await askedAbout();
    await act(async () => {
      onScreen = 2;
      hook.result.current.clearTransient();
    });
    // The queue goes on with the next chat, and the question is still there for this one.
    expect(ended()).toBe(false);
    expect(hook.result.current.error).toBeNull();
    onScreen = 1;
    expect(hook.result.current.askIn(1)).not.toBeNull();
    await act(async () => {
      const again = await hook.result.current.answerAccess(1, {
        grant: ["calendar", "people"],
        refuse: [],
        everyChat: false,
      });
      expect(again).toEqual({ text: "When do I meet Ada?", web: "on" });
    });
    expect(hook.result.current.askIn(1)).toBeNull();
    expect(hook.result.current.messages).toEqual([]);
    expect(sends).toHaveLength(1);
  });

  it("drops the question when another message is sent instead", async () => {
    const { hook } = await askedAbout();
    await act(async () => hook.result.current.clearTransient());
    await act(async () => {
      void hook.result.current.send(1, "Never mind.");
    });
    expect(hook.result.current.askIn(1)).toBeNull();
  });
});
