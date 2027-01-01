// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Bringing in WhatsApp chats: nothing is ticked at first, what PM can't know is asked, and what is asked for.
// Invented people only.

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { WhatsappPreview } from "../../lib/types";

const ipc = vi.hoisted(() => ({
  pickWhatsappChats: vi.fn(),
  addWhatsappChat: vi.fn(),
  discardWhatsappChats: vi.fn(async () => {}),
}));
vi.mock("../../lib/ipc", () => ipc);

import { WhatsappDialog } from "./WhatsappDialog";

const whole = { order: "day_first", first: "2026-01-01", last: "2026-02-01" } as const;
const PREVIEW: WhatsappPreview = {
  preview_id: "p1",
  chats: [
    {
      name: "Zoë",
      group: false,
      messages: 12,
      with_files: 3,
      readings: [{ ...whole, fresh: 12, standing: "new" }],
      people: [{ n: 1, shown: "Zoë", who: { id: 8, name: "Zoë Example" } }],
    },
    {
      name: "Hiking",
      group: true,
      messages: 9,
      with_files: 0,
      readings: [
        { order: "day_first", first: "2026-04-03", last: "2026-04-04", fresh: 9, standing: "new" },
        {
          order: "month_first",
          first: "2026-03-04",
          last: "2026-04-04",
          fresh: 2,
          standing: "goes_on",
        },
      ],
      people: [
        { n: 0, shown: "Zoë", who: { id: 8, name: "Zoë Example" } },
        { n: 2, shown: "+44 7700 900123", who: { id: 9, name: "Ada Example" } },
      ],
    },
    {
      name: "Ben",
      group: false,
      messages: 5,
      with_files: 0,
      readings: [{ ...whole, fresh: 0, standing: "goes_on" }],
      people: [],
    },
    {
      name: "Cy",
      group: false,
      messages: 5,
      with_files: 0,
      readings: [{ ...whole, fresh: 5, standing: "after_a_gap" }],
      people: [],
    },
  ],
  others: 1,
};

beforeEach(() => {
  vi.clearAllMocks();
  ipc.pickWhatsappChats.mockResolvedValue(PREVIEW);
  ipc.addWhatsappChat.mockResolvedValue("added");
});
afterEach(cleanup);

const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>("button", { name });
const box = (name: RegExp) => screen.getByRole<HTMLInputElement>("checkbox", { name });
const open = async () => {
  const shown = render(<WhatsappDialog onClose={vi.fn()} />);
  fireEvent.click(button("Choose the files"));
  await screen.findByText("In these files (4)");
  return shown;
};

it("ticks nothing, and says how each chat stands", async () => {
  await open();
  for (const one of screen.getAllByRole<HTMLInputElement>("checkbox"))
    expect(one.checked).toBe(false);
  expect(button("Bring in").disabled).toBe(true);
  expect(box(/Ben.*in PM already/).disabled).toBe(true);
  expect(box(/Cy.*goes on after a gap/).disabled).toBe(false);
  expect(screen.getByText(/3 pictures, voice messages and other files stay out/)).toBeTruthy();
  expect(screen.getByText(/1 file had no chat in it/)).toBeTruthy();
  // Nobody is offered before a chat they are in is ticked.
  expect(screen.queryByText("People in these chats")).toBeNull();
});

it("asks which days are right before a chat that can be read in two ways comes in", async () => {
  await open();
  fireEvent.click(box(/Hiking/));
  expect(button("Bring in 1").disabled).toBe(true);
  fireEvent.change(screen.getByRole("combobox", { name: /dates in Hiking/ }), {
    target: { value: "month_first" },
  });
  expect(box(/Hiking.*2 new since last time/).checked).toBe(true);
  fireEvent.click(button("Bring in 1"));
  await screen.findByText("Import finished");
  expect(ipc.addWhatsappChat.mock.calls).toEqual([["p1", 1, "month_first", []]]);
});

it("says who is a contact only for those the person ticked, in every chat they are in", async () => {
  await open();
  fireEvent.click(box(/Zoë.*12 messages/));
  fireEvent.click(box(/Hiking/));
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "day_first" } });
  expect(box(/Ada Example.*is \+44 7700 900123 in the chat/).checked).toBe(false);
  fireEvent.click(box(/Zoë Example/));
  fireEvent.click(button("Bring in 2"));
  await screen.findByText(/2 chats are in Documents/);
  expect(ipc.addWhatsappChat.mock.calls).toEqual([
    ["p1", 0, "day_first", [1]],
    ["p1", 1, "day_first", [0]],
  ]);
  expect(ipc.discardWhatsappChats).toHaveBeenCalledWith("p1");
});

it("says what a failure left out", async () => {
  ipc.addWhatsappChat.mockRejectedValue("PM's document engine isn't set up yet.");
  await open();
  fireEvent.click(box(/Zoë/));
  fireEvent.click(box(/Cy/));
  fireEvent.click(button("Bring in 2"));
  await screen.findByText(/engine isn't set up/);
  expect(ipc.addWhatsappChat).toHaveBeenCalledTimes(1);
  expect(screen.getByText(/2 chats aren't in PM/)).toBeTruthy();
});

it("forgets the chats when it is closed", async () => {
  const { unmount } = await open();
  unmount();
  expect(ipc.discardWhatsappChats).toHaveBeenCalledWith("p1");
});

it("says why a file can't be read and lets the person choose again", async () => {
  ipc.pickWhatsappChats.mockRejectedValueOnce("PM found no WhatsApp chat in that file.");
  render(<WhatsappDialog onClose={vi.fn()} />);
  fireEvent.click(button("Choose the files"));
  await screen.findByText(/no WhatsApp chat/);
  expect(button("Choose the files")).toBeTruthy();
});
