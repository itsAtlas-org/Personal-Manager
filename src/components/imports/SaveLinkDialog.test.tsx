// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Saving a link: nothing is asked or saved without a press, what the site didn't say can be typed, and a link
// that is there already only takes a note. Invented links only.

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ReadLink } from "../../lib/types";

const ipc = vi.hoisted(() => ({ readLink: vi.fn(), saveLink: vi.fn() }));
vi.mock("../../lib/ipc", () => ipc);
vi.mock("../../lib/reader", () => ({ useReader: () => ({ openReaderById: vi.fn() }) }));

import { SaveLinkDialog } from "./SaveLinkDialog";

const VIDEO: ReadLink = {
  url: "https://www.youtube.com/watch?v=aBc-123_xYz",
  site: "youtube",
  title: "How to graft",
  by: "Ada Example",
  text: null,
  trouble: null,
  saved: null,
};

const onClose = vi.fn();
const onOpen = vi.fn();

beforeEach(() => {
  ipc.saveLink.mockResolvedValue({ document_id: 7, title: "How to graft", done: "saved" });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const field = (name: string) => screen.getByRole<HTMLInputElement>("textbox", { name });
const type = (name: string, value: string) => fireEvent.change(field(name), { target: { value } });

async function paste(found: ReadLink) {
  ipc.readLink.mockResolvedValue(found);
  render(<SaveLinkDialog onClose={onClose} onOpen={onOpen} />);
  type("Link", "https://youtu.be/aBc-123_xYz?si=x");
  expect(ipc.readLink).not.toHaveBeenCalled();
  press("Look at the link");
  await screen.findByRole("textbox", { name: "Your note" });
}

it("shows what a video is, and saves it with the note and the pasted words", async () => {
  await paste(VIDEO);
  expect(ipc.readLink).toHaveBeenCalledWith("https://youtu.be/aBc-123_xYz?si=x", true);
  expect(field("Title").value).toBe("How to graft");
  screen.getByText("Ada Example");
  screen.getByText(/YouTube doesn't let PM read more/);
  type("Your note", "For the garden");
  type("What it says", "First cut the branch.");
  expect(ipc.saveLink).not.toHaveBeenCalled();
  press("Save");
  await screen.findByText("“How to graft” is saved. It is in Documents, under To review.");
  expect(ipc.saveLink.mock.calls).toEqual([
    [
      {
        url: VIDEO.url,
        title: "How to graft",
        by: "Ada Example",
        note: "For the garden",
        text: "First cut the branch.",
        from: "paste",
      },
    ],
  ]);
  press("Open it");
  expect(onOpen).toHaveBeenCalledWith(7);
  expect(onClose).toHaveBeenCalled();
});

it("only takes a note for a link that is saved already", async () => {
  ipc.saveLink.mockResolvedValue({ document_id: 7, title: "Grafting", done: "note_added" });
  await paste({
    ...VIDEO,
    title: null,
    by: null,
    saved: { document_id: 7, title: "Grafting" },
  });
  screen.getByText(/You saved this link already, as “Grafting”/);
  expect(screen.queryByRole("textbox", { name: "Title" })).toBeNull();
  expect(screen.queryByRole("textbox", { name: "What it says" })).toBeNull();
  const add = screen.getByRole<HTMLButtonElement>("button", { name: "Add the note" });
  expect(add.disabled).toBe(true);
  type("Your note", "It worked");
  fireEvent.click(add);
  await screen.findByText("Your note is at the end of “Grafting”.");
});

it("says what a site didn't tell, and the link can be saved all the same", async () => {
  await paste({ ...VIDEO, site: "page", title: null, by: null, trouble: "refused" });
  screen.getByText(/The site didn't let PM in/);
  expect(field("Title").value).toBe("");
  press("Save");
  await waitFor(() => expect(ipc.saveLink).toHaveBeenCalledOnce());
});

it("stays where it was when something goes wrong, with what was typed", async () => {
  ipc.readLink.mockRejectedValueOnce("There is no link in that. It should begin with https://.");
  render(<SaveLinkDialog onClose={onClose} onOpen={onOpen} />);
  type("Link", "no link");
  fireEvent.keyDown(field("Link"), { key: "Enter" });
  await screen.findByText(/There is no link in that/);
  expect(field("Link").value).toBe("no link");

  ipc.readLink.mockResolvedValue({ ...VIDEO, site: "instagram", title: null, by: null });
  press("Look at the link");
  await screen.findByText(/This site doesn't let PM read anything/);
  ipc.saveLink.mockRejectedValueOnce("PM's document engine isn't set up yet.");
  type("Your note", "Keep this");
  press("Save");
  await screen.findByText("PM's document engine isn't set up yet.");
  expect(field("Your note").value).toBe("Keep this");
});

it("starts empty for the next link", async () => {
  await paste(VIDEO);
  type("Your note", "For the garden");
  press("Save");
  await screen.findByRole("status");
  press("Save another");
  expect(field("Link").value).toBe("");
});

it("opens with the page the browser handed over, and asks its site nothing", async () => {
  ipc.readLink.mockResolvedValue({ ...VIDEO, title: null, by: null });
  const page = { url: VIDEO.url, title: "How to graft", text: "First cut." };
  render(<SaveLinkDialog page={page} onClose={onClose} onOpen={onOpen} />);
  await screen.findByText("You marked this on the page. Add what else you want to find again.");
  expect(ipc.readLink.mock.calls).toEqual([[VIDEO.url, false]]);
  expect([field("Title").value, field("What it says").value]).toEqual([page.title, page.text]);
  expect(ipc.saveLink).not.toHaveBeenCalled();
  // Only when it is asked to: the channel, and nothing that came with the page is lost.
  ipc.readLink.mockResolvedValue({ ...VIDEO, title: "Another title" });
  press("Look at the link");
  await screen.findByText("Ada Example");
  expect(ipc.readLink).toHaveBeenLastCalledWith(VIDEO.url, true);
  expect(field("Title").value).toBe("How to graft");
  press("Save");
  await screen.findByRole("status");
  expect(ipc.saveLink.mock.calls[0][0]).toMatchObject({
    title: page.title,
    by: "Ada Example",
    text: page.text,
    from: "browser",
  });
  expect(screen.queryByRole("button", { name: "Save another" })).toBeNull();
});
