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
  can_choose_desktop: true,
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
    fireEvent.click(screen.getByRole("switch", { name: "Open PM with a key" })),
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
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Change the key" })));
  expect(ipc.changeOpenAnywhereKey).toHaveBeenCalledOnce();
});

it("keeps what it opens, and where PM comes up", async () => {
  await show({ enabled: true, state: "ready", key_label: "F9" });
  const select = screen.getByRole("combobox", { name: "What it opens" });
  await act(async () => fireEvent.change(select, { target: { value: "calendar-window" } }));
  expect(ipc.setOpenAnywhere).toHaveBeenLastCalledWith(
    expect.objectContaining({ target: "calendar-window", enabled: true }),
  );
  await act(async () => fireEvent.click(screen.getByText("Bring it here")));
  expect(ipc.setOpenAnywhere).toHaveBeenLastCalledWith(
    expect.objectContaining({ go: "here", target: "calendar-window" }),
  );
});

it("gives the command instead of a switch where an app can't have a key", async () => {
  await show({ method: "command", can_choose_desktop: false, target: "focus" });
  expect(screen.queryByRole("switch")).toBeNull();
  expect(screen.getByText("pm --open focus")).toBeTruthy();
  expect(screen.queryByText("Bring it here")).toBeNull();
});

it("records a key on Windows, keeps Escape to itself, and says why one is refused", async () => {
  desktop.is = "windows";
  await show({ method: "keys", enabled: true, state: "no_key", can_choose_desktop: false });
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
