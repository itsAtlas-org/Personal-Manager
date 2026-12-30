// SPDX-FileCopyrightText: 2026 Bobby Yu
// SPDX-License-Identifier: AGPL-3.0-or-later

// @vitest-environment jsdom
//
// The "@" in an event's title. Everyone here is invented.

import { useState } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PersonRow } from "../../../lib/types";

const searchPeople = vi.fn<(q: string, n: number) => Promise<PersonRow[]>>();
vi.mock("../../../lib/ipc", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  searchPeople: (q: string, n: number) => searchPeople(q, n),
}));

import { MentionInput } from "./MentionInput";

const who = (id: number, display_name: string, over: Partial<PersonRow> = {}) =>
  ({ id, display_name, primary: null, company: null, is_me: false, ...over }) as PersonRow;
const SAM = who(1, "Sam Okafor");
const SAMIRA = who(2, "Samira Lind");

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

const onPick = vi.fn();
const onKeyDown = vi.fn();
function Line({ finds }: { finds?: boolean }) {
  const [text, setText] = useState("");
  return (
    <div onKeyDown={(e) => onKeyDown(e.key)}>
      <MentionInput
        aria-label="Title"
        value={text}
        onChange={setText}
        onPick={onPick}
        finds={finds}
      />
    </div>
  );
}
const box = () => screen.getByLabelText<HTMLInputElement>("Title");
const type = (value: string) => fireEvent.change(box(), { target: { value } });
const press = (key: string) => fireEvent.keyDown(box(), { key });

describe("MentionInput", () => {
  it("lists who matches after an @, and Enter puts the first one's plain name in", async () => {
    searchPeople.mockResolvedValue([who(9, "Me Myself", { is_me: true }), SAM, SAMIRA]);
    render(<Line />);
    type("Concert with ");
    expect(searchPeople).not.toHaveBeenCalled();
    type("Concert with @sa");
    const found = await screen.findAllByRole("option");
    expect(found.map((o) => o.textContent)).toEqual(["Sam Okafor", "Samira Lind"]);
    press("Enter");
    expect(box().value).toBe("Concert with Sam Okafor ");
    expect(onPick).toHaveBeenCalledExactlyOnceWith(SAM);
    expect(onKeyDown).not.toHaveBeenCalled();
    expect(screen.queryByRole("option")).toBeNull();
    // Closed, so Enter is the editor's again.
    press("Enter");
    expect(onKeyDown).toHaveBeenCalledExactlyOnceWith("Enter");
  });

  it("offers people at a bare @, and the arrows and a press choose", async () => {
    searchPeople.mockResolvedValue([SAM, SAMIRA]);
    render(<Line />);
    type("@");
    await screen.findAllByRole("option");
    expect(searchPeople.mock.calls[0][0]).toBe("");
    press("ArrowDown");
    press("Tab");
    expect(onPick).toHaveBeenLastCalledWith(SAMIRA);
    type("@s");
    fireEvent.mouseDown((await screen.findAllByRole("option"))[0]);
    expect(onPick).toHaveBeenLastCalledWith(SAM);
  });

  it("an Enter before the answer waits for it, rather than saving", async () => {
    let answer: (rows: PersonRow[]) => void = () => {};
    searchPeople.mockReturnValue(new Promise((r) => (answer = r)));
    render(<Line />);
    type("Dinner @sam");
    press("Enter");
    expect(onKeyDown).not.toHaveBeenCalled();
    await waitFor(() => expect(searchPeople).toHaveBeenCalled());
    answer([SAM]);
    await waitFor(() => expect(box().value).toBe("Dinner Sam Okafor "));
  });

  it("Escape closes the list alone, and with nobody to offer the keys are the editor's", async () => {
    searchPeople.mockResolvedValueOnce([SAM]);
    render(<Line />);
    type("Lunch @s");
    await screen.findByRole("option");
    press("Escape");
    expect(screen.queryByRole("option")).toBeNull();
    expect(onKeyDown).not.toHaveBeenCalled();
    expect(box().value).toBe("Lunch @s");

    searchPeople.mockResolvedValue([]);
    type("Lunch @zz");
    await waitFor(() => expect(searchPeople).toHaveBeenCalledTimes(2));
    // More of what matched nobody isn't asked, and holds nothing up.
    await waitFor(() => {
      type("Lunch @zzy");
      press("Enter");
      expect(onKeyDown).toHaveBeenCalledWith("Enter");
    });
    expect(searchPeople).toHaveBeenCalledTimes(2);
  });

  it("an @ is only a character where it finds nobody", () => {
    render(<Line finds={false} />);
    type("Call @sam");
    press("Enter");
    expect(onKeyDown).toHaveBeenCalledExactlyOnceWith("Enter");
    expect(searchPeople).not.toHaveBeenCalled();
  });
});
