// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// The mail under today's plan (#1709): the numbers, the ones that have waited longest, "Not waiting" with its
// Undo, and nothing at all where there is nothing to say.

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DailyBriefing, DayPlan, MailToday as Today } from "../lib/types";

const now = vi.hoisted(() => ({ briefing: null as unknown }));
vi.mock("../lib/briefing", () => ({
  useBriefing: () => ({
    ...now,
    busy: false,
    error: null,
    refresh: vi.fn(),
    requestRefresh: vi.fn(),
  }),
}));
let changed: () => void = () => {};
const ipc = vi.hoisted(() => ({ mailToday: vi.fn(), settleMailToday: vi.fn() }));
vi.mock("../lib/ipc", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ...ipc,
  onMailChanged: async (heard: () => void) => {
    changed = heard;
    return () => {};
  },
  onBriefingUpdated: async () => () => {},
  onAssistantChanged: async () => () => {},
  assistantWaiting: async () => [],
  onTasksChanged: async () => () => {},
  listTasks: async () => [],
}));
vi.mock("../kit/theme", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTheme: () => ({ system: "daybook", depth: "standard" }),
}));

import { useTargetOpener } from "../lib/targets";
import { Briefing } from "./Briefing";

const wait = (id: number, name: string, subject: string): Today["longest"][number] => ({
  id,
  from: { name, address: `${name.toLowerCase()}@pier4.example` },
  subject,
  since: "2026-12-20T09:00:00Z",
});
const some: Today = {
  new: 12,
  you: 4,
  others: 0,
  longest: [wait(1, "Ann", "Boat"), wait(2, "Tom", "Keys"), wait(3, "Mia", "")],
};
const briefing = (over: Partial<DailyBriefing> = {}): DailyBriefing => ({
  briefing: "A quiet day.",
  updated_at: null,
  stale: false,
  plan: null,
  note: null,
  planning: null,
  assistant: true,
  ...over,
});

const opened = vi.fn();
function Page() {
  useTargetOpener(opened);
  return <Briefing variant="card" />;
}
const show = async () => {
  render(<Page />);
  await act(async () => {});
};
const press = async (el: HTMLElement) => {
  fireEvent.click(el);
  await act(async () => {});
};
const rows = () =>
  within(screen.getByRole("list", { name: "Waiting on you the longest" }))
    .getAllByRole("link")
    .map((a) => a.textContent);

beforeEach(() => {
  vi.clearAllMocks();
  now.briefing = briefing();
  ipc.mailToday.mockResolvedValue(some);
  ipc.settleMailToday.mockResolvedValue(undefined);
});
afterEach(cleanup);

describe("Mail under today's plan", () => {
  it("says how much is new and waits, and who has waited longest", async () => {
    await show();
    expect(rows()).toEqual(["Ann: Boat", "Tom: Keys", "Mia: (no subject)"]);
    expect(screen.queryByText(/waiting on others/)).toBeNull();
    await press(screen.getByRole("link", { name: "4 waiting on you" }));
    expect(opened).toHaveBeenLastCalledWith("#pm-open/mails/you");
    await press(screen.getByRole("link", { name: "12 new" }));
    expect(opened).toHaveBeenLastCalledWith("#pm-open/mails/new");
    await press(screen.getByRole("link", { name: "Tom: Keys" }));
    expect(opened).toHaveBeenLastCalledWith("#pm-open/mail/2");
  });

  it("is not there without the assistant, without a yes, or with nothing to say", async () => {
    now.briefing = briefing({ assistant: false });
    await show();
    expect(ipc.mailToday).not.toHaveBeenCalled();
    cleanup();
    now.briefing = briefing();
    for (const nothing of [null, { new: 0, you: 0, others: 0, longest: [] }]) {
      ipc.mailToday.mockResolvedValue(nothing);
      await show();
      expect(screen.queryByRole("heading", { name: "Mail" })).toBeNull();
      cleanup();
    }
    ipc.mailToday.mockRejectedValue("No.");
    await show();
    expect(screen.queryByRole("heading", { name: "Mail" })).toBeNull();
    expect(screen.getByText("A quiet day.")).toBeTruthy();
  });

  it("doesn't say again what the plan names", async () => {
    const plan: DayPlan = {
      day: "2026-12-29",
      current: true,
      made_at: "2026-12-29T05:00:00Z",
      checked_at: null,
      model: "vendor/model",
      local: false,
      cost_usd: null,
      focus: [
        {
          key: "k",
          text: "Answer Ann",
          why: null,
          finding: null,
          check: false,
          about: [{ href: "#pm-open/mail/1", label: "Boat", over: false }],
          over: false,
        },
      ],
      findings: [],
      questions: [],
    };
    now.briefing = briefing({ plan });
    await show();
    expect(rows()).toEqual(["Tom: Keys", "Mia: (no subject)"]);
    expect(screen.getByRole("link", { name: "4 waiting on you" })).toBeTruthy();
  });

  it("takes one off with Not waiting, and puts it back with Undo", async () => {
    await show();
    ipc.mailToday.mockResolvedValue({ ...some, you: 3, longest: some.longest.slice(1) });
    await press(screen.getByRole("button", { name: "Not waiting: Boat" }));
    expect(ipc.settleMailToday).toHaveBeenLastCalledWith(1, false);
    expect(rows()).toEqual(["Tom: Keys", "Mia: (no subject)"]);
    expect(opened).not.toHaveBeenCalled();
    ipc.mailToday.mockResolvedValue(some);
    await press(screen.getByRole("button", { name: /Undo/ }));
    expect(ipc.settleMailToday).toHaveBeenLastCalledWith(1, true);
    expect(rows()[0]).toBe("Ann: Boat");
  });

  it("keeps the row and says why when PM couldn't take it off", async () => {
    await show();
    ipc.settleMailToday.mockRejectedValue("The store is locked.");
    await press(screen.getByRole("button", { name: "Not waiting: Boat" }));
    expect(rows()[0]).toBe("Ann: Boat");
    expect(screen.getByText("The store is locked.")).toBeTruthy();
  });

  it("asks once more, not for each change, while an answer is on its way", async () => {
    let answer: (t: Today) => void = () => {};
    ipc.mailToday.mockImplementationOnce(() => new Promise((done) => (answer = done)));
    await show();
    changed();
    changed();
    changed();
    expect(ipc.mailToday).toHaveBeenCalledTimes(1);
    await act(async () => answer({ ...some, new: 1 }));
    expect(ipc.mailToday).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("link", { name: "12 new" })).toBeTruthy();
  });
});
