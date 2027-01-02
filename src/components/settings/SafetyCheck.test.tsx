// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Settings > Data & Security, "Safety check": a line for each thing, a way to change what stands open, and
// an answer that keeps it quiet.

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { SafetyCheckResult, SafetyLine } from "../../lib/types";

const safetyCheck = vi.fn<() => Promise<SafetyCheckResult>>();
const safetyAnswer = vi.fn<(mark: SafetyLine["mark"], fine: boolean) => Promise<void>>();

vi.mock("../../lib/ipc", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  safetyCheck: () => safetyCheck(),
  safetyAnswer: (mark: SafetyLine["mark"], fine: boolean) => safetyAnswer(mark, fine),
}));

import { SafetyCheck } from "./SafetyCheck";

const line = (
  topic: SafetyLine["topic"],
  state: SafetyLine["state"],
  why: SafetyLine["why"],
  more: Partial<SafetyLine> = {},
): SafetyLine => ({
  topic,
  state,
  why,
  names: [],
  days: null,
  answered: false,
  mark: { why, of: [] },
  ...more,
});

const DISK = line("disk", "good", "disk_closed");
const LOCK = line("lock", "look", "lock_off");
const APPS = line("apps", "look", "apps_unused", {
  names: ["Old app", "Older app"],
  mark: { why: "apps_unused", of: ["1 2026-01-01", "2 2026-01-01"] },
});

const onGo = vi.fn();

async function open(lines: SafetyLine[], sign_ins: SafetyCheckResult["sign_ins"] = []) {
  safetyCheck.mockResolvedValue({ lines, sign_ins });
  render(<SafetyCheck onGo={onGo} />);
  await act(async () => {});
}
const row = (title: string) => within(screen.getByText(title).closest("li")!);

beforeEach(() => safetyAnswer.mockResolvedValue(undefined));
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

it("counts what is worth a look, and names it", async () => {
  await open([DISK, LOCK, APPS]);
  expect(screen.getByRole("status").textContent).toBe("2 things are worth a look.");
  expect(row("Connected apps").getByText(/Old app and Older app/)).toBeTruthy();
  expect(row("This computer’s disk").queryByRole("button")).toBeNull();
});

it("leads to where it is changed", async () => {
  await open([LOCK, APPS, line("keys", "look", "keys_unused", { names: ["Brave Search"] })]);
  fireEvent.click(row("App lock").getByRole("button", { name: "Open “App lock”" }));
  expect(onGo).toHaveBeenLastCalledWith("data", "sec-data-applock");
  fireEvent.click(row("Connected apps").getByRole("button", { name: /^Open/ }));
  expect(onGo).toHaveBeenLastCalledWith("apps", undefined);
  fireEvent.click(row("Unused keys").getByRole("button", { name: /^Open/ }));
  expect(onGo).toHaveBeenLastCalledWith("search", "sec-search-web");
});

it("takes an answer, goes quiet about it, and takes it back", async () => {
  await open([DISK, APPS]);
  safetyCheck.mockResolvedValue({ lines: [DISK, { ...APPS, answered: true }], sign_ins: [] });
  await act(
    async () =>
      void fireEvent.click(
        row("Connected apps").getByRole("button", { name: "That’s fine for me" }),
      ),
  );
  expect(safetyAnswer).toHaveBeenCalledWith(APPS.mark, true);
  expect(screen.getByRole("status").textContent).toBe("Nothing here needs a look right now.");
  expect(row("Connected apps").getByText("You said that’s fine for you.")).toBeTruthy();
  await act(
    async () =>
      void fireEvent.click(
        row("Connected apps").getByRole("button", { name: "Remind me of it again" }),
      ),
  );
  expect(safetyAnswer).toHaveBeenLastCalledWith(APPS.mark, false);
});

it("never says that somebody is safe", async () => {
  await open([DISK, line("lock", "good", "lock_on"), line("backup", "good", "backup_recent")]);
  expect(document.body.textContent).not.toMatch(/\b(safe|protected|secure)\b/i);
});

it("lists the accounts PM is signed in to, each thing once", async () => {
  await open(
    [DISK],
    [
      { provider: "google", account: "mia@example.com", services: ["drive", "live", "live_mail"] },
      { provider: "mail_server", account: "mia@example.org", services: ["mail"] },
    ],
  );
  fireEvent.click(screen.getByText("PM is signed in to 2 accounts"));
  expect(screen.getByText("Google: Files, Live search")).toBeTruthy();
  expect(screen.getByText("Mail server: Email")).toBeTruthy();
});

it("says why when PM couldn't look", async () => {
  safetyCheck.mockRejectedValue("the vault is locked");
  render(<SafetyCheck onGo={onGo} />);
  await act(async () => {});
  expect(screen.getByText("the vault is locked")).toBeTruthy();
});
