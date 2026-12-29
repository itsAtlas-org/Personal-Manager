// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The Focus box on its own, as both its hosts use it: what is handed over, what is kept, and what is
// still there when the box comes back.

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FocusRoute } from "../lib/types";

const m = vi.hoisted(() => ({
  route: null as unknown,
  resolveFlag: vi.fn<(id: number) => Promise<void>>(async () => {}),
}));
vi.mock("../lib/ipc", () => ({
  routeFocusInput: async () => m.route,
  resolveFlag: m.resolveFlag,
  addPreference: vi.fn(async () => {}),
  getPref: async () => null,
  setPref: async () => {},
}));

import { FocusBox } from "./FocusBox";
import { ThemeProvider } from "../theme";

const onAsk = vi.fn<(text: string) => void | Promise<void>>();
const onOpenProject = vi.fn<(project: string) => void | Promise<void>>();
const onResolved = vi.fn();

const show = (compact = false) =>
  render(
    <ThemeProvider>
      <FocusBox
        onAsk={onAsk}
        onOpenProject={onOpenProject}
        onResolved={onResolved}
        compact={compact}
      />
    </ThemeProvider>,
  );
const line = () => screen.getByLabelText("Tell PM what changed, or ask") as HTMLInputElement;
const type = async (text: string, route: FocusRoute) => {
  m.route = route;
  fireEvent.change(line(), { target: { value: text } });
  await act(async () => fireEvent.keyDown(line(), { key: "Enter" }));
};

beforeEach(() => {
  localStorage.clear();
  onAsk.mockReset();
  onOpenProject.mockReset();
  onResolved.mockReset();
  m.resolveFlag.mockClear();
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
});
afterEach(() => {
  // The line outlives the box on purpose, so the next test starts from an empty one.
  if (screen.queryByRole("button", { name: "Cancel" }))
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  if (screen.queryByLabelText("Tell PM what changed, or ask"))
    fireEvent.change(line(), { target: { value: "" } });
  cleanup();
});

describe("the Focus box", () => {
  it("marks nothing done before the yes, and says so once it has", async () => {
    show();
    await type("the pitch is done", { kind: "resolve", flag_id: 4, label: "Atlas: pitch" });
    expect(m.resolveFlag).not.toHaveBeenCalled();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Mark done" })));
    expect(m.resolveFlag).toHaveBeenCalledWith(4);
    expect(onResolved).toHaveBeenCalledOnce();
    expect(screen.getByRole("status").textContent).toBe("Marked done: Atlas: pitch");
    expect(line().value).toBe("");
  });

  it("empties the line once a question or a project has been handed over", async () => {
    show();
    await type("what is due?", { kind: "ask", text: "what is due?" });
    expect(onAsk).toHaveBeenCalledWith("what is due?");
    expect(line().value).toBe("");
    await type("open Atlas", { kind: "edit", project: "Atlas" });
    expect(onOpenProject).toHaveBeenCalledWith("Atlas");
    expect(line().value).toBe("");
  });

  it("keeps the line, and says why, when the question was refused", async () => {
    onAsk.mockRejectedValue("PM is locked: unlock it first");
    show(true);
    await type("what is due?", { kind: "ask", text: "what is due?" });
    expect(line().value).toBe("what is due?");
    expect(screen.getByRole("status").textContent).toBe("PM is locked: unlock it first");
  });

  it("keeps a half-typed line while it is off the page, and not one that has been asked", async () => {
    const first = show();
    fireEvent.change(line(), { target: { value: "half a thou" } });
    first.unmount();
    const second = show();
    expect(line().value).toBe("half a thou");
    // As on the Focus tab, where asking opens Chat and takes the box off the page.
    onAsk.mockImplementation(() => second.unmount());
    await type("what is due?", { kind: "ask", text: "what is due?" }).catch(() => {});
    show();
    expect(line().value).toBe("");
  });
});
