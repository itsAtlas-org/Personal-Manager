// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The "Daily plan" part of the Assistant page in Settings: what the first one takes is said before the button that starts
// it, a failure is said and the last plan stays, and the limit is only written when it is an amount.

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DayPlanState } from "../../lib/types";

const ipc = vi.hoisted(() => ({
  assistantPlan: vi.fn(),
  setAssistantPlan: vi.fn(),
  planTheDay: vi.fn(),
  compareDayPlans: vi.fn(),
  routeStatus: vi.fn(),
  onBriefingUpdated: vi.fn(),
}));
const dev = vi.hoisted(() => ({ devMode: false }));
vi.mock("../../lib/ipc", () => ipc);
vi.mock("../../lib/capabilities", () => ({ useDevMode: () => dev }));

import { DailyPlan } from "./DailyPlan";

const before: DayPlanState = {
  hour: 5,
  limit_usd: null,
  mail: true,
  spent_usd: 0,
  unpriced: 0,
  estimate: { model: "vendor/model", local: false, usd: 0.034, requests: 12 },
  plan: null,
  error: null,
};
const after: DayPlanState = {
  ...before,
  spent_usd: 0.03,
  estimate: { model: "vendor/model", local: false, usd: 0.004, requests: 1 },
  plan: {
    day: "2026-12-29",
    current: true,
    made_at: "2026-12-29T05:00:00Z",
    checked_at: null,
    model: "vendor/model",
    local: false,
    cost_usd: 0.03,
    focus: [
      {
        key: "k",
        text: "Send the budget",
        why: null,
        finding: null,
        check: false,
        about: [],
        over: false,
      },
    ],
    findings: [],
    questions: [],
  },
};

beforeEach(() => {
  for (const f of Object.values(ipc)) f.mockReset();
  ipc.onBriefingUpdated.mockResolvedValue(() => {});
  ipc.assistantPlan.mockResolvedValue(before);
  dev.devMode = false;
});
afterEach(cleanup);

describe("DailyPlan", () => {
  it("says what the first plan takes, and starts it only on a press", async () => {
    ipc.planTheDay.mockResolvedValue(after);
    render(<DailyPlan />);
    expect(await screen.findByText(/in 12 requests, for about \$0\.03/)).toBeTruthy();
    expect(ipc.planTheDay).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Plan my day" }));
    expect(await screen.findByText("Send the budget")).toBeTruthy();
    expect(screen.getByText(/in one request, for about less than/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Plan again" })).toBeTruthy();
  });

  it("keeps the last plan and says why when a new one fails", async () => {
    ipc.assistantPlan.mockResolvedValue(after);
    ipc.planTheDay.mockRejectedValue("The model's reply was cut off.");
    render(<DailyPlan />);
    fireEvent.click(await screen.findByRole("button", { name: "Plan again" }));
    expect((await screen.findByRole("alert")).textContent).toContain("cut off");
    expect(screen.getByText("Send the budget")).toBeTruthy();
  });

  it("can't start without a model, and links to where one is chosen", async () => {
    const open = vi.fn();
    ipc.assistantPlan.mockResolvedValue({ ...before, estimate: null });
    render(<DailyPlan onOpenModels={open} />);
    const start = await screen.findByRole("button", { name: "Plan my day" });
    expect(start.hasAttribute("disabled")).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Choose a model" }));
    expect(open).toHaveBeenCalledOnce();
  });

  it("writes the hour and the limit, and no amount it can't read", async () => {
    ipc.setAssistantPlan.mockImplementation(
      (hour: number, limit_usd: number | null, mail: boolean) =>
        Promise.resolve({ ...before, hour, limit_usd, mail }),
    );
    render(<DailyPlan />);
    fireEvent.change(await screen.findByRole("combobox"), { target: { value: "7" } });
    expect(ipc.setAssistantPlan).toHaveBeenLastCalledWith(7, null, true);
    await waitFor(() => expect(screen.getByRole<HTMLSelectElement>("combobox").value).toBe("7"));
    const limit = screen.getByRole("textbox");
    fireEvent.change(limit, { target: { value: "lots" } });
    fireEvent.blur(limit);
    expect(screen.getByRole("alert").textContent).toMatch(/above 0/);
    expect(ipc.setAssistantPlan).toHaveBeenCalledTimes(1);
    fireEvent.change(limit, { target: { value: "2" } });
    fireEvent.blur(limit);
    await waitFor(() => expect(ipc.setAssistantPlan).toHaveBeenLastCalledWith(7, 2, true));
    fireEvent.click(screen.getByRole("switch", { name: "Show mail with it" }));
    await waitFor(() => expect(ipc.setAssistantPlan).toHaveBeenLastCalledWith(7, 2, false));
    await waitFor(() =>
      expect(screen.getByRole("switch").getAttribute("aria-checked")).toBe("false"),
    );
  });

  it("compares two models only in developer mode, and shows one that failed beside the other", async () => {
    ipc.routeStatus.mockResolvedValue({
      chat: { entries: [], derived: true },
      background: {
        entries: [
          { key: "a", provider: "openrouter", model: "vendor/model", name: "First" },
          { key: "b", provider: "openrouter", model: "other/model", name: "Other" },
        ],
        derived: true,
      },
    });
    ipc.compareDayPlans.mockResolvedValue([
      {
        model: "vendor/model",
        local: false,
        seconds: 9,
        cost_usd: 0.01,
        lists: after.plan,
        error: null,
      },
      {
        model: "other/model",
        local: true,
        seconds: 80,
        cost_usd: 0,
        lists: null,
        error: "Cut off.",
      },
    ]);
    const { unmount } = render(<DailyPlan />);
    await screen.findByRole("button", { name: "Plan my day" });
    expect(screen.queryByTestId("compare-plans")).toBeNull();
    unmount();
    dev.devMode = true;
    render(<DailyPlan />);
    fireEvent.click(await screen.findByRole("button", { name: "Compare" }));
    expect(await screen.findByText("Send the budget")).toBeTruthy();
    expect(screen.getByText("Cut off.")).toBeTruthy();
    expect(ipc.compareDayPlans).toHaveBeenCalledWith({
      provider: "openrouter",
      model: "other/model",
    });
  });
});
