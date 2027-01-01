// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Bringing in a Snapchat export: what is ticked at first, what is asked for, and what is said when it stops.
// Invented people only.

import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PeopleImportResult, SnapchatPreview } from "../../lib/types";

const ipc = vi.hoisted(() => ({
  pickSnapchatExport: vi.fn(),
  addSnapchatFriends: vi.fn(),
  addSnapchatChat: vi.fn(),
  discardSnapchatExport: vi.fn(async () => {}),
}));
vi.mock("../../lib/ipc", () => ipc);

import { SnapchatDialog } from "./SnapchatDialog";

const PREVIEW: SnapchatPreview = {
  preview_id: "p1",
  friends: [
    { name: "Ada", username: "ada1", known: { is: "same_name", who: { id: 7, name: "Ada" } } },
    {
      name: "zoe example",
      username: "zoe99",
      known: { is: "same_name", who: { id: 8, name: "Zoë Example" } },
    },
    { name: "New One", username: "new.one", known: { is: "new" } },
    { name: "Old One", username: "old.one", known: { is: "already" } },
  ],
  others: 3,
  chats: [
    { name: "Zoë", messages: 12, fresh: 12, first: "2026-01-01", last: "2026-02-01" },
    { name: "Ben", messages: 9, fresh: 0, first: "2026-01-01", last: "2026-01-01" },
    { name: "Hiking", messages: 5, fresh: 2, first: "2026-01-01", last: "2026-01-03" },
  ],
  places: 40,
};
const RESULT = { added: 1, updated: 1, unchanged: 0, review: 1 } as PeopleImportResult;

beforeEach(() => {
  vi.clearAllMocks();
  ipc.pickSnapchatExport.mockResolvedValue(PREVIEW);
  ipc.addSnapchatFriends.mockResolvedValue(RESULT);
  ipc.addSnapchatChat.mockResolvedValue("added");
});
afterEach(cleanup);

const button = (name: string | RegExp) => screen.getByRole("button", { name });
const box = (name: RegExp) => screen.getByRole<HTMLInputElement>("checkbox", { name });
const show = () => {
  const [onClose, onReview] = [vi.fn(), vi.fn()];
  const view = render(
    <SnapchatDialog sendsTo={["google"]} onClose={onClose} onReview={onReview} />,
  );
  return { ...view, onClose, onReview };
};
const open = async () => {
  const shown = show();
  fireEvent.click(button("Choose the files"));
  await screen.findByText("Saved chats");
  return shown;
};

it("reads nothing before the person chooses, and ticks only a full name that a contact has", async () => {
  show();
  expect(ipc.pickSnapchatExport).not.toHaveBeenCalled();
  fireEvent.click(button("Choose the files"));
  await screen.findByText("Saved chats");
  expect(box(/zoe example/).checked).toBe(true);
  expect(box(/Ada/).checked).toBe(false);
  expect(box(/New One/).checked).toBe(false);
  expect(box(/Zoë.*12 messages/).checked).toBe(false);
  expect(box(/Hiking.*2 new since last time/).checked).toBe(false);
  expect(box(/Ben.*in PM already/).disabled).toBe(true);
  expect(screen.queryByRole("checkbox", { name: /Old One/ })).toBeNull();
  expect(screen.getByText(/3 deleted and blocked people/)).toBeTruthy();
  expect(screen.getByText(/40 entries say where you were/)).toBeTruthy();
});

it("brings in what is ticked, and nothing else", async () => {
  await open();
  fireEvent.click(box(/New One/));
  fireEvent.click(box(/Hiking/));
  fireEvent.click(box(/label Snapchat/));
  fireEvent.click(button("Bring in 3"));
  await screen.findByText("Import finished");
  expect(ipc.addSnapchatFriends).toHaveBeenCalledWith(
    "p1",
    [
      { n: 1, onto: 8 },
      { n: 2, onto: null },
    ],
    { label: "Snapchat" },
  );
  expect(ipc.addSnapchatChat.mock.calls).toEqual([["p1", 2]]);
  expect(screen.getByText("1 new contact.")).toBeTruthy();
  expect(screen.getByText(/1 chat is in Documents/)).toBeTruthy();
  expect(button("Review possible duplicates")).toBeTruthy();
  expect(ipc.discardSnapchatExport).toHaveBeenCalledWith("p1");
});

it("ticks all chats that have something new", async () => {
  await open();
  const chats = within(screen.getByRole("group", { name: "Chats" }));
  fireEvent.click(chats.getByRole("button", { name: "Tick all" }));
  expect(box(/Zoë.*12 messages/).checked).toBe(true);
  expect(box(/Hiking/).checked).toBe(true);
  expect(box(/Ben/).checked).toBe(false);
});

it("asks for no friends when none is ticked, and says what a failure left out", async () => {
  ipc.addSnapchatChat.mockRejectedValue("PM's document engine isn't set up yet.");
  await open();
  fireEvent.click(box(/zoe example/));
  fireEvent.click(box(/Zoë.*12 messages/));
  fireEvent.click(box(/Hiking/));
  fireEvent.click(button("Bring in 2"));
  await screen.findByText(/engine isn't set up/);
  expect(ipc.addSnapchatFriends).not.toHaveBeenCalled();
  expect(ipc.addSnapchatChat).toHaveBeenCalledTimes(1);
  expect(screen.getByText(/2 chats aren't in PM/)).toBeTruthy();
});

it("stops after the chat it is at", async () => {
  let finish: (done: string) => void = () => {};
  ipc.addSnapchatChat.mockImplementation(() => new Promise((done) => (finish = done)));
  await open();
  fireEvent.click(box(/zoe example/));
  fireEvent.click(box(/Zoë.*12 messages/));
  fireEvent.click(box(/Hiking/));
  fireEvent.click(button("Bring in 2"));
  fireEvent.click(await screen.findByRole("button", { name: "Stop after this chat" }));
  expect((button("Stopping after this chat…") as HTMLButtonElement).disabled).toBe(true);
  finish("added");
  await screen.findByText(/1 chat isn't in PM/);
  expect(ipc.addSnapchatChat).toHaveBeenCalledTimes(1);
});

it("keeps the ticks when the friends can't be saved, and says why", async () => {
  ipc.addSnapchatFriends.mockRejectedValue("That export was read a while ago.");
  await open();
  fireEvent.click(button("Bring in 1"));
  await screen.findByText(/read a while ago/);
  expect(box(/zoe example/).checked).toBe(true);
});

it("forgets the export when it is closed, also when the file window answers late", async () => {
  const { unmount } = await open();
  unmount();
  expect(ipc.discardSnapchatExport).toHaveBeenCalledWith("p1");

  ipc.discardSnapchatExport.mockClear();
  let answer: (p: SnapchatPreview) => void = () => {};
  ipc.pickSnapchatExport.mockImplementation(() => new Promise((done) => (answer = done)));
  const late = show();
  fireEvent.click(button("Choose the files"));
  late.unmount();
  answer(PREVIEW);
  await waitFor(() => expect(ipc.discardSnapchatExport).toHaveBeenCalledWith("p1"));
});

it("says why a file can't be read and lets the person choose again", async () => {
  ipc.pickSnapchatExport.mockRejectedValueOnce("There is no Snapchat data in that file.");
  show();
  fireEvent.click(button("Choose the files"));
  await screen.findByText(/no Snapchat data/);
  expect(button("Choose the files")).toBeTruthy();
});
