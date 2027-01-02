// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Bringing in from LinkedIn and Instagram: nobody is ticked at first, what PM can't know is asked, and what is
// asked for. Invented people only.

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { NetworkPreview, PeopleImportResult, PeopleNetwork } from "../../lib/types";

const ipc = vi.hoisted(() => ({
  pickNetworkExport: vi.fn(),
  addNetworkPeople: vi.fn(),
  discardNetworkExport: vi.fn(async () => {}),
  searchPeople: vi.fn(),
}));
vi.mock("../../lib/ipc", () => ipc);

import { NetworkDialog } from "./NetworkDialog";

const row = { about: "", follows: null };
const FROM_JOBS_SITE: NetworkPreview = {
  preview_id: "p1",
  people: [
    {
      ...row,
      name: "Zoe Example",
      username: "zoe-9",
      about: "Engineer, Example Widgets",
      known: { is: "same_name", who: { id: 8, name: "Zoë Example" } },
    },
    { ...row, name: "Two Alike", username: "alike-1", known: { is: "unsure" } },
    { ...row, name: "Three Alike", username: "alike-2", known: { is: "unsure" } },
    { ...row, name: "New One", username: "new-1", known: { is: "new" } },
    { ...row, name: "Old One", username: "old-1", known: { is: "already" } },
  ],
  unread: 2,
  own: true,
};
const INSTAGRAM: NetworkPreview = {
  preview_id: "p2",
  people: [
    {
      ...row,
      name: "ada.example",
      username: "ada.example",
      follows: "each_other",
      known: { is: "new" },
    },
    { ...row, name: "ben_example", username: "ben_example", follows: "you", known: { is: "new" } },
  ],
  unread: 0,
  own: false,
};
const ada = { id: 5, display_name: "Ada Example", company: "Example Widgets", is_me: false };

beforeEach(() => {
  vi.clearAllMocks();
  ipc.addNetworkPeople.mockResolvedValue({
    added: 1,
    updated: 2,
    unchanged: 0,
    review: 1,
  } as PeopleImportResult);
  ipc.searchPeople.mockResolvedValue([ada]);
});
afterEach(cleanup);

const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>("button", { name });
const box = (name: RegExp) => screen.getByRole<HTMLInputElement>("checkbox", { name });
const open = async (network: PeopleNetwork, preview: NetworkPreview) => {
  ipc.pickNetworkExport.mockResolvedValue(preview);
  const onReview = vi.fn();
  const view = render(
    <NetworkDialog network={network} sendsTo={["google"]} onClose={vi.fn()} onReview={onReview} />,
  );
  expect(ipc.pickNetworkExport).not.toHaveBeenCalled();
  fireEvent.click(button("Choose the files"));
  await screen.findByText(/Who you choose goes into People|usernames and no names/);
  return { ...view, onReview };
};

it("ticks nobody, and says who is left out", async () => {
  await open("linkedin", FROM_JOBS_SITE);
  expect(ipc.pickNetworkExport).toHaveBeenCalledWith("linkedin");
  for (const one of screen.getAllByRole<HTMLInputElement>("checkbox"))
    expect(one.checked).toBe(false);
  expect(button("Bring in").disabled).toBe(true);
  expect(box(/Zoe Example.*Engineer, Example Widgets, for your contact Zoë Example/)).toBeTruthy();
  expect(screen.getByText(/1 person is in PM with this link already/)).toBeTruthy();
  expect(screen.getByText(/2 lines have no name or no link/)).toBeTruthy();
  expect(screen.getByText(/Your own jobs and schools/)).toBeTruthy();
  expect(screen.queryByText("Old One")).toBeNull();
});

it("asks who it is where several have the name, and brings in what was said", async () => {
  const { onReview } = await open("linkedin", FROM_JOBS_SITE);
  fireEvent.click(box(/Zoe Example/));
  fireEvent.click(box(/New One/));
  fireEvent.click(button("Say who Two Alike is"));
  // The name is searched for at once.
  fireEvent.click(await screen.findByRole("button", { name: /Ada Example/ }));
  expect(ipc.searchPeople.mock.calls[0][0]).toBe("Two Alike");
  expect(screen.getByText("Goes to Ada Example, Example Widgets")).toBeTruthy();
  fireEvent.click(button("Say who Three Alike is"));
  fireEvent.click(button("None of them: make a new contact"));
  expect(screen.getByText(/what comes in here goes to Google Contacts too/)).toBeTruthy();
  fireEvent.click(box(/the label LinkedIn/));
  fireEvent.click(button("Bring in 4"));
  await screen.findByText("Import finished");
  expect(ipc.addNetworkPeople).toHaveBeenCalledWith(
    "p1",
    [
      { n: 0, onto: 8 },
      { n: 3, onto: null },
      { n: 1, onto: 5 },
      { n: 2, onto: null },
    ],
    { label: "LinkedIn" },
  );
  expect(ipc.discardNetworkExport).toHaveBeenCalledWith("p1");
  expect(screen.getByText("1 new contact.")).toBeTruthy();
  fireEvent.click(button("Review possible duplicates"));
  expect(onReview).toHaveBeenCalled();
});

it("makes nobody new of an Instagram account, and a choice can be taken back", async () => {
  await open("instagram", INSTAGRAM);
  expect(screen.getByText("You follow each other")).toBeTruthy();
  fireEvent.click(button("Say who ada.example is"));
  expect(screen.queryByRole("button", { name: /make a new contact/ })).toBeNull();
  expect(ipc.searchPeople).not.toHaveBeenCalled();
  fireEvent.change(
    screen.getByRole("searchbox", { name: "Search your contacts for ada.example" }),
    {
      target: { value: "ada" },
    },
  );
  fireEvent.click(await screen.findByRole("button", { name: /Ada Example/ }));
  expect(button("Bring in 1").disabled).toBe(false);
  fireEvent.click(button("Undo for ada.example"));
  expect(button("Bring in").disabled).toBe(true);
});

it("keeps what was chosen when it fails, and forgets the file when it closes", async () => {
  ipc.addNetworkPeople.mockRejectedValue("PM couldn't do that.");
  const { unmount } = await open("linkedin", FROM_JOBS_SITE);
  fireEvent.click(box(/New One/));
  fireEvent.click(button("Bring in 1"));
  await screen.findByText("PM couldn't do that.");
  expect(box(/New One/).checked).toBe(true);
  unmount();
  await waitFor(() => expect(ipc.discardNetworkExport).toHaveBeenCalledWith("p1"));
});
