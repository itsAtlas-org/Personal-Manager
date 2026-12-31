// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ipc = vi.hoisted(() => ({
  documentEditText: vi.fn(),
  saveDocumentText: vi.fn(),
  peopleAtMeeting: vi.fn(),
}));
vi.mock("../../lib/ipc", () => ({
  ...ipc,
  meetingStatus: vi.fn(async () => null),
  onVoiceInputChanged: vi.fn(async () => () => {}),
  onMeetingStatus: vi.fn(async () => () => {}),
}));

import { onDocumentWritten } from "../../lib/documentWrites";
import type { Attended, Document } from "../../lib/types";
import { SpeakerNames } from "./SpeakerNames";

const MEETING = [
  "## Summary",
  "",
  "Speaker 1 waters the garden.",
  "",
  "## What was said",
  "",
  "**You** (0:01) Good morning.",
  "",
  "**Speaker 1** (0:04) Hello, I'm Sam. The garden is dry.",
  "",
  "**Speaker 2** (0:09) The shed leaks.",
  "",
  "**Speaker 3** (1:15) So does the roof.",
].join("\n");

const person = (name: string, you = false): Attended => ({
  name,
  called: [name.split(" ")[0]],
  you,
});
const SYNC = {
  title: "Weekly sync",
  people: [
    person("Robin Ash", true),
    person("Sam Okafor"),
    person("Noor Haddad"),
    person("Lee Wong"),
  ],
};

let stored: string;
let told: Document[];
let stop: () => void;

beforeEach(() => {
  vi.clearAllMocks();
  stored = MEETING;
  told = [];
  stop = onDocumentWritten((doc) => told.push(doc));
  ipc.peopleAtMeeting.mockResolvedValue(SYNC);
  ipc.documentEditText.mockImplementation(async () => ({
    body: stored,
    base_hash: `hash of ${stored.length}`,
    policy: { mode: "in_place", reason: "" },
  }));
  ipc.saveDocumentText.mockImplementation(async (id: number, hash: string, text: string) => {
    if (hash !== `hash of ${stored.length}`) {
      return { status: "refused", because: "stale", message: "It has changed since." };
    }
    stored = text;
    return {
      status: "saved",
      document: { id },
      base_hash: `hash of ${text.length}`,
      changed: true,
    };
  });
});
afterEach(() => {
  stop();
  cleanup();
});

const show = () => {
  const { rerender } = render(<SpeakerNames docId={7} body={stored} />);
  return () => act(async () => rerender(<SpeakerNames docId={7} body={stored} />));
};
const press = (name: string | RegExp) =>
  act(async () => void fireEvent.click(screen.getByRole("button", { name })));
const field = (who: string) => screen.getByRole<HTMLInputElement>("textbox", { name: who });
const type = (who: string, value: string) => fireEvent.change(field(who), { target: { value } });
const offered = (who: string) =>
  within(screen.getByRole("group", { name: `Names for ${who}` }))
    .getAllByRole("button")
    .map((b) => b.textContent);

describe("the names of a meeting's speakers", () => {
  it("are offered from the calendar and from what was said, and saved once for all", async () => {
    const again = show();
    expect(screen.getByText("You, Speaker 1, Speaker 2, Speaker 3")).toBeTruthy();
    expect(ipc.peopleAtMeeting).not.toHaveBeenCalled();
    await press("Name them");
    expect(ipc.peopleAtMeeting).toHaveBeenCalledWith(7, 75);
    expect(screen.getByText(/from “Weekly sync” in your calendar/)).toBeTruthy();

    // Sam said so. Nobody knows about the other two, and the user may stay "You".
    expect(field("Speaker 1").value).toBe("Sam Okafor");
    expect(screen.getByText("They said so at 0:04.")).toBeTruthy();
    expect([field("You").value, field("Speaker 2").value]).toEqual(["", ""]);
    expect(offered("You")).toEqual(["Robin Ash"]);
    expect(offered("Speaker 2")).toEqual(["Noor Haddad", "Lee Wong"]);
    await act(async () =>
      fireEvent.click(
        within(screen.getByRole("group", { name: "Names for Speaker 2" })).getByText("Noor Haddad"),
      ),
    );
    expect(offered("Speaker 3")).toEqual(["Lee Wong"]);
    type("Speaker 3", "  Ada  Byron ");
    expect(ipc.saveDocumentText).not.toHaveBeenCalled();

    await press("Save names");
    expect(ipc.saveDocumentText).toHaveBeenCalledTimes(1);
    expect(stored).toContain("Sam Okafor waters the garden.");
    expect(stored).toContain("**You** (0:01)");
    expect(stored).toContain("**Sam Okafor** (0:04) Hello, I'm Sam.");
    expect(stored).toContain("**Ada Byron** (1:15)");
    expect(told).toHaveLength(1);
    await again();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(document.activeElement?.textContent).toBe("Change names");

    // One can be put right, and all of it undone until the document is closed.
    await press("Change names");
    expect(field("Noor Haddad").value).toBe("Noor Haddad");
    type("Noor Haddad", "Lee Wong");
    await press("Save names");
    await again();
    expect(screen.getByText("You, Sam Okafor, Lee Wong, Ada Byron")).toBeTruthy();
    await press("Undo");
    await again();
    expect(screen.getByText("You, Sam Okafor, Noor Haddad, Ada Byron")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  });

  it("say when two would become one", async () => {
    show();
    await press("Name them");
    type("Speaker 2", "Sam Okafor");
    expect(screen.getByRole("status").textContent).toContain("Sam Okafor is there twice");
    type("Speaker 2", "Speaker 3");
    expect(screen.getByRole("status").textContent).toContain("Speaker 3 is there twice");
    type("Speaker 2", "");
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("can be typed without a calendar", async () => {
    ipc.peopleAtMeeting.mockResolvedValue(null);
    show();
    await press("Name them");
    expect(screen.getByText(/no event with other people at that time/)).toBeTruthy();
    expect(field("Speaker 1").value).toBe("");
    expect(offered("Speaker 1")).toEqual(["Sam"]);
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Save names" }).disabled).toBe(
      true,
    );
    fireEvent.keyDown(field("Speaker 1"), { key: "Escape" });
    expect(screen.queryByRole("textbox")).toBeNull();

    ipc.peopleAtMeeting.mockRejectedValue("no");
    await press("Name them");
    expect(screen.getByText(/PM couldn't look in your calendar/)).toBeTruthy();
    expect(field("Speaker 1").value).toBe("");
  });

  it("can be taken back later when PM can't do it now, and not after another change", async () => {
    const again = show();
    await press("Name them");
    await press("Save names");
    await again();
    const refuse = (because: string, message: string) =>
      ipc.saveDocumentText.mockResolvedValueOnce({ status: "refused", because, message });
    refuse("rebuilding", "A Rebuild is running.");
    await press("Undo");
    expect(screen.getByRole("alert").textContent).toBe("A Rebuild is running.");
    refuse("stale", "Use Save as.");
    await press("Undo");
    expect(screen.getByRole("alert").textContent).toContain("can't take the names back");
    expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  });

  it("stay in the summary when they might be words, and the page says so", async () => {
    stored = MEETING.replace(/Speaker 1/g, "May").replace("shed", "shed may");
    const again = show();
    await press("Name them");
    type("May", "May Hill");
    await press("Save names");
    await again();
    expect(stored).toContain("May waters the garden.");
    expect(stored).toContain("**May Hill** (0:04)");
    expect(screen.getByRole("status").textContent).toContain("The summary still says “May”");
  });

  it("have the user among them where all share one microphone", async () => {
    ipc.peopleAtMeeting.mockResolvedValue({ ...SYNC, people: SYNC.people.slice(1) });
    stored = MEETING.replace("**You**", "**Speaker 4**");
    show();
    await press("Name them");
    const offers = () => screen.queryAllByRole("button", { name: "You" });
    expect(offers()).toHaveLength(3);
    fireEvent.click(offers()[0]);
    expect(field("Speaker 4").value).toBe("You");
    expect(offers()).toHaveLength(0);
    await press("Save names");
    expect(stored).toContain("**You** (0:01) Good morning.");
  });

  it("go into the text as it is now", async () => {
    show();
    await press("Name them");
    stored += "\n\nA line of the user's own.";
    // And once more when it changes in between.
    ipc.saveDocumentText.mockResolvedValueOnce({
      status: "refused",
      because: "stale",
      message: "",
    });
    await press("Save names");
    expect(stored).toContain("**Sam Okafor** (0:04)");
    expect(stored).toContain("A line of the user's own.");
  });

  it("stay on the page when they can't be saved", async () => {
    ipc.saveDocumentText.mockResolvedValue({
      status: "refused",
      because: "rebuilding",
      message: "A Rebuild is running.",
    });
    show();
    await press("Name them");
    type("Speaker 2", "Noor");
    await press("Save names");
    expect(screen.getByRole("alert").textContent).toBe("A Rebuild is running.");
    expect(field("Speaker 2").value).toBe("Noor");
    expect(told).toEqual([]);
  });

  it("aren't asked for where nobody is told apart", () => {
    const { container } = render(<SpeakerNames docId={7} body={"**0:01** Good morning."} />);
    expect(container.textContent).toBe("");
  });
});
