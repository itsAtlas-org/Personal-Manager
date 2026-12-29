// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The assistant's models in AI & Models: Background's until it is given its own, where what it reads goes
// always on screen, and a question before a local assistant follows a list that uses the cloud.

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const routeAssistantOwn = vi.fn();
vi.mock("../../lib/ipc", () => ({
  routeAssistantOwn: (own: boolean) => routeAssistantOwn(own),
}));
vi.mock("../../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({ system: "daybook", mode: "dark", accent: "ink", depth: "standard" }),
}));

import { localRow, orRow, routeView } from "../../lib/routeFixture";
import type { UseRoutes } from "../../lib/useRoutes";
import { AssistantModels } from "./AssistantModels";

const cloud = routeView([orRow("a/one")]);
const local = routeView([localRow()]);

function show(over: Partial<UseRoutes>, onError = vi.fn()) {
  const reload = vi.fn(() => Promise.resolve());
  const at = (o: Partial<UseRoutes>) => (
    <AssistantModels
      routes={{
        chat: cloud,
        background: cloud,
        assistant: cloud,
        assistantOwn: false,
        set: vi.fn(),
        reload,
        failed: false,
        ...o,
      }}
      dp={null}
      openRouterKey
      local={{ on: true, model: "llama3.2" }}
      onRoute={vi.fn()}
      onError={onError}
    />
  );
  const { rerender } = render(at(over));
  return { reload, onError, again: (o: Partial<UseRoutes>) => rerender(at(o)) };
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("AssistantModels", () => {
  it("is on Background's list until given its own, and says where that sends things", async () => {
    routeAssistantOwn.mockResolvedValue({});
    const { reload, again } = show({});
    expect(screen.getByText("The same as Background.")).toBeTruthy();
    expect(screen.getByText("What the assistant reads goes to OpenRouter.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Add a model/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Choose the assistant's own models" }));
    await waitFor(() => expect(reload).toHaveBeenCalled());
    expect(routeAssistantOwn).toHaveBeenCalledWith(true);
    // The pressed button is gone: focus lands on the section's heading.
    again({ assistantOwn: true });
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Assistant model" }));
    expect(screen.getByRole("button", { name: "Add a model to Assistant" })).toBeTruthy();
  });

  it("says Background still sends things when only the assistant is local", () => {
    show({ assistant: local, assistantOwn: true });
    expect(screen.getByText(/stays on this computer/)).toBeTruthy();
    expect(screen.getByText(/Background work still sends .* to OpenRouter/)).toBeTruthy();
  });

  it("asks before a local assistant follows a list that uses the cloud", async () => {
    routeAssistantOwn.mockResolvedValue({});
    show({ assistant: local, assistantOwn: true });
    fireEvent.click(screen.getByRole("button", { name: "Use the same as Background" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toMatch(/OpenRouter/);
    expect(routeAssistantOwn).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Use the same as Background" }));
    await waitFor(() => expect(routeAssistantOwn).toHaveBeenCalledWith(false));
  });

  it("doesn't ask when nothing new leaves the computer", async () => {
    routeAssistantOwn.mockResolvedValue({});
    show({ assistantOwn: true });
    fireEvent.click(screen.getByRole("button", { name: "Use the same as Background" }));
    await waitFor(() => expect(routeAssistantOwn).toHaveBeenCalledWith(false));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("shows a refusal and changes nothing", async () => {
    routeAssistantOwn.mockRejectedValue("no");
    const { reload, onError } = show({});
    fireEvent.click(screen.getByRole("button", { name: "Choose the assistant's own models" }));
    await waitFor(() => expect(onError).toHaveBeenCalledWith("no"));
    expect(reload).not.toHaveBeenCalled();
  });
});
