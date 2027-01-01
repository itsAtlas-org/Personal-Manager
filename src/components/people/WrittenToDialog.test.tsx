// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Saving people the person writes to: nobody is ticked for them, and only who they tick is sent on. Invented
// people only.

import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PeopleImportResult, WrittenTo } from "../../lib/types";

const ipc = vi.hoisted(() => ({
  peopleWrittenTo: vi.fn(),
  addPeopleWrittenTo: vi.fn(),
  listPeople: vi.fn(async () => []),
}));
vi.mock("../../lib/ipc", () => ipc);

import { WrittenToDialog } from "./WrittenToDialog";

const last = "2026-12-29T09:00:00Z";
const FOUND: WrittenTo = {
  linked: true,
  people: [
    { name: "Cara Finch", address: "cara@example.com", mails: 12, last, known: { is: "new" } },
    {
      name: "zoe hall",
      address: "zoe@example.com",
      mails: 3,
      last,
      known: { is: "same_name", who: { id: 8, name: "Zoë Hall" } },
    },
    { name: "Sam Reed", address: "sam@example.com", mails: 2, last, known: { is: "unsure" } },
    { name: "", address: "hall@example.com", mails: 1, last, known: { is: "new" } },
  ],
};
const RESULT = { added: 2, updated: 1, unchanged: 0, review: 1 } as PeopleImportResult;

beforeEach(() => {
  vi.clearAllMocks();
  ipc.peopleWrittenTo.mockResolvedValue(FOUND);
  ipc.addPeopleWrittenTo.mockResolvedValue(RESULT);
});
afterEach(cleanup);

const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>("button", { name });
const box = (name: RegExp) => screen.getByRole<HTMLInputElement>("checkbox", { name });
const show = (onLink?: () => void) => {
  const [onClose, onReview] = [vi.fn(), vi.fn()];
  render(
    <WrittenToDialog sendsTo={["google"]} onLink={onLink} onClose={onClose} onReview={onReview} />,
  );
  return { onClose, onReview };
};

it("says where they come from and ticks nobody", async () => {
  show();
  await screen.findByText(/keeps no list of them/);
  for (const one of screen.getAllByRole<HTMLInputElement>("checkbox"))
    expect(one.checked).toBe(false);
  expect(button("Add to People").disabled).toBe(true);
  expect(box(/Cara Finch/).closest("label")!.textContent).toMatch(
    /cara@example\.com · 12 mails from you · last on /,
  );
  // Without a name the address stands there, once.
  expect(box(/hall@example\.com/).closest("label")!.textContent).toMatch(
    /^hall@example\.com1 mail from you/,
  );
  expect(screen.getByText(/for your contact Zoë Hall/)).toBeTruthy();
});

it("adds only who is ticked, and a contact's new address to that contact", async () => {
  const { onClose, onReview } = show();
  fireEvent.click(await screen.findByRole("checkbox", { name: /Cara Finch/ }));
  fireEvent.click(box(/zoe hall/));
  const several = within(screen.getByRole("group", { name: /Several have this name/ }));
  fireEvent.click(several.getByRole("button", { name: "Say who Sam Reed is" }));
  fireEvent.click(await several.findByRole("button", { name: /make a new contact/ }));
  expect(screen.getByText(/goes to Google Contacts too/)).toBeTruthy();
  fireEvent.click(button("Add 3 to People"));
  await screen.findByText("2 new contacts.");
  expect(ipc.addPeopleWrittenTo).toHaveBeenCalledWith([
    { name: "Cara Finch", address: "cara@example.com", onto: null },
    { name: "zoe hall", address: "zoe@example.com", onto: 8 },
    { name: "Sam Reed", address: "sam@example.com", onto: null },
  ]);
  fireEvent.click(button("Review possible duplicates"));
  expect(onReview).toHaveBeenCalled();
  expect(onClose).toHaveBeenCalled();
});

it("keeps the ticks when it couldn't add them", async () => {
  show();
  ipc.addPeopleWrittenTo.mockRejectedValueOnce(
    "One of those contacts isn't there any more. Look again.",
  );
  fireEvent.click(await screen.findByRole("checkbox", { name: /Cara Finch/ }));
  fireEvent.click(button("Add 1 to People"));
  await screen.findByText(/isn't there any more/);
  expect(box(/Cara Finch/).checked).toBe(true);
});

it("says so when there is nobody, no mailbox, or nothing could be read", async () => {
  ipc.peopleWrittenTo.mockResolvedValueOnce({ linked: true, people: [] });
  show();
  await screen.findByText(/found nobody to suggest/);
  cleanup();
  ipc.peopleWrittenTo.mockResolvedValueOnce({ linked: false, people: [] });
  const link = vi.fn();
  show(link);
  await screen.findByText(/no mailbox to look in/);
  fireEvent.click(button("Open Settings"));
  expect(link).toHaveBeenCalled();
  cleanup();
  ipc.peopleWrittenTo.mockRejectedValueOnce(new Error("x"));
  show();
  fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
  await screen.findByRole("checkbox", { name: /Cara Finch/ });
});
