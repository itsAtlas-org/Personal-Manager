// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// @vitest-environment jsdom
//
// Who is on an event in PM alone, and PM's reminder of it. Everyone here is invented.

import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EventKept, EventPerson, PersonRow } from "../../../lib/types";

const ipc = vi.hoisted(() => ({
  eventKept: vi.fn(),
  putPersonOnEvent: vi.fn(),
  remindOfEvent: vi.fn(),
  onEventKeptChanged: vi.fn(),
  onPeopleChanged: vi.fn(),
  searchPeople: vi.fn(),
}));
vi.mock("../../../lib/ipc", () => ipc);

import { PeopleOnEvent } from "./PeopleOnEvent";

const SAM: EventPerson = { id: 1, uid: "u1", name: "Sam Okafor", given: "Sam", only_this: false };
const NOOR = { id: 2, display_name: "Noor Haddad", primary: null, is_me: false } as PersonRow;

const kept = (over: Partial<EventKept> = {}): EventKept => ({
  linkable: true,
  repeats: false,
  people: [],
  remind: null,
  ...over,
});

let changed: () => void = () => {};

beforeEach(() => {
  ipc.onEventKeptChanged.mockImplementation(async (h: () => void) => {
    changed = h;
    return () => {};
  });
  ipc.onPeopleChanged.mockResolvedValue(() => {});
  ipc.searchPeople.mockResolvedValue([NOOR]);
});
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

async function show(state: EventKept, props: Partial<Parameters<typeof PeopleOnEvent>[0]> = {}) {
  ipc.eventKept.mockResolvedValue(state);
  render(<PeopleOnEvent eventId="e1" {...props} />);
  await act(async () => {});
}
const button = (name: string | RegExp) => screen.getByRole("button", { name });

/** Search for Noor and pick them. */
async function pickNoor() {
  fireEvent.click(button("Add a person"));
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "noor" } });
  fireEvent.click(await screen.findByRole("button", { name: /Noor Haddad/ }));
}

describe("people", () => {
  it("puts someone on at once, for every time, and says nobody is invited", async () => {
    ipc.putPersonOnEvent.mockResolvedValue(kept({ people: [SAM] }));
    await show(kept());
    fireEvent.click(button("Add a person"));
    expect(screen.getByText("Only in PM. Nobody is invited.")).toBeTruthy();
    expect(screen.queryByRole("checkbox")).toBeNull();
    fireEvent.keyDown(screen.getByRole("searchbox"), { key: "Escape" });
    await pickNoor();
    expect(ipc.putPersonOnEvent.mock.calls).toEqual([["e1", 2, true, "every"]]);
    expect(await screen.findByText("Sam Okafor")).toBeTruthy();
    expect(document.activeElement).toBe(button("Add a person"));
  });

  it("opens the person's record from their name", async () => {
    const onOpenPerson = vi.fn();
    await show(kept({ people: [SAM] }), { onOpenPerson });
    fireEvent.click(button("Sam Okafor"));
    expect(onOpenPerson).toHaveBeenCalledExactlyOnceWith("u1");
  });

  it("on a repeating event, asks which to take someone off, and can add to this one alone", async () => {
    ipc.putPersonOnEvent.mockResolvedValue(kept({ repeats: true, people: [SAM] }));
    await show(kept({ repeats: true, people: [SAM] }));
    fireEvent.click(button("Take Sam Okafor off this event"));
    expect(ipc.putPersonOnEvent).not.toHaveBeenCalled();
    fireEvent.click(button("Only this one"));
    await act(async () => {});
    fireEvent.click(button("Take Sam Okafor off this event"));
    fireEvent.click(button("Every time"));
    await act(async () => {});
    fireEvent.click(button("Add a person"));
    fireEvent.click(screen.getByRole("checkbox", { name: "Only this one" }));
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "noor" } });
    fireEvent.click(await screen.findByRole("button", { name: /Noor Haddad/ }));
    expect(ipc.putPersonOnEvent.mock.calls).toEqual([
      ["e1", 1, false, "only_this"],
      ["e1", 1, false, "every"],
      ["e1", 2, true, "only_this"],
    ]);
  });

  it("takes someone on this one alone off without asking", async () => {
    ipc.putPersonOnEvent.mockResolvedValue(kept({ repeats: true }));
    await show(kept({ repeats: true, people: [{ ...SAM, only_this: true }] }));
    expect(screen.getByText("only this one")).toBeTruthy();
    fireEvent.click(button("Take Sam Okafor off this event"));
    expect(ipc.putPersonOnEvent.mock.calls).toEqual([["e1", 1, false, "only_this"]]);
    await act(async () => {});
  });

  it("says why nothing can be kept, and what went wrong", async () => {
    await show(kept({ linkable: false }));
    expect(screen.getByText(/gives the event no permanent ID/)).toBeTruthy();
    expect(screen.queryByRole("combobox")).toBeNull();
    cleanup();
    ipc.putPersonOnEvent.mockRejectedValue("The store is locked.");
    await show(kept());
    await pickNoor();
    await waitFor(() =>
      expect(screen.getByRole("status").textContent).toBe("The store is locked."),
    );
  });

  it("shows nothing for a row PM doesn't hold, and reads again on a change elsewhere", async () => {
    ipc.eventKept.mockRejectedValue("gone");
    const { container } = render(<PeopleOnEvent eventId="m1" />);
    await act(async () => {});
    expect(container.textContent).toBe("");
    cleanup();
    await show(kept());
    ipc.eventKept.mockResolvedValue(kept({ people: [SAM] }));
    act(() => changed());
    expect(await screen.findByText("Sam Okafor")).toBeTruthy();
  });
});

describe("the reminder", () => {
  const select = () => screen.getByRole<HTMLSelectElement>("combobox", { name: "Remind me in PM" });

  it("is set and taken away", async () => {
    ipc.remindOfEvent.mockResolvedValueOnce(kept({ remind: { days: 7, only_this: false } }));
    ipc.remindOfEvent.mockResolvedValueOnce(kept());
    await show(kept());
    expect(select().value).toBe("");
    fireEvent.change(select(), { target: { value: "7" } });
    await waitFor(() => expect(select().value).toBe("7"));
    fireEvent.change(select(), { target: { value: "" } });
    await waitFor(() => expect(select().value).toBe(""));
    expect(ipc.remindOfEvent.mock.calls).toEqual([
      ["e1", 7, "every"],
      ["e1", null, "every"],
    ]);
  });

  it("on a repeating event, can be for this one alone", async () => {
    ipc.remindOfEvent.mockResolvedValue(
      kept({ repeats: true, remind: { days: 3, only_this: true } }),
    );
    await show(kept({ repeats: true, remind: { days: 3, only_this: false } }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Only this one" }));
    await act(async () => {});
    fireEvent.change(select(), { target: { value: "" } });
    await act(async () => {});
    expect(ipc.remindOfEvent.mock.calls).toEqual([
      ["e1", 3, "only_this"],
      ["e1", null, "only_this"],
    ]);
  });

  it("isn't offered for an event that is over", async () => {
    await show(kept({ people: [SAM] }), { past: true });
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.getByText("Sam Okafor")).toBeTruthy();
  });
});
