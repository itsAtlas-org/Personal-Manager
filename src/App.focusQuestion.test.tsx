// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// A question from the Focus box goes to a chat of its own without passing the send queue. What is typed
// in that chat while its answer arrives has to wait for it all the same: Rust would delete the question
// for having no answer yet (lib/chatAnswering). Over App itself, as it is App that tells the two apart.

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  asked: [] as { convId: number; text: string; web: unknown; finish: () => void }[],
  nextId: 7,
  navigate: vi.fn<(to: { view: string; question?: string }) => void>(),
}));

vi.mock("./lib/ipc", async (importOriginal) => {
  const real = await importOriginal<Record<string, unknown>>();
  const stub = Object.fromEntries(
    Object.keys(real).map((k) => [
      k,
      k.startsWith("on")
        ? () => Promise.resolve(() => {})
        : () => Promise.resolve(/^(list|get.*s$)/.test(k) ? [] : null),
    ]),
  );
  return {
    ...stub,
    aiProviderStatus: async () => ({
      onboarding_done: true,
      has_cloud_key: true,
      local_configured: false,
    }),
    getSettings: async () => null,
    assistantWaiting: async () => [],
    dueEventReminders: async () => [],
    whatAddsUp: async () => [],
    routeFocusInput: async (text: string) => ({ kind: "ask", text }),
    onMainNavigate: async (handler: (to: { view: string; question?: string }) => void) => {
      m.navigate.mockImplementation(handler);
      return () => {};
    },
    createConversation: async () => ({ id: m.nextId++, title: "", project: null }),
    webSearchState: async () => ({ enabled: true, key: "present" }),
    // `rest`, from the event callback on: the Web toggle's yes is the last of them.
    sendMessage: (convId: number, text: string, ...rest: unknown[]) =>
      new Promise<void>((finish) => m.asked.push({ convId, text, web: rest[5], finish })),
  };
});

import App from "./App";
import { CapabilityProvider } from "./lib/capabilities";
import { ThemeProvider, UserTimeProvider } from "./theme";

beforeEach(() => {
  m.asked = [];
  m.nextId = 7;
  Element.prototype.scrollIntoView = vi.fn();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  render(
    <ThemeProvider>
      <UserTimeProvider surface="main">
        <CapabilityProvider>
          <App />
        </CapabilityProvider>
      </UserTimeProvider>
    </ThemeProvider>,
  );
});
afterEach(async () => {
  await act(async () => m.asked.forEach((a) => a.finish()));
  cleanup();
  vi.unstubAllGlobals();
});

const askFocus = async (text: string) => {
  const box = await screen.findByPlaceholderText(/^Ask/);
  fireEvent.change(box, { target: { value: text } });
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Go" })));
};
const typeInChat = async (text: string) => {
  const composer = document.querySelector('[data-help="chat-composer"] textarea')!;
  fireEvent.change(composer, { target: { value: text } });
  await act(async () => fireEvent.keyDown(composer, { key: "Enter" }));
};
const tab = async (id: string) => {
  const at = `nav [data-nav-id="${id}"] button`;
  await vi.waitFor(() => expect(document.querySelector(at)).toBeTruthy());
  await act(async () => fireEvent.click(document.querySelector(at)!));
};

describe("a question from the Focus box", () => {
  it("is answered before what is typed after it is sent", async () => {
    await askFocus("Which slate for the shed?");
    await vi.waitFor(() => expect(m.asked).toHaveLength(1));
    await typeInChat("And how much of it?");
    expect(m.asked.map((a) => a.text)).toEqual(["Which slate for the shed?"]);
    expect(document.querySelector('[data-help="chat-queue"]')?.textContent).toContain(
      "And how much of it?",
    );

    await act(async () => m.asked[0].finish());
    await vi.waitFor(() => expect(m.asked).toHaveLength(2));
    expect(m.asked[1]).toMatchObject({ convId: 7, text: "And how much of it?" });
  });

  it("goes at once, whatever another chat is waiting for", async () => {
    await tab("chat");
    await typeInChat("A slow one");
    await vi.waitFor(() => expect(m.asked).toHaveLength(1));
    await tab("focus");
    await askFocus("Which slate for the shed?");
    await vi.waitFor(() => expect(m.asked).toHaveLength(2));
    expect(m.asked.map((a) => a.convId)).toEqual([7, 8]);
  });

  // The toggle is in the composer, so it can only mean what the composer sends.
  it("never searches the web, though Web is on for what is typed after it", async () => {
    await tab("chat");
    await vi.waitFor(() => expect(screen.getByRole("button", { name: "Web" })).toBeTruthy());
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Web" })));
    await typeInChat("What did they announce?");
    await typeInChat("And before that?");
    await vi.waitFor(() => expect(m.asked).toHaveLength(1));
    await act(async () => m.asked[0].finish());
    await vi.waitFor(() => expect(m.asked).toHaveLength(2));
    await tab("focus");
    await askFocus("Which slate for the shed?");
    await vi.waitFor(() => expect(m.asked).toHaveLength(3));
    expect(m.asked.map((a) => a.web)).toEqual(["on", "off", "off"]);
  });
});

describe("a question from the briefing window's Focus box", () => {
  it("is asked in a chat of its own, in the main window", async () => {
    await screen.findByPlaceholderText(/^Ask/);
    await act(async () => m.navigate({ view: "chat", question: "What is due?" }));
    await vi.waitFor(() => expect(m.asked).toHaveLength(1));
    expect(m.asked[0]).toMatchObject({ convId: 7, text: "What is due?" });
    expect(document.querySelector('[data-help="chat-composer"]')).toBeTruthy();
  });

  it("waits for a dialog that is open, and is not lost", async () => {
    await screen.findByPlaceholderText(/^Ask/);
    await act(async () => fireEvent.keyDown(window, { key: "k", ctrlKey: true }));
    const palette = await screen.findByRole("dialog");
    await act(async () => m.navigate({ view: "chat", question: "What is due?" }));
    expect(m.asked).toHaveLength(0);
    await act(async () => fireEvent.keyDown(palette.querySelector("input")!, { key: "Escape" }));
    await vi.waitFor(() => expect(m.asked).toHaveLength(1));
  });
});
