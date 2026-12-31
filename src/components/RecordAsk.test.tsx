// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OwnRecord } from "../lib/types";

const state = vi.fn<() => Promise<OwnRecord>>();
const answer = vi.fn<(on: boolean) => Promise<void>>();
const told = vi.fn<(on: boolean) => void>();
vi.mock("../lib/ipc", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ownRecordState: () => state(),
  setOwnRecordActions: (on: boolean) => answer(on),
}));
vi.mock("../lib/ownRecord", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  recordActions: (on: boolean) => told(on),
}));

import { RecordAsk } from "./RecordAsk";

const NEW: OwnRecord = {
  on: true,
  actions: null,
  since: 1_700_000_000,
  runs: 2,
  cut: 0,
  failures: 0,
  slow: 0,
  froze: 0,
  did: 0,
  minutes: 0,
  asked: 0,
};
const question = () => screen.queryByText("May PM record what you do in it?");
const open = async (r: OwnRecord, hidden = false) => {
  state.mockResolvedValue(r);
  render(<RecordAsk hidden={hidden} />);
  await act(async () => {});
};

beforeEach(() => {
  answer.mockResolvedValue(undefined);
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("the question whether PM may record what the person does", () => {
  it.each([
    ["in the first run", { ...NEW, runs: 1 }],
    ["after a no", { ...NEW, actions: false }],
    ["after a yes", { ...NEW, actions: true }],
    ["while recording is off", { ...NEW, on: false }],
  ])("is not asked %s", async (_when, r) => {
    await open(r);
    expect(question()).toBeNull();
    expect(told).toHaveBeenCalledWith(r.on && r.actions === true);
  });

  it.each([
    ["Record it", true],
    ["Don’t record it", false],
  ])("goes away with the answer %s", async (name, on) => {
    await open(NEW);
    expect(told).toHaveBeenLastCalledWith(false);
    fireEvent.click(screen.getByRole("button", { name }));
    await act(async () => {});
    expect(answer).toHaveBeenCalledWith(on);
    expect(told).toHaveBeenLastCalledWith(on);
    expect(question()).toBeNull();
  });

  it("stays when the answer couldn't be saved, and records nothing", async () => {
    answer.mockRejectedValue("no");
    await open(NEW);
    fireEvent.click(screen.getByRole("button", { name: "Record it" }));
    await act(async () => {});
    expect(question()).toBeTruthy();
    expect(told).not.toHaveBeenCalledWith(true);
  });
});
