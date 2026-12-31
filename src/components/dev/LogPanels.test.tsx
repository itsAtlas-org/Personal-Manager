// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AskedLog } from "../../lib/types";

const read = vi.fn<() => Promise<AskedLog>>();
const turn = vi.fn<(on: boolean) => Promise<void>>();
const forget = vi.fn<(id: number | null) => Promise<void>>();
vi.mock("../../lib/ipc", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  askedLog: () => read(),
  setAskedLog: (on: boolean) => turn(on),
  forgetAsked: (id: number | null) => forget(id),
}));
vi.mock("../../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({ depth: "standard" }),
}));

import { AssistantLogPanel } from "./LogPanels";

const LOG: AskedLog = {
  on: true,
  count: 1,
  lines: [
    {
      id: 7,
      at: 1_700_000_000,
      line: "move the dentist to Friday 3pm",
      steps: [
        { at: 1_700_000_002, label: "The model wrote", said: '{"time":"03:00"}' },
        { at: 1_700_000_009, label: "You said no", said: "" },
      ],
      text: "the whole of it",
    },
  ],
};

const open = async () => {
  render(<AssistantLogPanel />);
  await act(async () => {});
};
const press = async (name: string) => {
  fireEvent.click(screen.getByRole("button", { name }));
  await act(async () => {});
};
const copy = vi.fn<(text: string) => Promise<void>>();

beforeEach(() => {
  read.mockResolvedValue(LOG);
  turn.mockResolvedValue(undefined);
  forget.mockResolvedValue(undefined);
  copy.mockResolvedValue(undefined);
  Object.assign(navigator, { clipboard: { writeText: copy } });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("the assistant's log", () => {
  it("is off until it is turned on, and says so", async () => {
    read.mockResolvedValue({ on: false, count: 0, lines: [] });
    await open();
    expect(screen.getByRole("switch").getAttribute("aria-checked")).toBe("false");
    expect(screen.getByText("Nothing is logged while this is off.")).toBeTruthy();
    fireEvent.click(screen.getByRole("switch"));
    await act(async () => {});
    expect(turn).toHaveBeenCalledWith(true);
  });

  it("shows what came of a line, and copies just that one", async () => {
    await open();
    expect(screen.getByText("You said no")).toBeTruthy();
    expect(screen.getByText('{"time":"03:00"}')).toBeTruthy();
    await press("Copy");
    expect(copy).toHaveBeenCalledWith("the whole of it");
  });

  it("forgets one line, and all only after a yes", async () => {
    await open();
    await press("Delete");
    expect(forget).toHaveBeenCalledWith(7);
    forget.mockClear();
    await press("Clear…");
    expect(forget).not.toHaveBeenCalled();
    await press("Clear");
    expect(forget).toHaveBeenCalledWith(null);
  });
});
