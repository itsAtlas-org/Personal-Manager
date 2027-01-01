// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Setup's page of what the assistant can see: every part it reads has its line, and what was left out says so.

import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const { world } = vi.hoisted(() => ({
  world: {
    switches: { on: true, contacts: true, small: "ask" } as Record<string, unknown>,
    mail: [] as Record<string, unknown>[],
  },
}));
vi.mock("../../lib/ipc", () => ({
  assistantState: () => Promise.resolve(world.switches),
  mailOverview: () => Promise.resolve(world.mail),
}));

import { SOURCES } from "../assistant/sources";
import { SeesStep } from "./SeesStep";

beforeEach(() => {
  world.switches = { on: true, contacts: true, small: "ask" };
  world.mail = [];
});
afterEach(cleanup);

const open = async () => {
  render(<SeesStep />);
  await act(async () => {});
};
const row = (name: string) => screen.getByText(name).closest("li")!;

it("has a line for each part the assistant reads, and mail", async () => {
  await open();
  const rows = screen.getAllByRole("listitem");
  expect(rows).toHaveLength(Object.keys(SOURCES).length + 1);
  for (const r of rows) expect(r.querySelector(".text-xs")!.textContent).not.toBe("");
  expect(screen.getByText(/it asks before it changes anything/)).toBeTruthy();
});

it("says what was left out, and that small changes are made at once", async () => {
  world.switches = { on: true, contacts: false, small: "at_once" };
  await open();
  expect(row("Contacts").textContent).toContain("you left contacts out");
  expect(row("Mail").textContent).toContain("None, until you allow");
  expect(screen.getByText(/is made at once, as you chose/)).toBeTruthy();
});

it("says that mail is read once an account was allowed", async () => {
  world.mail = [{ assistant: null }, { assistant: true }];
  await open();
  expect(row("Mail").textContent).toContain("Of the accounts you let it read");
});

it("says so when the assistant is off", async () => {
  world.switches = { on: false, contacts: true, small: "ask" };
  await open();
  expect(screen.getByText(/The assistant is off/)).toBeTruthy();
});
