// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A project's chat can be open in the project and in the Chats tab, each with a send queue of its own.
// Rust deletes a question that has no answer yet when the next one comes, so neither may send into a
// chat the other is having answered.

import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const sent = vi.hoisted(() => [] as { convId: number; text: string; finish: () => void }[]);
vi.mock("./capabilities", () => ({ useDevMode: () => ({ devMode: false }) }));
vi.mock("./ipc", () => ({
  createConversation: vi.fn(async () => ({ id: 5, title: "", project: "Shed" })),
  deleteConversation: vi.fn(async () => {}),
  getMessages: vi.fn(async () => []),
  listConversations: vi.fn(async () => []),
  sendMessage: (convId: number, text: string) =>
    new Promise<void>((finish) => sent.push({ convId, text, finish })),
  setConversationProject: vi.fn(async () => {}),
}));

import { answering, whileAnswering } from "./chatAnswering";
import { useProjectChat } from "./useProjectChat";

beforeEach(() => void (sent.length = 0));

async function open() {
  const { result } = renderHook(() => useProjectChat("Shed"));
  await act(async () => result.current.openConversation(5));
  return result;
}
const texts = () => sent.map((s) => s.text);

describe("a project's chat, open somewhere else too", () => {
  it("waits for an answer asked for there", async () => {
    const pane = await open();
    let finish: (ok: boolean) => void = () => {};
    void whileAnswering(5, () => new Promise((resolve) => (finish = resolve)));
    await act(async () => void pane.current.queue.enqueue("How much slate?"));
    expect(texts()).toEqual([]);
    expect(pane.current.queue.queued.map((m) => m.text)).toEqual(["How much slate?"]);
    await act(async () => finish(true));
    expect(texts()).toEqual(["How much slate?"]);
    await act(async () => sent[0].finish());
  });

  it("says when it is having one answered itself", async () => {
    const pane = await open();
    await act(async () => void pane.current.queue.enqueue("Which slate?"));
    expect(texts()).toEqual(["Which slate?"]);
    expect(answering(5)).toBeDefined();
    expect(answering(6)).toBeUndefined();
    await act(async () => sent[0].finish());
    expect(answering(5)).toBeUndefined();
  });
});
