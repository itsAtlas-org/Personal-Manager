// @vitest-environment jsdom
// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// Who a relation is, in the editor (#1406): picked from the people found, or only typed. Invented people.

import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import type { PersonRow } from "../../lib/types";

const searchPeople = vi.hoisted(() => vi.fn());
vi.mock("../../lib/ipc", () => ({ searchPeople }));

import { blankRow, type EditorRow } from "../../lib/personDraft";
import { RelationName } from "./RelationName";

const person = (id: number, display_name: string): PersonRow => ({
  id,
  uid: String(id).padStart(32, "0"),
  display_name,
  primary: `p${id}@example.com`,
  company: null,
  labels: [],
  starred: false,
  last_met: null,
  link_states: {},
  trashed_at: null,
  birthday: null,
  leap_day: null,
});

let now: EditorRow;
function Held({ start }: { start: Partial<EditorRow> }) {
  const [row, setRow] = useState<EditorRow>({ ...blankRow("relation"), ...start });
  now = row;
  return (
    <RelationName
      row={row}
      name="Their relation 1"
      self={7}
      onChange={(p) => setRow((r) => ({ ...r, ...p }))}
    />
  );
}

async function show(start: Partial<EditorRow> = {}) {
  render(<Held start={start} />);
  await settle();
}
const settle = () => act(async () => void (await vi.advanceTimersByTimeAsync(250)));
const box = () => screen.getByRole("textbox", { name: "Their relation 1" });
const offered = () => {
  const list = screen.queryByRole("list", { name: "People to link Their relation 1 to" });
  return list
    ? within(list)
        .getAllByRole("button")
        .map((b) => b.textContent)
    : [];
};

beforeEach(() => {
  vi.useFakeTimers();
  searchPeople.mockReset();
  searchPeople.mockResolvedValue([
    person(3, "Bea Example"),
    person(7, "Bea Herself"),
    person(4, "Bea Example-Stone"),
  ]);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("who a relation is", () => {
  it("offers who matches as you type, never the person themselves, and links who is picked", async () => {
    await show();
    expect(searchPeople).not.toHaveBeenCalled();
    fireEvent.change(box(), { target: { value: "Bea" } });
    await settle();
    expect(offered()).toEqual(["Bea Examplep3@example.com", "Bea Example-Stonep4@example.com"]);
    fireEvent.click(screen.getByRole("button", { name: /^Bea Example-Stone/ }));
    expect(now).toMatchObject({ value: "Bea Example-Stone", linked: 4 });
    // The box gave way to the name, and focus went along.
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(document.activeElement?.textContent).toBe("Unlink");
  });

  it("keeps a name that was only typed", async () => {
    await show();
    fireEvent.change(box(), { target: { value: "Bea Example" } });
    await settle();
    expect(now).toMatchObject({ value: "Bea Example", linked: null });
  });

  it("asks about a name saved before only when somebody has exactly that name", async () => {
    await show({ value: "bea example" });
    expect(screen.getByText("Is this someone in your People?")).toBeTruthy();
    expect(offered()).toEqual(["Bea Examplep3@example.com"]);
    expect(now.linked).toBeNull();
    cleanup();
    await show({ value: "Bea" });
    expect(offered()).toEqual([]);
  });

  it("unlinks and leaves the name to change", async () => {
    await show({ value: "Bea Example", linked: 3 });
    expect(searchPeople).not.toHaveBeenCalled();
    fireEvent.click(
      screen.getByRole("button", { name: "Unlink Their relation 1 from Bea Example" }),
    );
    expect(now).toMatchObject({ value: "Bea Example", linked: null });
    expect(document.activeElement).toBe(box());
    await settle();
  });

  it("still takes a name when the search fails", async () => {
    searchPeople.mockRejectedValue("no");
    await show();
    fireEvent.change(box(), { target: { value: "Bea" } });
    await settle();
    expect(offered()).toEqual([]);
    expect(now.value).toBe("Bea");
  });
});
