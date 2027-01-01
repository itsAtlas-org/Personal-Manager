// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OwnRecord } from "../../lib/types";

const state = vi.fn<() => Promise<OwnRecord>>();
const turn = vi.fn<(on: boolean) => Promise<void>>();
const report =
  vi.fn<(days: number, full: boolean, actions: boolean, asked: boolean) => Promise<string>>();
const save = vi.fn<() => Promise<boolean>>();
const actionsOn = vi.fn<(on: boolean) => Promise<void>>();
const forget = vi.fn<() => Promise<void>>();

vi.mock("../../lib/ipc", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ownRecordState: () => state(),
  setOwnRecord: (on: boolean) => turn(on),
  setOwnRecordActions: (on: boolean) => actionsOn(on),
  ownRecordReport: (days: number, full: boolean, actions: boolean, asked: boolean) =>
    report(days, full, actions, asked),
  saveOwnRecordReport: () => save(),
  deleteOwnRecord: () => forget(),
}));
vi.mock("../../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({ depth: "standard" }),
}));

import { RecordSettings } from "./RecordSettings";

const SOME: OwnRecord = {
  on: true,
  actions: null,
  since: 1_700_000_000,
  runs: 9,
  cut: 1,
  failures: 44,
  slow: 1,
  froze: 0,
  did: 0,
  minutes: 0,
  asked: 0,
};
const NONE: OwnRecord = { ...SOME, since: null, runs: 0, cut: 0, failures: 0, slow: 0 };

const press = async (name: string) => {
  fireEvent.click(screen.getByRole("button", { name }));
  await act(async () => {});
};
const own = async () => {
  fireEvent.click(screen.getByRole("button", { name: "For myself" }));
  await act(async () => {});
};
const open = async () => {
  render(<RecordSettings />);
  await act(async () => {});
};

beforeEach(() => {
  state.mockResolvedValue(SOME);
  turn.mockResolvedValue(undefined);
  report.mockImplementation((days, full) => Promise.resolve(`${days} days, full ${full}`));
  actionsOn.mockResolvedValue(undefined);
  save.mockResolvedValue(true);
  forget.mockResolvedValue(undefined);
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("What PM records", () => {
  it("says in one line what there is", async () => {
    await open();
    expect(
      screen.getByText(/44 failures, 1 slow answer, 0 freezes, 1 start that ended without/),
    ).toBeTruthy();
  });

  it("turns recording off", async () => {
    await open();
    fireEvent.click(screen.getByRole("switch", { name: "Record failures and slow moments" }));
    await act(async () => {});
    expect(turn).toHaveBeenCalledWith(false);
  });

  it("opens on the report to send, with nothing to tick, and shows it before it can be saved", async () => {
    state.mockResolvedValue({ ...SOME, actions: true, did: 3, minutes: 1, asked: 2 });
    await open();
    await press("Make a report…");
    expect(report).toHaveBeenLastCalledWith(7, false, false, false);
    expect(screen.getByText("7 days, full false")).toBeTruthy();
    expect(screen.getByText(/Nothing private is in it/)).toBeTruthy();
    expect(screen.queryByRole("checkbox")).toBeNull();
    await press("Save…");
    expect(screen.getByRole("status").textContent).toBe("Saved.");
  });

  it("records what the person does only when that is switched on", async () => {
    await open();
    const actions = () => screen.getByRole("switch", { name: "Record what I do in PM" });
    expect(actions().getAttribute("aria-checked")).toBe("false");
    state.mockResolvedValue({ ...SOME, actions: true });
    fireEvent.click(actions());
    await act(async () => {});
    expect(actionsOn).toHaveBeenCalledWith(true);
    expect(actions().getAttribute("aria-checked")).toBe("true");
  });

  it("lets what the person did be left out of a report", async () => {
    state.mockResolvedValue({ ...SOME, actions: true, did: 3, minutes: 1 });
    await open();
    expect(screen.getByText(/3 things you did, 1 minute of use/)).toBeTruthy();
    await press("Make a report…");
    await own();
    expect(report).toHaveBeenLastCalledWith(7, true, true, false);
    expect(screen.getByText(/Not one to send around/)).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox", { name: "With what you did" }));
    await act(async () => {});
    expect(report).toHaveBeenLastCalledWith(7, true, false, false);
    // Back to the other one, whatever is ticked here.
    fireEvent.click(screen.getByRole("button", { name: "To send" }));
    await act(async () => {});
    expect(report).toHaveBeenLastCalledWith(7, false, false, false);
  });

  it("leaves what was asked of the assistant out of a report until that is ticked", async () => {
    await open();
    await press("Make a report…");
    await own();
    expect(
      screen.queryByRole("checkbox", { name: "With what you asked the assistant" }),
    ).toBeNull();
    cleanup();
    state.mockResolvedValue({ ...SOME, asked: 2 });
    await open();
    await press("Make a report…");
    await own();
    expect(report).toHaveBeenLastCalledWith(7, true, false, false);
    fireEvent.click(screen.getByRole("checkbox", { name: "With what you asked the assistant" }));
    await act(async () => {});
    expect(report).toHaveBeenLastCalledWith(7, true, false, true);
    expect(screen.getByText(/is in it word for word/)).toBeTruthy();
  });

  it("asks before it deletes", async () => {
    await open();
    await press("Delete the record…");
    expect(forget).not.toHaveBeenCalled();
    state.mockResolvedValue(NONE);
    await press("Delete");
    expect(forget).toHaveBeenCalledOnce();
    expect(screen.getByText("Nothing is recorded yet.")).toBeTruthy();
    expect(
      (screen.getByRole("button", { name: "Make a report…" }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });
});
