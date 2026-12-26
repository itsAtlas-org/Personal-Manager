// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// What the card's three buttons do, wired as the app wires them: an offer re-sends to exactly that
// model; "from now on" puts that row first in Chat's list (one list edit) and then re-sends as an
// ordinary send; one click at a time (a second one while the list is being written must not send the
// reply twice); a refused edit shows the error and sends nothing.

import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { answering } from "./chatAnswering";
import type { EntryRef, NotWorkingInfo, NotWorkingOffer } from "./types";
import type { NotWorkingState } from "./useChatStream";
import { useNotWorkingActions } from "./useNotWorkingActions";
import { useSendQueue } from "./useSendQueue";

const gemini: NotWorkingOffer = {
  key: "gemini:gemini/gemini-3.5-flash",
  provider: "gemini",
  model: "gemini/gemini-3.5-flash",
  label: "Gemini 3.5 Flash",
  company: "Google",
  data_note: "Google gets this reply.",
  kind: "other_company",
};

const info: NotWorkingInfo = {
  turn_id: 4,
  class: "busy",
  headline: "Claude isn't working right now",
  reason: "Anthropic is busy.",
  detail: null,
  reassurance: "Nothing was sent anywhere else.",
  offers: [gemini],
  can_edit_list: true,
  limit: null,
  tried: [{ provider: "anthropic", model: "anthropic/claude-sonnet-5-5" }],
};
const card: NotWorkingState = { convId: 3, text: "hello", web: false, info };

function setup(over: { promote?: (entry: EntryRef) => Promise<unknown> } = {}) {
  const order: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  // `promoteEntry("chat", provider, model)` in the app: ONE list edit, so one call.
  const promote =
    over.promote ??
    vi.fn(async (entry: EntryRef) => {
      order.push(`promote ${entry.provider} ${entry.model}`);
      await gate;
    });
  const resend = vi.fn(async () => true);
  const setError = vi.fn();
  const settled = vi.fn(async () => {});
  const focusComposer = vi.fn();
  const refreshSettings = vi.fn();
  const dropFailedSend = vi.fn();
  const hook = renderHook(() =>
    useNotWorkingActions({
      card,
      promote,
      resend,
      setError,
      settled,
      refreshSettings,
      focusComposer,
      dropFailedSend,
    }),
  );
  return {
    hook,
    order,
    release,
    promote,
    resend,
    setError,
    settled,
    focusComposer,
    refreshSettings,
    dropFailedSend,
  };
}

describe("useNotWorkingActions", () => {
  it("an offer click re-sends this reply to exactly that model, once, and moves focus to the composer", async () => {
    const t = setup();
    await act(async () => {
      await t.hook.result.current.use(gemini, false);
    });
    expect(t.resend).toHaveBeenCalledTimes(1);
    expect(t.resend).toHaveBeenCalledWith(card, { provider: "gemini", model: gemini.model });
    expect(t.promote).not.toHaveBeenCalled();
    expect(t.focusComposer).toHaveBeenCalledTimes(1);
    expect(t.settled).toHaveBeenCalledWith(3);
  });

  // What is typed meanwhile waits for it (useSendQueue), as Rust would delete the re-sent question.
  it("the chat has an answer under way until the re-send is over and read again", async () => {
    const t = setup();
    const steps: [string, boolean][] = [];
    const note = (step: string) => steps.push([step, answering(3) !== undefined]);
    t.resend.mockImplementation(async () => {
      await Promise.resolve();
      note("resend");
      return false;
    });
    t.settled.mockImplementation(async () => {
      await Promise.resolve();
      note("settled");
    });
    let was: Promise<boolean> | undefined;
    await act(async () => {
      const click = t.hook.result.current.use(gemini, false);
      was = answering(3);
      await click;
    });
    note("after");
    expect(steps).toEqual([
      ["resend", true],
      ["settled", true],
      ["after", false],
    ]);
    // And says there was no answer.
    expect(await was).toBe(false);
  });

  it("'from now on' puts the row first in Chat's list, then re-sends to that one row (never an ordinary walk that could re-ask the row that just refused)", async () => {
    const t = setup();
    t.release();
    await act(async () => {
      await t.hook.result.current.use(gemini, true);
    });
    expect(t.order).toEqual(["promote gemini gemini/gemini-3.5-flash"]);
    expect(t.refreshSettings).toHaveBeenCalled();
    expect(t.resend).toHaveBeenCalledTimes(1);
    expect(t.resend).toHaveBeenCalledWith(card, { provider: "gemini", model: gemini.model });
  });

  it("a second click while the settings are being written sends nothing more", async () => {
    const t = setup();
    let first!: Promise<void>;
    await act(async () => {
      first = t.hook.result.current.use(gemini, true);
      // A double click, and a click on the other button of the same offer.
      void t.hook.result.current.use(gemini, true);
      void t.hook.result.current.use(gemini, false);
    });
    expect(t.hook.result.current.busy).toBe(true);
    expect(t.resend).not.toHaveBeenCalled();
    t.release();
    await act(async () => {
      await first;
    });
    expect(t.resend).toHaveBeenCalledTimes(1);
    expect(t.promote).toHaveBeenCalledTimes(1);
    expect(t.hook.result.current.busy).toBe(false);
    // Once it has settled, the card (if it is still there) can be clicked again.
    await act(async () => {
      await t.hook.result.current.use(gemini, false);
    });
    expect(t.resend).toHaveBeenCalledTimes(2);
  });

  it("a list edit that is refused shows its error, sends nothing, and leaves focus alone", async () => {
    const t = setup({
      promote: vi.fn(async () => {
        throw new Error("Gemini is paused where you are.");
      }),
    });
    await act(async () => {
      await t.hook.result.current.use(gemini, true);
    });
    expect(t.setError).toHaveBeenCalledWith("Error: Gemini is paused where you are.");
    expect(t.resend).not.toHaveBeenCalled();
    expect(t.focusComposer).not.toHaveBeenCalled();
    expect(t.hook.result.current.busy).toBe(false);
  });

  it("does nothing when there is no card", async () => {
    const resend = vi.fn(async () => true);
    const hook = renderHook(() =>
      useNotWorkingActions({
        card: null,
        promote: vi.fn(async () => {}),
        resend,
        setError: vi.fn(),
        settled: vi.fn(async () => {}),
        refreshSettings: vi.fn(),
        focusComposer: vi.fn(),
        dropFailedSend: vi.fn(),
      }),
    );
    await act(async () => {
      await hook.result.current.use(gemini, false);
    });
    expect(resend).not.toHaveBeenCalled();
  });

  it("a refused 'from now on' keeps the failed message queued; a click that re-sends takes it off", async () => {
    const refused = setup({
      promote: vi.fn(async () => {
        throw new Error("no");
      }),
    });
    await act(async () => {
      await refused.hook.result.current.use(gemini, true);
    });
    expect(refused.dropFailedSend).not.toHaveBeenCalled();
    const t = setup();
    await act(async () => {
      await t.hook.result.current.use(gemini, false);
    });
    expect(t.dropFailedSend).toHaveBeenCalledTimes(1);
  });

  // The queue's own "Try again" and the next typed message both re-send the failed head. The card's
  // click already re-sends it, so the head has to be gone or the same question is paid for twice.
  describe.each([
    ["an offer click", false],
    ["'from now on'", true],
  ])("with the real send queue, after %s", (_name, fromNowOn) => {
    function wired() {
      const sent: string[] = [];
      const resend = vi.fn(async () => true);
      const hook = renderHook(() => {
        // The composer's send: it fails (a carded failure reports not-ok), as App's handleSend does.
        const queue = useSendQueue(async (text) => {
          sent.push(text);
          return false;
        });
        const actions = useNotWorkingActions({
          card,
          promote: vi.fn(async () => {}),
          resend,
          setError: vi.fn(),
          settled: vi.fn(async () => {}),
          refreshSettings: vi.fn(),
          focusComposer: vi.fn(),
          dropFailedSend: () => {
            if (queue.failedId != null) queue.remove(queue.failedId);
          },
        });
        return { queue, actions };
      });
      return { hook, sent, resend };
    }

    it("leaves no stale 'Try again' chip, and a later message does not re-send the failed one", async () => {
      const w = wired();
      await act(async () => {
        w.hook.result.current.queue.enqueue("hello");
      });
      expect(w.hook.result.current.queue.stalled).toBe(true);
      expect(w.hook.result.current.queue.failedId).not.toBeNull();
      await act(async () => {
        await w.hook.result.current.actions.use(gemini, fromNowOn);
      });
      expect(w.hook.result.current.queue.failedId).toBeNull();
      expect(w.hook.result.current.queue.queued).toEqual([]);
      expect(w.hook.result.current.queue.stalled).toBe(false);
      // Typing something new now sends only that.
      await act(async () => {
        w.hook.result.current.queue.enqueue("next one");
      });
      expect(w.sent).toEqual(["hello", "next one"]);
    });
  });
});
