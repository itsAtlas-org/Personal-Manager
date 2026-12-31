// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { OpenAnywhereStatus } from "../../lib/types";

const ipc = vi.hoisted(() => ({
  getOpenAnywhere: vi.fn(),
  setOpenAnywhere: vi.fn(),
  changeOpenAnywhereKey: vi.fn(async () => {}),
  setCopilotKey: vi.fn(),
  onOpenAnywhereStatus: vi.fn(),
  getPref: vi.fn(async () => null),
  setPref: vi.fn(async () => {}),
}));
vi.mock("../../lib/ipc", () => ipc);
const desktop = vi.hoisted(() => ({ is: "linux" as "windows" | "mac" | "linux" }));
vi.mock("../../lib/setupGuide", async (real) => ({
  ...(await real<object>()),
  get PLATFORM() {
    return desktop.is;
  },
}));
vi.mock("../../lib/nav", async (real) => {
  const nav = await real<typeof import("../../lib/nav")>();
  return { ...nav, useNav: () => ({ resolved: { shown: nav.CORE_NAV, hidden: [] } }) };
});

import { ThemeProvider } from "../../theme";
import { OpenAnywhereSettings } from "./OpenAnywhereSettings";

const base: OpenAnywhereStatus = {
  enabled: false,
  target: "last",
  go: "there",
  accelerator: null,
  places: ["there", "here", "pointer"],
  method: "desktop",
  state: "off",
  key_label: "",
  can_change: false,
  error: null,
  command: "pm",
};
let now: OpenAnywhereStatus;
let changed: () => void;

async function show(status: Partial<OpenAnywhereStatus>) {
  now = { ...base, ...status };
  render(
    <ThemeProvider>
      <OpenAnywhereSettings />
    </ThemeProvider>,
  );
  await act(async () => {});
}

beforeEach(() => {
  desktop.is = "linux";
  ipc.getOpenAnywhere.mockImplementation(async () => now);
  ipc.setOpenAnywhere.mockImplementation(async (choice) => (now = { ...now, ...choice }));
  ipc.onOpenAnywhereStatus.mockImplementation(async (h: () => void) => {
    changed = h;
    return () => {};
  });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it("turns on, says it waits for the desktop, and shows the key the desktop kept", async () => {
  await show({});
  expect(screen.queryByTestId("open-key")).toBeNull();
  await act(async () =>
    fireEvent.click(screen.getByRole("switch", { name: "Open PM with a keyboard shortcut" })),
  );
  expect(ipc.setOpenAnywhere).toHaveBeenCalledWith({
    enabled: true,
    target: "last",
    go: "there",
    accelerator: null,
  });
  now = { ...now, state: "waiting" };
  await act(async () => changed());
  expect(screen.getByTestId("open-key").textContent).toMatch(/Waiting for your desktop/);
  now = { ...now, state: "ready", key_label: "Meta+Shift+P", can_change: true };
  await act(async () => changed());
  expect(screen.getByTestId("open-key").textContent).toBe("Meta+Shift+P");
  await act(async () =>
    fireEvent.click(screen.getByRole("button", { name: "Change the shortcut" })),
  );
  expect(ipc.changeOpenAnywhereKey).toHaveBeenCalledOnce();
});

it("keeps what it opens, and where PM comes up", async () => {
  await show({ enabled: true, state: "ready", key_label: "F9" });
  const select = screen.getByRole("combobox", { name: "What it opens" });
  await act(async () => fireEvent.change(select, { target: { value: "calendar-window" } }));
  expect(ipc.setOpenAnywhere).toHaveBeenLastCalledWith(
    expect.objectContaining({ target: "calendar-window", enabled: true }),
  );
  await act(async () => fireEvent.click(screen.getByText("On this desktop")));
  expect(ipc.setOpenAnywhere).toHaveBeenLastCalledWith(
    expect.objectContaining({ go: "here", target: "calendar-window" }),
  );
});

it("puts what is ticked in the small window, and keeps one piece ticked", async () => {
  await show({ enabled: true, target: "panel:briefing+assistant" });
  const box = (name: string) => screen.getByRole<HTMLInputElement>("checkbox", { name });
  const target = (word: string) =>
    expect(ipc.setOpenAnywhere).toHaveBeenLastCalledWith(expect.objectContaining({ target: word }));
  const press = (el: HTMLElement) => act(async () => void fireEvent.click(el));
  expect(box("Today's briefing").checked && box("The assistant").checked).toBe(true);
  await press(box("Upcoming, from your calendar"));
  target("panel:briefing+upcoming+assistant");
  await press(screen.getByText("Like texting"));
  target("panel:briefing+upcoming+assistant-texting");
  await press(box("The assistant"));
  target("panel:briefing+upcoming");
  expect(screen.queryByText("Like texting")).toBeNull();
  await press(box("Today's briefing"));
  target("panel:upcoming");
  expect(box("Upcoming, from your calendar").disabled).toBe(true);
  await press(screen.getByText("At the pointer"));
  expect(ipc.setOpenAnywhere).toHaveBeenLastCalledWith(
    expect.objectContaining({ go: "pointer", target: "panel:upcoming" }),
  );
  expect(screen.getByText("pm --open panel:upcoming")).toBeTruthy();
});

it("has no pieces to tick, and no pointer, for a tab", async () => {
  await show({ enabled: true, target: "calendar" });
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(screen.queryByText("At the pointer")).toBeNull();
});

it("gives the command instead of a switch where an app can't have a key", async () => {
  await show({ method: "command", places: ["there"], target: "focus" });
  expect(screen.queryByRole("switch")).toBeNull();
  expect(screen.getByText("pm --open focus")).toBeTruthy();
  expect(screen.queryByText("On this desktop")).toBeNull();
});

it("records a key on Windows, keeps Escape to itself, and says why one is refused", async () => {
  desktop.is = "windows";
  await show({ method: "keys", enabled: true, state: "no_key", places: ["there"] });
  const outside = vi.fn();
  window.addEventListener("keydown", outside);
  const record = () => fireEvent.click(screen.getByText("Record"));
  record();
  expect(screen.getByTestId("open-key").textContent).toMatch(/Press the key/);
  fireEvent.keyDown(document.body, { code: "Escape", key: "Escape" });
  expect(ipc.setOpenAnywhere).not.toHaveBeenCalled();
  expect(outside).not.toHaveBeenCalled();
  record();
  fireEvent.keyDown(document.body, { code: "ControlLeft", key: "Control", ctrlKey: true });
  ipc.setOpenAnywhere.mockRejectedValueOnce("Another app already uses that key.");
  await act(async () =>
    fireEvent.keyDown(document.body, { code: "KeyP", key: "p", ctrlKey: true, altKey: true }),
  );
  expect(ipc.setOpenAnywhere).toHaveBeenCalledWith(
    expect.objectContaining({ accelerator: "Ctrl+Alt+KeyP" }),
  );
  expect(screen.getByRole("alert").textContent).toMatch(/already uses that key/);
  await act(async () => fireEvent.click(screen.getByText("Use the Copilot key")));
  expect(ipc.setOpenAnywhere).toHaveBeenLastCalledWith(
    expect.objectContaining({ accelerator: "Shift+Super+F23" }),
  );
  window.removeEventListener("keydown", outside);
});

it("has KDE know the Copilot key, says what is left to do, and calls the key by its name", async () => {
  await show({
    enabled: true,
    state: "ready",
    key_label: "Meta+Shift",
    copilot: { on: false, after_login: false },
  });
  expect(screen.getByText(/takes the Copilot key for Meta\+Shift/)).toBeTruthy();
  ipc.setCopilotKey.mockImplementation(
    async (on: boolean) => (now = { ...now, copilot: { on, after_login: true } }),
  );
  const name = "Let KDE use the Copilot key";
  await act(async () => fireEvent.click(screen.getByRole("switch", { name })));
  expect(ipc.setCopilotKey).toHaveBeenCalledWith(true);
  expect(screen.getByText(/^Log out of your computer/)).toBeTruthy();
  now = { ...now, copilot: { on: true, after_login: false } };
  await act(async () => changed());
  expect(screen.getByText(/choose it as the shortcut above/)).toBeTruthy();
  now = { ...now, key_label: "Meta+Umschalt+F23" };
  await act(async () => changed());
  expect(screen.getByTestId("open-key").textContent).toBe("Copilot key");
  await act(async () => fireEvent.click(screen.getByRole("switch", { name })));
  expect(ipc.setCopilotKey).toHaveBeenLastCalledWith(false);
  expect(screen.getByText(/^Off from the next time/)).toBeTruthy();
});

it("says why the Copilot key's switch couldn't be turned on, and has none where it isn't needed", async () => {
  await show({ copilot: { on: false, after_login: false } });
  ipc.setCopilotKey.mockRejectedValue("You already have keyboard rules of your own.");
  await act(async () => fireEvent.click(screen.getByRole("switch", { name: /Copilot/ })));
  expect(screen.getByRole("alert").textContent).toMatch(/rules of your own/);
  now = { ...now, copilot: null };
  await act(async () => changed());
  expect(screen.queryByRole("switch", { name: /Copilot/ })).toBeNull();
});
